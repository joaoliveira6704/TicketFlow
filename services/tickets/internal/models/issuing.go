package models

import (
	"context"
	"crypto/rand"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// ConfirmedOrder is what Tickets needs from order.confirmed to issue tickets.
type ConfirmedOrder struct {
	OrderID string
	UserID  string
	EventID string
	Items   []ConfirmedItem
}

// ConfirmedItem asks for Quantity tickets of one type.
type ConfirmedItem struct {
	TicketTypeID string
	Quantity     int
}

// IssueForOrder creates one ticket per seat and saves the tickets.issued event.
// It does nothing when the message was already handled or the order was cancelled.
func (m *TicketModel) IssueForOrder(ctx context.Context, messageID string, order ConfirmedOrder) error {
	return m.handleOnce(ctx, messageID, "order.confirmed", order.OrderID, func(tx pgx.Tx) error {
		var cancelled bool
		err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM cancelled_orders WHERE order_id = $1::uuid)`, order.OrderID,
		).Scan(&cancelled)
		if err != nil {
			return fmt.Errorf("check cancelled order: %w", err)
		}
		if cancelled {
			return nil
		}

		issued := make([]issuedTicket, 0)
		for _, item := range order.Items {
			for range item.Quantity {
				ticket := issuedTicket{Code: newCode(), TicketTypeID: item.TicketTypeID}
				err := tx.QueryRow(ctx, `
					INSERT INTO tickets (code, order_id, user_id, event_id, ticket_type_id)
					VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid)
					RETURNING id::text`,
					ticket.Code, order.OrderID, order.UserID, order.EventID, item.TicketTypeID,
				).Scan(&ticket.ID)
				if err != nil {
					return fmt.Errorf("insert ticket: %w", err)
				}
				issued = append(issued, ticket)
			}
		}

		return enqueue(ctx, tx, EventTicketsIssued, ticketsIssuedData{
			OrderID: order.OrderID,
			UserID:  order.UserID,
			EventID: order.EventID,
			Tickets: issued,
		})
	})
}

// CancelForOrder cancels the valid tickets of an order and makes sure none are
// issued for it later. Tickets already used at the entrance stay used.
func (m *TicketModel) CancelForOrder(ctx context.Context, messageID, orderID string) error {
	return m.handleOnce(ctx, messageID, "order.cancelled", orderID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO cancelled_orders (order_id) VALUES ($1::uuid) ON CONFLICT DO NOTHING`, orderID)
		if err != nil {
			return fmt.Errorf("record cancelled order: %w", err)
		}
		_, err = tx.Exec(ctx, `
			UPDATE tickets SET status = 'cancelled', updated_at = now()
			WHERE order_id = $1::uuid AND status = 'valid'`, orderID)
		if err != nil {
			return fmt.Errorf("cancel tickets: %w", err)
		}
		return nil
	})
}

// handleOnce runs handle in the same transaction that records messageID. A message
// that was already handled is skipped. Messages about the same order run one at a
// time, even across replicas, so issuing and cancelling can't miss each other.
func (m *TicketModel) handleOnce(ctx context.Context, messageID, eventType, orderID string, handle func(pgx.Tx) error) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	// Cast to uuid first, so the same id always gives the same lock
	_, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))`, orderID)
	if err != nil {
		return fmt.Errorf("lock order: %w", err)
	}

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

// newCode returns the value of the QR code. It is random (130 bits), so nobody
// can guess the code of another ticket.
func newCode() string { return "TF-" + rand.Text() }
