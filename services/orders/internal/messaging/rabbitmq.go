// Package messaging connects Orders to RabbitMQ (see .agents/events.md): it
// publishes the order.* events saved in the outbox and consumes payment.* and
// event.updated.
package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/rs/zerolog/log"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

const (
	Exchange        = "ticketflow.events"
	Queue           = "orders"
	DeadLetterQueue = Queue + ".dlq"

	prefetch       = 10
	relayInterval  = 500 * time.Millisecond
	relayBatch     = 50
	publishTimeout = 5 * time.Second
	reconnectDelay = 3 * time.Second
)

// Service is the subset of services.OrderService used by messaging.
type Service interface {
	ConfirmPaid(ctx context.Context, messageID, orderID string) error
	CancelUnpaid(ctx context.Context, messageID, orderID string) error
	CancelForEvent(ctx context.Context, messageID, eventID string) error
	PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error)
}

// Run keeps Orders connected until ctx is cancelled. While the broker is down
// the REST API keeps working: events wait in the outbox, payments in the queue.
func Run(ctx context.Context, url string, service Service) {
	for {
		err := runSession(ctx, url, service)
		if ctx.Err() != nil {
			return
		}
		log.Warn().Err(err).Stringer("retryIn", reconnectDelay).Msg("RabbitMQ session ended, reconnecting")

		select {
		case <-ctx.Done():
			return
		case <-time.After(reconnectDelay):
		}
	}
}

// runSession uses one connection until it fails or ctx is cancelled.
func runSession(ctx context.Context, url string, service Service) error {
	conn, err := amqp.Dial(url)
	if err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	defer conn.Close()

	publishChannel, err := conn.Channel()
	if err != nil {
		return fmt.Errorf("open publish channel: %w", err)
	}
	if err := publishChannel.Confirm(false); err != nil {
		return fmt.Errorf("enable confirms: %w", err)
	}

	consumeChannel, err := conn.Channel()
	if err != nil {
		return fmt.Errorf("open consume channel: %w", err)
	}
	deliveries, err := consume(consumeChannel)
	if err != nil {
		return err
	}
	log.Info().Str("queue", Queue).Msg("consuming events")

	// Stop consuming and publishing together: both use this connection
	ctx, cancel := context.WithCancel(ctx)
	consumerDone := make(chan struct{})
	go func() {
		defer close(consumerDone)
		defer cancel()
		for {
			select {
			case <-ctx.Done():
				return
			case delivery, ok := <-deliveries:
				if !ok {
					return // channel closed, or the broker cancelled the consumer
				}
				handleDelivery(ctx, service, delivery)
			}
		}
	}()
	defer func() {
		cancel()
		<-consumerDone
	}()

	ticker := time.NewTicker(relayInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return errors.New("connection lost")
		case <-ticker.C:
			_, err := service.PublishPending(ctx, relayBatch, func(ctx context.Context, event models.Event) error {
				return publish(ctx, publishChannel, event)
			})
			if err != nil {
				return fmt.Errorf("publish events: %w", err)
			}
		}
	}
}

func consume(channel *amqp.Channel) (<-chan amqp.Delivery, error) {
	if err := channel.ExchangeDeclare(Exchange, amqp.ExchangeTopic, true, false, false, false, nil); err != nil {
		return nil, fmt.Errorf("declare exchange: %w", err)
	}
	if _, err := channel.QueueDeclare(DeadLetterQueue, true, false, false, false, nil); err != nil {
		return nil, fmt.Errorf("declare dead-letter queue: %w", err)
	}
	_, err := channel.QueueDeclare(Queue, true, false, false, false, amqp.Table{
		"x-dead-letter-exchange":    "",
		"x-dead-letter-routing-key": DeadLetterQueue,
	})
	if err != nil {
		return nil, fmt.Errorf("declare queue: %w", err)
	}
	for _, key := range []string{paymentSucceeded, paymentFailed, eventUpdated} {
		if err := channel.QueueBind(Queue, key, Exchange, false, nil); err != nil {
			return nil, fmt.Errorf("bind %s: %w", key, err)
		}
	}
	if err := channel.Qos(prefetch, 0, false); err != nil {
		return nil, fmt.Errorf("set prefetch: %w", err)
	}
	deliveries, err := channel.Consume(Queue, "", false, false, false, false, nil)
	if err != nil {
		return nil, fmt.Errorf("consume: %w", err)
	}
	return deliveries, nil
}

// publish returns nil only after RabbitMQ confirms it has the message.
func publish(ctx context.Context, channel *amqp.Channel, event models.Event) error {
	body, err := json.Marshal(event)
	if err != nil {
		return fmt.Errorf("encode %s: %w", event.Type, err)
	}
	ctx, cancel := context.WithTimeout(ctx, publishTimeout)
	defer cancel()

	confirmation, err := channel.PublishWithDeferredConfirmWithContext(ctx, Exchange, event.Type, false, false, amqp.Publishing{
		ContentType:   "application/json",
		DeliveryMode:  amqp.Persistent,
		MessageId:     event.ID,
		CorrelationId: event.CorrelationID,
		Body:          body,
	})
	if err != nil {
		return fmt.Errorf("publish %s: %w", event.Type, err)
	}
	acked, err := confirmation.WaitContext(ctx)
	if err != nil {
		return fmt.Errorf("confirm %s: %w", event.Type, err)
	}
	if !acked {
		return fmt.Errorf("RabbitMQ rejected %s", event.Type)
	}
	log.Info().Str("eventType", event.Type).Str("messageId", event.ID).
		Str("correlationId", event.CorrelationID).Msg("event published")
	return nil
}
