package models

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound      = errors.New("not found")
	ErrConflict      = errors.New("conflict")
	ErrValidation    = errors.New("validation")
	ErrDuplicateItem = errors.New("duplicate item")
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
// never persisted without the items that justify its total.
func (m *OrderModel) Create(ctx context.Context, order *Order) (*Order, error) {
	tx, err := m.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	err = tx.QueryRow(ctx, `
		INSERT INTO orders (user_id, event_id, status, total, expires_at)
		VALUES ($1::uuid, $2::uuid, $3, $4, $5)
		RETURNING id::text, created_at, updated_at`,
		order.UserID, order.EventID, string(order.Status), order.Total, order.ExpiresAt,
	).Scan(&order.ID, &order.CreatedAt, &order.UpdatedAt)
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

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit transaction: %w", err)
	}

	return order, nil
}

// Cancel changes a pending order of userID to cancelled. The status condition
// makes the transition atomic, so two concurrent cancels cannot both win.
func (m *OrderModel) Cancel(ctx context.Context, id, userID string) error {
	tag, err := m.pool.Exec(ctx, `
		UPDATE orders
		SET status = 'cancelled', updated_at = now()
		WHERE id = $1::uuid AND user_id = $2::uuid AND status = 'pending'`,
		id, userID,
	)
	if err != nil {
		return fmt.Errorf("cancel order: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return nil
	}

	// Nothing was updated: tell apart "not yours / does not exist" from
	// "already confirmed, cancelled or expired".
	var (
		ownerID string
		status  string
	)
	err = m.pool.QueryRow(ctx,
		`SELECT user_id::text, status FROM orders WHERE id = $1::uuid`, id,
	).Scan(&ownerID, &status)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("query order for cancel: %w", err)
	}
	if ownerID != userID {
		return ErrNotFound
	}

	return ErrConflict
}

// ExpirePending marks every stale pending reservation as expired. The single
// UPDATE is safe with several replicas running the worker at the same time.
// Releasing the held seats in Events is added in the integration phase.
func (m *OrderModel) ExpirePending(ctx context.Context) (int64, error) {
	tag, err := m.pool.Exec(ctx, `
		UPDATE orders
		SET status = 'expired', updated_at = now()
		WHERE status = 'pending' AND expires_at < now()`,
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
