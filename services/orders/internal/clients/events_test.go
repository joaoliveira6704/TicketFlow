package clients

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

func TestReserveUsesThePriceFromEvents(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/internal/reservations" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		if got := r.Header.Get("X-Correlation-Id"); got != "corr-1" {
			t.Errorf("correlation id = %q", got)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body["orderId"] != "o1" || body["eventId"] != "e1" || body["userId"] != "u1" {
			t.Errorf("body = %v", body)
		}
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"items":[{"ticketTypeId":"t1","quantity":2,"unitPrice":2500}],"cancelUntil":"2027-01-10T20:00:00Z"}`))
	}))
	defer server.Close()

	reserved, err := NewEvents(server.URL).Reserve(correlation.With(context.Background(), "corr-1"),
		"o1", "e1", "u1", []models.OrderItem{{TicketTypeID: "t1", Quantity: 2}})
	if err != nil {
		t.Fatal(err)
	}
	if reserved.CancelUntil == nil || reserved.CancelUntil.Day() != 10 {
		t.Fatalf("cancelUntil = %v", reserved.CancelUntil)
	}
	items := reserved.Items
	if len(items) != 1 || items[0].UnitPrice != 2500 || items[0].Quantity != 2 {
		t.Fatalf("items = %+v", items)
	}
}

func TestReserveMapsErrors(t *testing.T) {
	cases := map[string]struct {
		status int
		body   string
		want   error
	}{
		"sold out":     {409, `{"error":{"code":"SOLD_OUT"}}`, models.ErrSoldOut},
		"not on sale":  {409, `{"error":{"code":"EVENT_NOT_ON_SALE"}}`, models.ErrEventNotOnSale},
		"unknown type": {404, `{"error":{"code":"TICKET_TYPE_NOT_FOUND"}}`, models.ErrTicketTypeNotFound},
		"server error": {500, `oops`, models.ErrEventsUnavailable},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				w.Write([]byte(tc.body))
			}))
			defer server.Close()
			_, err := NewEvents(server.URL).Reserve(context.Background(), "o", "e", "u", []models.OrderItem{{}})
			if !errors.Is(err, tc.want) {
				t.Fatalf("error = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestUnreachableEvents(t *testing.T) {
	client := NewEvents("http://127.0.0.1:1")
	if err := client.Release(context.Background(), "o1"); !errors.Is(err, models.ErrEventsUnavailable) {
		t.Fatalf("error = %v, want %v", err, models.ErrEventsUnavailable)
	}
}
