package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"

	"github.com/jackc/pgx/v5/pgtype"
	amqp "github.com/rabbitmq/amqp091-go"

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
			log.Printf("orders messaging: ack: %v", err)
		}
		return
	}
	if ctx.Err() != nil {
		return // shutting down: not acked, so RabbitMQ delivers it again
	}

	permanent := errors.Is(err, errInvalidMessage) || errors.Is(err, models.ErrNotFound)
	requeue := !permanent && !delivery.Redelivered
	log.Printf("orders messaging: %s failed (retry=%t): %v", delivery.RoutingKey, requeue, err)
	if err := delivery.Nack(false, requeue); err != nil {
		log.Printf("orders messaging: nack: %v", err)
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
	log.Printf("orders messaging: received %s orderId=%s correlationId=%s",
		message.Type, message.Data.OrderID, correlation.ID(ctx))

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
