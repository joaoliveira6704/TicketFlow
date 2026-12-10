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
