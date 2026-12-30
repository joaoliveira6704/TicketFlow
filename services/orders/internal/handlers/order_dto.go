package handlers

type CreateOrderRequest struct {
	EventID string            `json:"eventId" binding:"required,uuid"`
	Items   []CreateOrderItem `json:"items"   binding:"required,min=1,dive"`
}

type CreateOrderItem struct {
	TicketTypeID string `json:"ticketTypeId" binding:"required,uuid"`
	Quantity     int    `json:"quantity"     binding:"required,min=1,max=10"`
}

// UpdateOrderRequest changes the invoice details. Fields left out stay as they are.
type UpdateOrderRequest struct {
	BillingName  *string `json:"billingName"  binding:"omitempty,min=2,max=120"`
	BillingTaxID *string `json:"billingTaxId" binding:"omitempty,alphanum,min=5,max=20"`
}

type StatsQuery struct {
	EventID string `form:"eventId" binding:"required,uuid"`
}

type OrderURI struct {
	ID string `uri:"id" binding:"required,uuid"`
}
