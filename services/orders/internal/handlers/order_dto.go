package handlers

type CreateOrderRequest struct {
	EventID string            `json:"eventId" binding:"required,uuid"`
	Items   []CreateOrderItem `json:"items"   binding:"required,min=1,dive"`
}

type CreateOrderItem struct {
	TicketTypeID string `json:"ticketTypeId" binding:"required,uuid"`
	Quantity     int    `json:"quantity"     binding:"required,min=1,max=10"`
	// UnitPrice is sent in cents. It is temporary: once Orders calls Events to
	// reserve seats, the price comes from the ticket type, not from the client.
	UnitPrice int64 `json:"unitPrice" binding:"min=0"`
}

type StatsQuery struct {
	EventID string `form:"eventId" binding:"required,uuid"`
}

type OrderURI struct {
	ID string `uri:"id" binding:"required,uuid"`
}
