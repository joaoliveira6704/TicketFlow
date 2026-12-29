package services

import (
	"context"
	"log"
	"time"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

const (
	// ReservationTTL is how long a pending order holds its seats.
	ReservationTTL = 10 * time.Minute
	// ExpiryInterval is how often the background worker releases stale seats.
	ExpiryInterval = 30 * time.Second
)

// CreateItemInput is one requested ticket type of a new order.
type CreateItemInput struct {
	TicketTypeID string
	Quantity     int
	UnitPrice    int64
}

// CreateInput is the business input for a new reservation.
type CreateInput struct {
	EventID string
	Items   []CreateItemInput
}

// OrderStore is the subset of models.OrderModel used by the service.
type OrderStore interface {
	FindByUserID(ctx context.Context, userID string, status models.OrderStatus) ([]models.Order, error)
	FindByID(ctx context.Context, id string) (*models.Order, error)
	Create(ctx context.Context, order *models.Order) (*models.Order, error)
	Cancel(ctx context.Context, id, userID string) error
	ExpirePending(ctx context.Context) (int64, error)
	StatsByEvent(ctx context.Context, eventID string) (*models.EventStats, error)
	ConfirmPaid(ctx context.Context, messageID, orderID string) error
	CancelUnpaid(ctx context.Context, messageID, orderID string) error
	PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error)
}

type OrderService struct {
	store OrderStore
}

func NewOrderService(store OrderStore) *OrderService {
	return &OrderService{store: store}
}

func (s *OrderService) List(ctx context.Context, userID string, status models.OrderStatus) ([]models.Order, error) {
	return s.store.FindByUserID(ctx, userID, status)
}

// GetByID returns the order only when it belongs to userID. Another user's
// order is reported as not found so the endpoint does not leak its existence.
func (s *OrderService) GetByID(ctx context.Context, id, userID string) (*models.Order, error) {
	order, err := s.store.FindByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if order.UserID != userID {
		return nil, models.ErrNotFound
	}

	return order, nil
}

func (s *OrderService) Create(ctx context.Context, userID string, input CreateInput, now time.Time) (*models.Order, error) {
	if len(input.Items) == 0 {
		return nil, models.ErrValidation
	}

	seen := make(map[string]struct{}, len(input.Items))
	items := make([]models.OrderItem, 0, len(input.Items))
	var total int64

	for _, requested := range input.Items {
		if requested.TicketTypeID == "" || requested.Quantity <= 0 || requested.UnitPrice < 0 {
			return nil, models.ErrValidation
		}
		if _, duplicate := seen[requested.TicketTypeID]; duplicate {
			return nil, models.ErrDuplicateItem
		}
		seen[requested.TicketTypeID] = struct{}{}

		total += int64(requested.Quantity) * requested.UnitPrice
		items = append(items, models.OrderItem{
			TicketTypeID: requested.TicketTypeID,
			Quantity:     requested.Quantity,
			UnitPrice:    requested.UnitPrice,
		})
	}

	order := &models.Order{
		UserID:    userID,
		EventID:   input.EventID,
		Status:    models.OrderPending,
		Total:     total,
		ExpiresAt: now.Add(ReservationTTL),
		Items:     items,
	}

	return s.store.Create(ctx, order)
}

func (s *OrderService) Cancel(ctx context.Context, id, userID string) error {
	return s.store.Cancel(ctx, id, userID)
}

func (s *OrderService) Stats(ctx context.Context, eventID string) (*models.EventStats, error) {
	return s.store.StatsByEvent(ctx, eventID)
}

// ConfirmPaid applies payment.succeeded. messageID makes it safe to repeat.
func (s *OrderService) ConfirmPaid(ctx context.Context, messageID, orderID string) error {
	return s.store.ConfirmPaid(ctx, messageID, orderID)
}

// CancelUnpaid applies payment.failed. messageID makes it safe to repeat.
func (s *OrderService) CancelUnpaid(ctx context.Context, messageID, orderID string) error {
	return s.store.CancelUnpaid(ctx, messageID, orderID)
}

// PublishPending publishes the events saved with past order changes.
func (s *OrderService) PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error) {
	return s.store.PublishPending(ctx, limit, publish)
}

// ExpireOnce runs a single expiry pass. It is exported so the worker loop and
// the tests share the same code path.
func (s *OrderService) ExpireOnce(ctx context.Context) (int64, error) {
	return s.store.ExpirePending(ctx)
}

// RunExpiryWorker releases seats of pending orders older than ReservationTTL
// until ctx is cancelled. Safe to run in every replica thanks to the atomic
// UPDATE in the model.
func (s *OrderService) RunExpiryWorker(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = ExpiryInterval
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			expired, err := s.ExpireOnce(ctx)
			if err != nil {
				log.Printf("orders expiry worker: %v", err)
				continue
			}
			if expired > 0 {
				log.Printf("orders expiry worker: expired %d pending orders", expired)
			}
		}
	}
}
