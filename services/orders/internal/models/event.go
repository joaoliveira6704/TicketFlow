package models

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
)

// Events published by Orders (see .agents/events.md).
const (
	EventOrderCreated   = "order.created"
	EventOrderConfirmed = "order.confirmed"
	EventOrderCancelled = "order.cancelled"
)

// Event is the message envelope shared by every service.
type Event struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	OccurredAt    time.Time       `json:"occurredAt"`
	CorrelationID string          `json:"correlationId"`
	Data          json.RawMessage `json:"data"`
}

type orderEventData struct {
	OrderID   string      `json:"orderId"`
	UserID    string      `json:"userId"`
	EventID   string      `json:"eventId"`
	Total     int64       `json:"total"`
	ExpiresAt time.Time   `json:"expiresAt"`
	Items     []OrderItem `json:"items"`
}

// enqueue saves an event about order in the outbox, inside the caller's transaction.
func enqueue(ctx context.Context, tx pgx.Tx, eventType string, order *Order) error {
	data, err := json.Marshal(orderEventData{
		OrderID:   order.ID,
		UserID:    order.UserID,
		EventID:   order.EventID,
		Total:     order.Total,
		ExpiresAt: order.ExpiresAt,
		Items:     order.Items,
	})
	if err != nil {
		return fmt.Errorf("encode %s: %w", eventType, err)
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO outbox (event_type, correlation_id, data) VALUES ($1, $2, $3)`,
		eventType, correlation.ID(ctx), data,
	)
	if err != nil {
		return fmt.Errorf("save %s: %w", eventType, err)
	}
	return nil
}

// PublishPending hands up to limit saved events to publish, oldest first, and
// deletes the ones it accepted. SKIP LOCKED lets several replicas run it at once.
// A crash after publishing sends an event twice with the same id; consumers skip it.
func (m *OrderModel) PublishPending(ctx context.Context, limit int, publish func(context.Context, Event) error) (int, error) {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		SELECT id, message_id::text, event_type, occurred_at, correlation_id, data
		FROM outbox ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, limit)
	if err != nil {
		return 0, fmt.Errorf("query outbox: %w", err)
	}
	type pending struct {
		rowID int64
		event Event
	}
	batch, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pending, error) {
		var p pending
		err := row.Scan(&p.rowID, &p.event.ID, &p.event.Type, &p.event.OccurredAt, &p.event.CorrelationID, &p.event.Data)
		return p, err
	})
	if err != nil {
		return 0, fmt.Errorf("scan outbox: %w", err)
	}

	// Stop at the first failure, but keep what was already published
	var publishErr error
	done := make([]int64, 0, len(batch))
	for _, p := range batch {
		if publishErr = publish(ctx, p.event); publishErr != nil {
			break
		}
		done = append(done, p.rowID)
	}
	if len(done) > 0 {
		if _, err := tx.Exec(ctx, `DELETE FROM outbox WHERE id = ANY($1)`, done); err != nil {
			return 0, errors.Join(publishErr, fmt.Errorf("clear outbox: %w", err))
		}
		if err := tx.Commit(ctx); err != nil {
			return 0, errors.Join(publishErr, fmt.Errorf("commit transaction: %w", err))
		}
	}
	return len(done), publishErr
}

// ConfirmPaid handles payment.succeeded. A pending order becomes confirmed. An
// order that expired or was cancelled meanwhile can't be, so order.cancelled is
// published to make Payments refund the customer.
func (m *OrderModel) ConfirmPaid(ctx context.Context, messageID, orderID string) error {
	return m.handleOnce(ctx, messageID, "payment.succeeded", orderID, func(tx pgx.Tx, order *Order) error {
		switch order.Status {
		case OrderPending:
			return transition(ctx, tx, order, OrderConfirmed, EventOrderConfirmed)
		case OrderExpired, OrderCancelled:
			return enqueue(ctx, tx, EventOrderCancelled, order)
		default:
			return nil
		}
	})
}

// CancelUnpaid handles payment.failed: a pending order becomes cancelled. No
// order.cancelled is published: there is nothing to refund, and Notifications
// already tells the customer that the payment failed.
func (m *OrderModel) CancelUnpaid(ctx context.Context, messageID, orderID string) error {
	return m.handleOnce(ctx, messageID, "payment.failed", orderID, func(tx pgx.Tx, order *Order) error {
		if order.Status != OrderPending {
			return nil
		}
		return transition(ctx, tx, order, OrderCancelled, "")
	})
}

// CancelForEvent handles event.updated of a cancelled event: every pending or paid
// order is cancelled, whatever its deadline, and order.cancelled refunds the paid ones.
func (m *OrderModel) CancelForEvent(ctx context.Context, messageID, eventID string) error {
	return m.once(ctx, messageID, "event.updated", func(tx pgx.Tx) error {
		// Create takes the same lock, so an order is either seen here or refused there
		if err := lockEvent(ctx, tx, eventID, false); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO cancelled_events (event_id) VALUES ($1::uuid) ON CONFLICT DO NOTHING`, eventID); err != nil {
			return fmt.Errorf("record cancelled event: %w", err)
		}
		rows, err := tx.Query(ctx, orderSelect+`
			WHERE o.event_id = $1::uuid AND o.status IN ('pending', 'confirmed')
			ORDER BY o.id FOR UPDATE OF o`, eventID)
		if err != nil {
			return fmt.Errorf("lock orders of event: %w", err)
		}
		defer rows.Close()
		orders, err := scanOrders(rows)
		if err != nil {
			return fmt.Errorf("scan orders of event: %w", err)
		}
		rows.Close()
		for i := range orders {
			if err := transition(ctx, tx, &orders[i], OrderCancelled, EventOrderCancelled); err != nil {
				return err
			}
		}
		return nil
	})
}

