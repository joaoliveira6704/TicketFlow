package models

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/correlation"
)

// EventTicketsIssued is published by Tickets (see .agents/events.md).
const EventTicketsIssued = "tickets.issued"

// Event is the message envelope shared by every service.
type Event struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	OccurredAt    time.Time       `json:"occurredAt"`
	CorrelationID string          `json:"correlationId"`
	Data          json.RawMessage `json:"data"`
}

type ticketsIssuedData struct {
	OrderID string         `json:"orderId"`
	UserID  string         `json:"userId"`
	EventID string         `json:"eventId"`
	Tickets []issuedTicket `json:"tickets"`
}

type issuedTicket struct {
	ID           string `json:"id"`
	Code         string `json:"code"`
	TicketTypeID string `json:"ticketTypeId"`
}

// enqueue saves an event in the outbox, inside the caller's transaction.
func enqueue(ctx context.Context, tx pgx.Tx, eventType string, payload any) error {
	data, err := json.Marshal(payload)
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
func (m *TicketModel) PublishPending(ctx context.Context, limit int, publish func(context.Context, Event) error) (int, error) {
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
