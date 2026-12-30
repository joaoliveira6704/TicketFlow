package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/rs/zerolog/log"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
)

const (
	orderConfirmed = "order.confirmed"
	orderCancelled = "order.cancelled"

	// maxQuantity stops a broken message from issuing a huge number of tickets.
	// Orders accepts at most 10 per ticket type.
	maxQuantity = 100
)

// errInvalidMessage marks a message that can never be processed.
var errInvalidMessage = errors.New("invalid message")

// retryDelays are the waits before trying a message again. Together they are longer
// than a database failover (about 20 s), so messages don't end in the dead-letter queue.
var retryDelays = []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second}

// handleDelivery acks only after the change is saved. A message that can never
// work goes to the dead-letter queue; other failures are retried first.
func handleDelivery(ctx context.Context, service Service, delivery amqp.Delivery) {
	err := handleWithRetries(ctx, service, delivery)
	if err == nil {
		if err := delivery.Ack(false); err != nil {
			log.Error().Err(err).Msg("could not ack message")
		}
		return
	}
	if ctx.Err() != nil {
		return // shutting down: not acked, so RabbitMQ delivers it again
	}

	requeue := !isPermanent(err) && !delivery.Redelivered
	log.Error().Err(err).Str("correlationId", delivery.CorrelationId).Str("eventType", delivery.RoutingKey).
		Bool("retry", requeue).Msg("could not process message")
	if err := delivery.Nack(false, requeue); err != nil {
		log.Error().Err(err).Msg("could not nack message")
	}
}

func handleWithRetries(ctx context.Context, service Service, delivery amqp.Delivery) error {
	for attempt := 0; ; attempt++ {
		err := handleMessage(ctx, service, delivery.Body)
		if err == nil || isPermanent(err) || attempt == len(retryDelays) {
			return err
		}
		log.Warn().Err(err).Str("correlationId", delivery.CorrelationId).Str("eventType", delivery.RoutingKey).
			Stringer("retryIn", retryDelays[attempt]).Msg("message failed, will try again")
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(retryDelays[attempt]):
		}
	}
}

// isPermanent reports whether trying again can't help.
func isPermanent(err error) bool {
	return errors.Is(err, errInvalidMessage)
}

func handleMessage(ctx context.Context, service Service, body []byte) error {
	var message struct {
		ID            string `json:"id"`
		Type          string `json:"type"`
		CorrelationID string `json:"correlationId"`
		Data          struct {
			OrderID string `json:"orderId"`
			UserID  string `json:"userId"`
			EventID string `json:"eventId"`
			Items   []struct {
				TicketTypeID string `json:"ticketTypeId"`
				Quantity     int    `json:"quantity"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &message); err != nil {
		return fmt.Errorf("%w: %v", errInvalidMessage, err)
	}
	data := message.Data
	if !isUUID(message.ID) || !isUUID(data.OrderID) {
		return fmt.Errorf("%w: id and data.orderId must be UUIDs", errInvalidMessage)
	}

	ctx = correlation.With(ctx, message.CorrelationID)
	log.Ctx(ctx).Info().Str("eventType", message.Type).Str("messageId", message.ID).
		Str("orderId", data.OrderID).Msg("event received")

	switch message.Type {
	case orderConfirmed:
		order := models.ConfirmedOrder{OrderID: data.OrderID, UserID: data.UserID, EventID: data.EventID}
		if !isUUID(order.UserID) || !isUUID(order.EventID) || len(data.Items) == 0 {
			return fmt.Errorf("%w: order.confirmed needs userId, eventId and items", errInvalidMessage)
		}
		for _, item := range data.Items {
			if !isUUID(item.TicketTypeID) || item.Quantity < 1 || item.Quantity > maxQuantity {
				return fmt.Errorf("%w: bad item in order.confirmed", errInvalidMessage)
			}
			order.Items = append(order.Items, models.ConfirmedItem{TicketTypeID: item.TicketTypeID, Quantity: item.Quantity})
		}
		return service.IssueForOrder(ctx, message.ID, order)
	case orderCancelled:
		return service.CancelForOrder(ctx, message.ID, data.OrderID)
	default:
		return fmt.Errorf("%w: unexpected type %q", errInvalidMessage, message.Type)
	}
}

func isUUID(value string) bool {
	var id pgtype.UUID
	return id.Scan(value) == nil
}
