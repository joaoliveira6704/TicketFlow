package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/rs/zerolog/log"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

const (
	paymentSucceeded = "payment.succeeded"
	paymentFailed    = "payment.failed"
)

// errInvalidMessage marks a message that can never be processed.
var errInvalidMessage = errors.New("invalid message")

// handleDelivery acks only after the change is saved. A message that can never
// work goes to the dead-letter queue; other failures are retried once first.
func handleDelivery(ctx context.Context, service Service, delivery amqp.Delivery) {
	err := handleMessage(ctx, service, delivery.Body)
	if err == nil {
		if err := delivery.Ack(false); err != nil {
			log.Error().Err(err).Msg("could not ack message")
		}
		return
	}
	if ctx.Err() != nil {
		return // shutting down: not acked, so RabbitMQ delivers it again
	}

	permanent := errors.Is(err, errInvalidMessage) || errors.Is(err, models.ErrNotFound)
	requeue := !permanent && !delivery.Redelivered
	log.Error().Err(err).Str("correlationId", delivery.CorrelationId).Str("eventType", delivery.RoutingKey).
		Bool("retry", requeue).Msg("could not process message")
	if err := delivery.Nack(false, requeue); err != nil {
		log.Error().Err(err).Msg("could not nack message")
	}
}

func handleMessage(ctx context.Context, service Service, body []byte) error {
	var message struct {
		ID            string `json:"id"`
		Type          string `json:"type"`
		CorrelationID string `json:"correlationId"`
		Data          struct {
			OrderID string `json:"orderId"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &message); err != nil {
		return fmt.Errorf("%w: %v", errInvalidMessage, err)
	}
	if !isUUID(message.ID) || !isUUID(message.Data.OrderID) {
		return fmt.Errorf("%w: id and data.orderId must be UUIDs", errInvalidMessage)
	}

	ctx = correlation.With(ctx, message.CorrelationID)
	log.Ctx(ctx).Info().Str("eventType", message.Type).Str("messageId", message.ID).
		Str("orderId", message.Data.OrderID).Msg("event received")

	switch message.Type {
	case paymentSucceeded:
		return service.ConfirmPaid(ctx, message.ID, message.Data.OrderID)
	case paymentFailed:
		return service.CancelUnpaid(ctx, message.ID, message.Data.OrderID)
	default:
		return fmt.Errorf("%w: unexpected type %q", errInvalidMessage, message.Type)
	}
}

func isUUID(value string) bool {
	var id pgtype.UUID
	return id.Scan(value) == nil
}