// lockEvent makes saving orders of an event and cancelling the event wait for each other.
func lockEvent(ctx context.Context, tx pgx.Tx, eventID string, shared bool) error {
	lock := `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`
	if shared {
		lock = `SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))`
	}
	if _, err := tx.Exec(ctx, lock, strings.ToLower(eventID)); err != nil {
		return fmt.Errorf("lock event: %w", err)
	}
	return nil
}

// handleOnce runs handle with the order locked, in the same transaction that
// records messageID.
func (m *OrderModel) handleOnce(ctx context.Context, messageID, eventType, orderID string, handle func(pgx.Tx, *Order) error) error {
	return m.once(ctx, messageID, eventType, func(tx pgx.Tx) error {
		order, err := lockOrder(ctx, tx, orderID)
		if err != nil {
			return err
		}
		return handle(tx, order)
	})
}

// once runs handle in the transaction that records messageID. A message that was
// already handled is skipped.
func (m *OrderModel) once(ctx context.Context, messageID, eventType string, handle func(pgx.Tx) error) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	tag, err := tx.Exec(ctx, `
		INSERT INTO processed_messages (message_id, event_type) VALUES ($1::uuid, $2)
		ON CONFLICT DO NOTHING`, messageID, eventType)
	if err != nil {
		return fmt.Errorf("record message: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return nil
	}

	if err := handle(tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	return nil
}

// lockOrder loads an order and blocks other changes to it until tx ends.
func lockOrder(ctx context.Context, tx pgx.Tx, id string) (*Order, error) {
	rows, err := tx.Query(ctx, orderSelect+` WHERE o.id = $1::uuid FOR UPDATE OF o`, id)
	if err != nil {
		return nil, fmt.Errorf("lock order: %w", err)
	}
	defer rows.Close()

	orders, err := scanOrders(rows)
	if err != nil {
		return nil, fmt.Errorf("scan order: %w", err)
	}
	if len(orders) == 0 {
		return nil, ErrNotFound
	}
	return &orders[0], nil
}

// transition changes the status of a locked order and, unless eventType is
// empty, saves the event that announces it. A cancelled order gives its seats back.
func transition(ctx context.Context, tx pgx.Tx, order *Order, status OrderStatus, eventType string) error {
	_, err := tx.Exec(ctx,
		`UPDATE orders SET status = $2, updated_at = now() WHERE id = $1::uuid`, order.ID, string(status))
	if err != nil {
		return fmt.Errorf("set order %s: %w", status, err)
	}
	order.Status = status
	if status == OrderCancelled {
		_, err := tx.Exec(ctx, `
			INSERT INTO seat_releases (order_id, correlation_id) VALUES ($1::uuid, $2)
			ON CONFLICT (order_id) DO NOTHING`, order.ID, correlation.ID(ctx))
		if err != nil {
			return fmt.Errorf("plan seat release: %w", err)
		}
	}
	if eventType == "" {
		return nil
	}
	return enqueue(ctx, tx, eventType, order)
}
