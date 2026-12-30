package services

import (
	"context"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
)

// TicketStore is the subset of models.TicketModel used by the service.
type TicketStore interface {
	FindByUserID(ctx context.Context, userID string) ([]models.Ticket, error)
	FindByCode(ctx context.Context, code string) (*models.Ticket, error)
	Validate(ctx context.Context, code string) (*models.Ticket, error)
	SetHolder(ctx context.Context, code, userID, holderName string) (*models.Ticket, error)
	Delete(ctx context.Context, code, userID string) error
	IssueForOrder(ctx context.Context, messageID string, order models.ConfirmedOrder) error
	CancelForOrder(ctx context.Context, messageID, orderID string) error
	PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error)
}

type TicketService struct {
	store TicketStore
}

func NewTicketService(store TicketStore) *TicketService {
	return &TicketService{store: store}
}

func (s *TicketService) ListByUser(ctx context.Context, userID string) ([]models.Ticket, error) {
	return s.store.FindByUserID(ctx, userID)
}

func (s *TicketService) GetByCode(ctx context.Context, code string) (*models.Ticket, error) {
	return s.store.FindByCode(ctx, code)
}

func (s *TicketService) Validate(ctx context.Context, code string) (*models.Ticket, error) {
	return s.store.Validate(ctx, code)
}

// SetHolder names who will use a valid ticket of userID.
func (s *TicketService) SetHolder(ctx context.Context, code, userID, holderName string) (*models.Ticket, error) {
	return s.store.SetHolder(ctx, code, userID, holderName)
}

// Delete removes a used or cancelled ticket of userID.
func (s *TicketService) Delete(ctx context.Context, code, userID string) error {
	return s.store.Delete(ctx, code, userID)
}

// IssueForOrder applies order.confirmed. messageID makes it safe to repeat.
func (s *TicketService) IssueForOrder(ctx context.Context, messageID string, order models.ConfirmedOrder) error {
	return s.store.IssueForOrder(ctx, messageID, order)
}

// CancelForOrder applies order.cancelled. messageID makes it safe to repeat.
func (s *TicketService) CancelForOrder(ctx context.Context, messageID, orderID string) error {
	return s.store.CancelForOrder(ctx, messageID, orderID)
}

// PublishPending publishes the events saved with past ticket changes.
func (s *TicketService) PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error) {
	return s.store.PublishPending(ctx, limit, publish)
}
