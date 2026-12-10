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
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("conflict")
)

// TicketModel provides persistence for tickets.
type TicketModel struct {
	pool *pgxpool.Pool
}

func NewTicketModel(pool *pgxpool.Pool) *TicketModel { return &TicketModel{pool: pool} }

// ticketColumns keeps every SELECT/RETURNING in sync. UUID columns are cast to
// text so they scan straight into the string fields of Ticket.
const ticketColumns = `id::text, code, order_id::text, user_id::text,
	event_id::text, ticket_type_id::text, status, used_at, created_at, updated_at`

func (m *TicketModel) FindByUserID(ctx context.Context, userID string) ([]Ticket, error) {
	rows, err := m.pool.Query(ctx,
		`SELECT `+ticketColumns+` FROM tickets WHERE user_id = $1::uuid ORDER BY created_at DESC`,
		userID,
	)
	if err != nil {
		return nil, fmt.Errorf("query tickets by user: %w", err)
	}
	defer rows.Close()

	tickets := make([]Ticket, 0)
	for rows.Next() {
		ticket, err := scanTicket(rows)
		if err != nil {
			return nil, fmt.Errorf("scan ticket: %w", err)
		}
		tickets = append(tickets, *ticket)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate tickets: %w", err)
	}

	return tickets, nil
}

func (m *TicketModel) FindByCode(ctx context.Context, code string) (*Ticket, error) {
	row := m.pool.QueryRow(ctx,
		`SELECT `+ticketColumns+` FROM tickets WHERE code = $1`,
		code,
	)

	ticket, err := scanTicket(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("query ticket by code: %w", err)
	}

	return ticket, nil
}

// Validate atomically marks a ticket as used, so entrance validation can only
// succeed once:
//
//	UPDATE tickets SET status = 'used', used_at = now(), updated_at = now()
//	WHERE code = $1 AND status = 'valid'
//	RETURNING ...
//
// Zero rows means the ticket does not exist or was already used/cancelled.
func (m *TicketModel) Validate(ctx context.Context, code string) (*Ticket, error) {
	row := m.pool.QueryRow(ctx, `
		UPDATE tickets
		SET status = 'used', used_at = now(), updated_at = now()
		WHERE code = $1 AND status = 'valid'
		RETURNING `+ticketColumns,
		code,
	)

	ticket, err := scanTicket(row)
	if err == nil {
		return ticket, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("validate ticket: %w", err)
	}

	// No row updated: either the ticket does not exist or it is not valid.
	status, statusErr := m.statusByCode(ctx, code)
	if statusErr != nil {
		return nil, statusErr
	}
	if status == "" {
		return nil, ErrNotFound
	}

	return nil, ErrConflict
}

func (m *TicketModel) statusByCode(ctx context.Context, code string) (TicketStatus, error) {
	var status string
	err := m.pool.QueryRow(ctx, `SELECT status FROM tickets WHERE code = $1`, code).Scan(&status)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return "", fmt.Errorf("query ticket status: %w", err)
	}

	return TicketStatus(status), nil
}

type ticketScanner interface {
	Scan(dest ...any) error
}

func scanTicket(row ticketScanner) (*Ticket, error) {
	var (
		ticket Ticket
		status string
		usedAt pgtype.Timestamptz
	)

	err := row.Scan(
		&ticket.ID,
		&ticket.Code,
		&ticket.OrderID,
		&ticket.UserID,
		&ticket.EventID,
		&ticket.TicketTypeID,
		&status,
		&usedAt,
		&ticket.CreatedAt,
		&ticket.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}

	ticket.Status = TicketStatus(status)
	if usedAt.Valid {
		ticket.UsedAt = &usedAt.Time
	}

	return &ticket, nil
}
