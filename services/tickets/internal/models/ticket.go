package models

import "time"

type TicketStatus string

const (
	TicketValid     TicketStatus = "valid"
	TicketUsed      TicketStatus = "used"
	TicketCancelled TicketStatus = "cancelled"
)

type Ticket struct {
	ID           string       `db:"id"             json:"id"`
	Code         string       `db:"code"           json:"code"`
	OrderID      string       `db:"order_id"       json:"orderId"`
	UserID       string       `db:"user_id"        json:"userId"`
	EventID      string       `db:"event_id"       json:"eventId"`
	TicketTypeID string       `db:"ticket_type_id" json:"ticketTypeId"`
	Status       TicketStatus `db:"status"         json:"status"`
	HolderName   *string      `db:"holder_name"    json:"holderName"` // who will use it, optional
	UsedAt       *time.Time   `db:"used_at"        json:"usedAt,omitempty"`
	CreatedAt    time.Time    `db:"created_at"     json:"createdAt"`
	UpdatedAt    time.Time    `db:"updated_at"     json:"updatedAt"`
}
