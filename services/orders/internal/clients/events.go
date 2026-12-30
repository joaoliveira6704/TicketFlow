// Package clients calls other services over REST.
package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

// eventsTimeout must stay well below services.HoldTTL, so the seats are never
// released while a reservation is still in flight.
const eventsTimeout = 5 * time.Second

// Events is the client of the Events service, the only one Orders calls.
type Events struct {
	baseURL string
	http    *http.Client
}

func NewEvents(baseURL string) *Events {
	return &Events{baseURL: strings.TrimRight(baseURL, "/"), http: &http.Client{Timeout: eventsTimeout}}
}

type reservationItem struct {
	TicketTypeID string `json:"ticketTypeId"`
	Quantity     int    `json:"quantity"`
	UnitPrice    int64  `json:"unitPrice"`
}

// Reserve takes the seats of an order, all or nothing, and returns its items
// with the prices and the cancellation deadline set by the organizer.
func (e *Events) Reserve(ctx context.Context, orderID, eventID, userID string, items []models.OrderItem) (*models.Reservation, error) {
	type requestItem struct {
		TicketTypeID string `json:"ticketTypeId"`
		Quantity     int    `json:"quantity"`
	}
	requested := make([]requestItem, 0, len(items))
	for _, item := range items {
		requested = append(requested, requestItem{item.TicketTypeID, item.Quantity})
	}
	body, err := json.Marshal(map[string]any{
		"orderId": orderID, "eventId": eventID, "userId": userID, "items": requested,
	})
	if err != nil {
		return nil, fmt.Errorf("encode reservation: %w", err)
	}

	res, err := e.do(ctx, http.MethodPost, "/internal/reservations", body)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		return nil, reservationError(res)
	}

	var reservation struct {
		Items       []reservationItem `json:"items"`
		CancelUntil *time.Time        `json:"cancelUntil"`
	}
	if err := json.NewDecoder(res.Body).Decode(&reservation); err != nil {
		return nil, fmt.Errorf("%w: decode reservation: %v", models.ErrEventsUnavailable, err)
	}
	if len(reservation.Items) != len(items) {
		return nil, fmt.Errorf("%w: reserved %d items, want %d", models.ErrEventsUnavailable, len(reservation.Items), len(items))
	}
	reserved := make([]models.OrderItem, 0, len(items))
	for _, item := range reservation.Items {
		reserved = append(reserved, models.OrderItem{
			TicketTypeID: item.TicketTypeID, Quantity: item.Quantity, UnitPrice: item.UnitPrice,
		})
	}
	return &models.Reservation{Items: reserved, CancelUntil: reservation.CancelUntil}, nil
}

// Release gives the seats of an order back. It is safe to repeat.
func (e *Events) Release(ctx context.Context, orderID string) error {
	res, err := e.do(ctx, http.MethodDelete, "/internal/reservations/"+url.PathEscape(orderID), nil)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		return fmt.Errorf("%w: release answered %d", models.ErrEventsUnavailable, res.StatusCode)
	}
	return nil
}

func (e *Events) do(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, e.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("build request to Events: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Correlation-Id", correlation.ID(ctx))
	res, err := e.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", models.ErrEventsUnavailable, err)
	}
	return res, nil
}

func reservationError(res *http.Response) error {
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	// A body that is not ours leaves the code empty: handled as unavailable
	_ = json.NewDecoder(res.Body).Decode(&body)
	switch body.Error.Code {
	case "SOLD_OUT":
		return models.ErrSoldOut
	case "EVENT_NOT_ON_SALE":
		return models.ErrEventNotOnSale
	case "TICKET_TYPE_NOT_FOUND":
		return models.ErrTicketTypeNotFound
	default:
		return fmt.Errorf("%w: reserve answered %d %s", models.ErrEventsUnavailable, res.StatusCode, body.Error.Code)
	}
}
