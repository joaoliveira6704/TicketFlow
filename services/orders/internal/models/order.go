package models

import "time"

type OrderStatus string

const (
	OrderPending   OrderStatus = "pending"
	OrderConfirmed OrderStatus = "confirmed"
	OrderCancelled OrderStatus = "cancelled"
	OrderExpired   OrderStatus = "expired"
)

// IsValidOrderStatus reports whether status is one of the known order states.
func IsValidOrderStatus(status OrderStatus) bool {
	switch status {
	case OrderPending, OrderConfirmed, OrderCancelled, OrderExpired:
		return true
	default:
		return false
	}
}

type Order struct {
	ID        string      `db:"id"         json:"id"`
	UserID    string      `db:"user_id"    json:"userId"`
	EventID   string      `db:"event_id"   json:"eventId"`
	Status    OrderStatus `db:"status"     json:"status"`
	Total     int64       `db:"total"      json:"total"` // cents, never float for money
	CreatedAt time.Time   `db:"created_at" json:"createdAt"`
	ExpiresAt time.Time   `db:"expires_at" json:"expiresAt"`
	UpdatedAt time.Time   `db:"updated_at" json:"updatedAt"`
	// Until when a paid order can be cancelled. Nil: no limit.
	CancelUntil *time.Time `db:"cancel_until" json:"cancelUntil"`
	// Invoice details, optional
	BillingName  *string     `db:"billing_name"   json:"billingName"`
	BillingTaxID *string     `db:"billing_tax_id" json:"billingTaxId"`
	Items        []OrderItem `db:"-"              json:"items"`
}

// OrderChanges are the fields a customer can change. Nil: leave as it is.
type OrderChanges struct {
	BillingName  *string
	BillingTaxID *string
}

// Reservation is what Events answers when it holds the seats of an order.
type Reservation struct {
	Items       []OrderItem // with the prices set by the organizer
	CancelUntil *time.Time
}

type OrderItem struct {
	ID           string `db:"id"             json:"id"`
	OrderID      string `db:"order_id"       json:"-"`
	TicketTypeID string `db:"ticket_type_id" json:"ticketTypeId"`
	Quantity     int    `db:"quantity"       json:"quantity"`
	UnitPrice    int64  `db:"unit_price"     json:"unitPrice"`
}

// EventStats aggregates the orders of a single event for the organizer report.
type EventStats struct {
	EventID         string `json:"eventId"`
	PendingOrders   int64  `json:"pendingOrders"`
	ConfirmedOrders int64  `json:"confirmedOrders"`
	CancelledOrders int64  `json:"cancelledOrders"`
	ExpiredOrders   int64  `json:"expiredOrders"`
	TicketsSold     int64  `json:"ticketsSold"`  // confirmed orders only
	RevenueCents    int64  `json:"revenueCents"` // confirmed orders only
}
