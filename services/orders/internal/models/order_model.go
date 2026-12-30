package models

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
)

var (
	ErrNotFound      = errors.New("not found")
	ErrConflict      = errors.New("conflict")
	ErrValidation    = errors.New("validation")
	ErrDuplicateItem = errors.New("duplicate item")
	// The cancellation deadline set by the organizer has passed
	ErrCancellationClosed = errors.New("cancellation closed")

	// Answers of the Events service when reserving seats
	ErrSoldOut            = errors.New("sold out")
	ErrEventNotOnSale     = errors.New("event not on sale")
	ErrTicketTypeNotFound = errors.New("ticket type not found")
	ErrEventsUnavailable  = errors.New("events service unavailable")
)

// OrderModel provides persistence for orders and their items.
type OrderModel struct {
	pool *pgxpool.Pool
}

func NewOrderModel(pool *pgxpool.Pool) *OrderModel { return &OrderModel{pool: pool} }

// orderSelect joins the items so one round trip returns complete orders.
// UUID columns are cast to text so they scan straight into the string fields.
const orderSelect = `
	SELECT o.id::text, o.user_id::text, o.event_id::text, o.status, o.total,
	       o.created_at, o.expires_at, o.updated_at,
	       o.cancel_until, o.billing_name, o.billing_tax_id,
	       i.id::text, i.ticket_type_id::text, i.quantity, i.unit_price
	FROM orders o
	LEFT JOIN order_items i ON i.order_id = o.id`

func (m *OrderModel) FindByUserID(ctx context.Context, userID string, status OrderStatus) ([]Order, error) {
	query := orderSelect + ` WHERE o.user_id = $1::uuid`
	args := []any{userID}
	if status != "" {
		query += ` AND o.status = $2`
		args = append(args, string(status))
	}
	query += ` ORDER BY o.created_at DESC, o.id, i.ticket_type_id`

	rows, err := m.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query orders by user: %w", err)
	}
	defer rows.Close()

	orders, err := scanOrders(rows)
	if err != nil {
		return nil, fmt.Errorf("scan orders: %w", err)
	}

	return orders, nil
}

