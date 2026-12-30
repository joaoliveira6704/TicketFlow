package handlers

// UpdateTicketRequest is the body of PATCH /api/tickets/{code}.
type UpdateTicketRequest struct {
	HolderName string `json:"holderName" binding:"required,min=2,max=120"`
}
