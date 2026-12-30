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

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

const (
	paymentSucceeded = "payment.succeeded"
	paymentFailed    = "payment.failed"
	eventUpdated     = "event.updated"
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
	return errors.Is(err, errInvalidMessage) || errors.Is(err, models.ErrNotFound)
}

func handleMessage(ctx context.Context, service Service, body []byte) error {
	var message struct {
		ID            string `json:"id"`
		Type          string `json:"type"`
		CorrelationID string `json:"correlationId"`
		Data          struct {
			OrderID string `json:"orderId"` // payment.*
			EventID string `json:"eventId"` // event.updated
			Status  string `json:"status"`  // event.updated
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &message); err != nil {
		return fmt.Errorf("%w: %v", errInvalidMessage, err)
	}
	subject := message.Data.OrderID
	if message.Type == eventUpdated {
		subject = message.Data.EventID
	}
	if !isUUID(message.ID) || !isUUID(subject) {
		return fmt.Errorf("%w: id and data.orderId (or data.eventId) must be UUIDs", errInvalidMessage)
	}

	ctx = correlation.With(ctx, message.CorrelationID)
	log.Ctx(ctx).Info().Str("eventType", message.Type).Str("messageId", message.ID).
		Str("orderId", message.Data.OrderID).Str("eventId", message.Data.EventID).Msg("event received")

	switch message.Type {
	case paymentSucceeded:
		return service.ConfirmPaid(ctx, message.ID, message.Data.OrderID)
	case paymentFailed:
		return service.CancelUnpaid(ctx, message.ID, message.Data.OrderID)
	case eventUpdated:
		if message.Data.Status != "cancelled" {
			return nil // new date, venue...: the orders stay as they are
		}
		return service.CancelForEvent(ctx, message.ID, message.Data.EventID)
	default:
		return fmt.Errorf("%w: unexpected type %q", errInvalidMessage, message.Type)
	}
}

func isUUID(value string) bool {
	var id pgtype.UUID
	return id.Scan(value) == nil
}