func (m *OrderModel) FindByID(ctx context.Context, id string) (*Order, error) {
	rows, err := m.pool.Query(ctx, orderSelect+` WHERE o.id = $1::uuid`, id)
	if err != nil {
		return nil, fmt.Errorf("query order by id: %w", err)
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

// Create inserts the order and its items in one transaction, so an order is
// never persisted without the items that justify its total, nor without its
// order.created event. It also drops the release planned with PlanRelease: if that
// already ran, the seats are gone and the order is refused.
func (m *OrderModel) Create(ctx context.Context, order *Order) (*Order, error) {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	tag, err := tx.Exec(ctx, `DELETE FROM seat_releases WHERE order_id = $1::uuid`, order.ID)
	if err != nil {
		return nil, fmt.Errorf("keep reserved seats: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return nil, fmt.Errorf("seats of order %s were already released", order.ID)
	}

	// Shared lock: waits for a cancellation of this event that is being applied
	if err := lockEvent(ctx, tx, order.EventID, true); err != nil {
		return nil, err
	}
	var eventCancelled bool
	err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cancelled_events WHERE event_id = $1::uuid)`,
		order.EventID).Scan(&eventCancelled)
	if err != nil {
		return nil, fmt.Errorf("check event: %w", err)
	}
	if eventCancelled {
		return nil, ErrEventNotOnSale
	}

	err = tx.QueryRow(ctx, `
		INSERT INTO orders (id, user_id, event_id, status, total, expires_at, cancel_until)
		VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)
		RETURNING created_at, updated_at`,
		order.ID, order.UserID, order.EventID, string(order.Status), order.Total, order.ExpiresAt, order.CancelUntil,
	).Scan(&order.CreatedAt, &order.UpdatedAt)
	if err != nil {
		return nil, fmt.Errorf("insert order: %w", err)
	}

	for i := range order.Items {
		item := &order.Items[i]
		item.OrderID = order.ID
		err = tx.QueryRow(ctx, `
			INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price)
			VALUES ($1::uuid, $2::uuid, $3, $4)
			RETURNING id::text`,
			item.OrderID, item.TicketTypeID, item.Quantity, item.UnitPrice,
		).Scan(&item.ID)
		if err != nil {
			return nil, fmt.Errorf("insert order item: %w", err)
		}
	}

	if err := enqueue(ctx, tx, EventOrderCreated, order); err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit transaction: %w", err)
	}

	return order, nil
}

// Update changes the invoice details of a pending or confirmed order of userID.
func (m *OrderModel) Update(ctx context.Context, id, userID string, changes OrderChanges) (*Order, error) {
	tag, err := m.pool.Exec(ctx, `
		UPDATE orders
		SET billing_name = COALESCE($3, billing_name), billing_tax_id = COALESCE($4, billing_tax_id),
		    updated_at = now()
		WHERE id = $1::uuid AND user_id = $2::uuid AND status IN ('pending', 'confirmed')`,
		id, userID, changes.BillingName, changes.BillingTaxID,
	)
	if err != nil {
		return nil, fmt.Errorf("update order: %w", err)
	}
	order, err := m.FindByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if order.UserID != userID {
		return nil, ErrNotFound
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrConflict
	}
	return order, nil
}

// Cancel changes a pending or confirmed (paid) order of userID to cancelled and
// saves the order.cancelled event, which makes Payments refund a paid one.
// The row lock means two concurrent cancels cannot both win.
func (m *OrderModel) Cancel(ctx context.Context, id, userID string) error {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	order, err := lockOrder(ctx, tx, id)
	if err != nil {
		return err
	}
	if order.UserID != userID {
		return ErrNotFound
	}
	if order.Status != OrderPending && order.Status != OrderConfirmed {
		return ErrConflict
	}
	// The deadline is about refunds: an unpaid reservation can always be dropped
	if order.Status == OrderConfirmed && order.CancelUntil != nil && time.Now().After(*order.CancelUntil) {
		return ErrCancellationClosed
	}
	if err := transition(ctx, tx, order, OrderCancelled, EventOrderCancelled); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit transaction: %w", err)
	}
	return nil
}

// ExpirePending marks every stale pending reservation as expired and plans the
// release of its seats, in one statement. It is safe with several replicas
// running the worker at the same time.
func (m *OrderModel) ExpirePending(ctx context.Context) (int64, error) {
	tag, err := m.pool.Exec(ctx, `
		WITH expired AS (
			UPDATE orders
			SET status = 'expired', updated_at = now()
			WHERE status = 'pending' AND expires_at < now()
			RETURNING id
		)
		INSERT INTO seat_releases (order_id, correlation_id)
		SELECT id, $1 FROM expired
		ON CONFLICT (order_id) DO NOTHING`,
		correlation.ID(ctx),
	)
	if err != nil {
		return 0, fmt.Errorf("expire pending orders: %w", err)
	}

	return tag.RowsAffected(), nil
}

// StatsByEvent aggregates orders and tickets per status for one event.
func (m *OrderModel) StatsByEvent(ctx context.Context, eventID string) (*EventStats, error) {
	rows, err := m.pool.Query(ctx, `
		SELECT o.status, COUNT(DISTINCT o.id), COALESCE(SUM(i.quantity), 0),
		       COALESCE(SUM(i.quantity * i.unit_price), 0)
		FROM orders o
		LEFT JOIN order_items i ON i.order_id = o.id
		WHERE o.event_id = $1::uuid
		GROUP BY o.status`,
		eventID,
	)
	if err != nil {
		return nil, fmt.Errorf("query event stats: %w", err)
	}
	defer rows.Close()

	stats := &EventStats{EventID: eventID}
	for rows.Next() {
		var (
			status  string
			orders  int64
			tickets int64
			revenue int64
		)
		if err := rows.Scan(&status, &orders, &tickets, &revenue); err != nil {
			return nil, fmt.Errorf("scan event stats: %w", err)
		}

		switch OrderStatus(status) {
		case OrderPending:
			stats.PendingOrders = orders
		case OrderConfirmed:
			stats.ConfirmedOrders = orders
			stats.TicketsSold = tickets
			stats.RevenueCents = revenue
		case OrderCancelled:
			stats.CancelledOrders = orders
		case OrderExpired:
			stats.ExpiredOrders = orders
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate event stats: %w", err)
	}

	return stats, nil
}

// scanOrders groups the joined rows (one per item) back into orders. Rows are
// ordered so all items of an order are consecutive.
func scanOrders(rows pgx.Rows) ([]Order, error) {
	orders := make([]Order, 0)
	for rows.Next() {
		order, item, err := scanOrderRow(rows)
		if err != nil {
			return nil, err
		}

		if n := len(orders); n > 0 && orders[n-1].ID == order.ID {
			if item != nil {
				orders[n-1].Items = append(orders[n-1].Items, *item)
			}
			continue
		}

		order.Items = make([]OrderItem, 0)
		if item != nil {
			order.Items = append(order.Items, *item)
		}
		orders = append(orders, order)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return orders, nil
}

func scanOrderRow(row pgx.Rows) (Order, *OrderItem, error) {
	var (
		order        Order
		status       string
		itemID       pgtype.Text
		ticketTypeID pgtype.Text
		quantity     pgtype.Int4
		unitPrice    pgtype.Int8
	)

	err := row.Scan(
		&order.ID,
		&order.UserID,
		&order.EventID,
		&status,
		&order.Total,
		&order.CreatedAt,
		&order.ExpiresAt,
		&order.UpdatedAt,
		&order.CancelUntil,
		&order.BillingName,
		&order.BillingTaxID,
		&itemID,
		&ticketTypeID,
		&quantity,
		&unitPrice,
	)
	if err != nil {
		return Order{}, nil, err
	}
	order.Status = OrderStatus(status)

	if !itemID.Valid {
		return order, nil, nil
	}

	return order, &OrderItem{
		ID:           itemID.String,
		OrderID:      order.ID,
		TicketTypeID: ticketTypeID.String,
		Quantity:     int(quantity.Int32),
		UnitPrice:    unitPrice.Int64,
	}, nil
}
