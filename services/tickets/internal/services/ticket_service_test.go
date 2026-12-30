package services

import (
	"context"
	"errors"
	"testing"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
)

type fakeStore struct {
	tickets []models.Ticket
	ticket  *models.Ticket
	err     error
}

func (f *fakeStore) FindByUserID(ctx context.Context, userID string) ([]models.Ticket, error) {
	return f.tickets, f.err
}

func (f *fakeStore) FindByCode(ctx context.Context, code string) (*models.Ticket, error) {
	return f.ticket, f.err
}

func (f *fakeStore) Validate(ctx context.Context, code string) (*models.Ticket, error) {
	return f.ticket, f.err
}

func (f *fakeStore) SetHolder(ctx context.Context, code, userID, holderName string) (*models.Ticket, error) {
	return f.ticket, f.err
}

func (f *fakeStore) Delete(ctx context.Context, code, userID string) error { return f.err }

func (f *fakeStore) IssueForOrder(ctx context.Context, messageID string, order models.ConfirmedOrder) error {
	return f.err
}

func (f *fakeStore) CancelForOrder(ctx context.Context, messageID, orderID string) error {
	return f.err
}

func (f *fakeStore) PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error) {
	return 0, f.err
}

func TestTicketServiceListByUser(t *testing.T) {
	want := []models.Ticket{{ID: "1", UserID: "u1"}}
	service := NewTicketService(&fakeStore{tickets: want})

	got, err := service.ListByUser(context.Background(), "u1")
	if err != nil {
		t.Fatalf("ListByUser returned error: %v", err)
	}
	if len(got) != 1 || got[0].ID != "1" {
		t.Fatalf("ListByUser = %+v, want %+v", got, want)
	}
}

func TestTicketServiceGetByCodeNotFound(t *testing.T) {
	service := NewTicketService(&fakeStore{err: models.ErrNotFound})

	if _, err := service.GetByCode(context.Background(), "abc"); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("GetByCode error = %v, want %v", err, models.ErrNotFound)
	}
}

func TestTicketServiceValidateConflict(t *testing.T) {
	service := NewTicketService(&fakeStore{err: models.ErrConflict})

	if _, err := service.Validate(context.Background(), "abc"); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("Validate error = %v, want %v", err, models.ErrConflict)
	}
}
