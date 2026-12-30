package models

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
)

// PlanRelease records that the seats of orderID must be released after delay
// unless Create saves the order first. Call it before reserving the seats. It does
// nothing for a saved order: when a commit works but its answer is lost, the
// caller sees an error, yet the order keeps its seats.
func (m *OrderModel) PlanRelease(ctx context.Context, orderID string, delay time.Duration) error {
	_, err := m.pool.Exec(ctx, `
		INSERT INTO seat_releases (order_id, correlation_id, release_after)
		SELECT $1::uuid, $2, now() + $3::interval
		WHERE NOT EXISTS (SELECT 1 FROM orders WHERE id = $1::uuid)
		ON CONFLICT (order_id) DO UPDATE SET release_after = excluded.release_after`,
		orderID, correlation.ID(ctx), delay,
	)
	if err != nil {
		return fmt.Errorf("plan seat release: %w", err)
	}
	return nil
}

// ReleaseSeats hands up to limit due orders to release and deletes the ones it
// accepted. SKIP LOCKED lets several replicas run it at once. Releasing is
// idempotent in Events, so a crash before the commit only repeats the call.
func (m *OrderModel) ReleaseSeats(ctx context.Context, limit int, release func(ctx context.Context, orderID string) error) (int, error) {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		SELECT order_id::text, correlation_id FROM seat_releases
		WHERE release_after <= now()
		ORDER BY release_after LIMIT $1 FOR UPDATE SKIP LOCKED`, limit)
	if err != nil {
		return 0, fmt.Errorf("query seat releases: %w", err)
	}
	type due struct{ orderID, correlationID string }
	batch, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (due, error) {
		var d due
		err := row.Scan(&d.orderID, &d.correlationID)
		return d, err
	})
	if err != nil {
		return 0, fmt.Errorf("scan seat releases: %w", err)
	}

	// Stop at the first failure (Events is probably down), but keep what was done
	var releaseErr error
	done := make([]string, 0, len(batch))
	for _, d := range batch {
		if releaseErr = release(correlation.With(ctx, d.correlationID), d.orderID); releaseErr != nil {
			break
		}
		done = append(done, d.orderID)
	}
	if len(done) > 0 {
		if _, err := tx.Exec(ctx, `DELETE FROM seat_releases WHERE order_id = ANY($1::uuid[])`, done); err != nil {
			return 0, fmt.Errorf("clear seat releases: %w", err)
		}
		if err := tx.Commit(ctx); err != nil {
			return 0, fmt.Errorf("commit transaction: %w", err)
		}
	}
	return len(done), releaseErr
}
