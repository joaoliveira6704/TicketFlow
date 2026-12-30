package services

import (
	"context"
	"time"
	"uuid"

	"github.com/rs/zerolog/log"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

const (
	// ReservationTTL is how long a pending order holds its seats.
	ReservationTTL = 10 * time.Minute
	// ExpiryInterval is how often the background worker releases stale seats.
	ExpiryInterval = 30 * time.Second
	// ReleaseInterval is how often seats of cancelled and expired orders go back to Events.
	ReleaseInterval = 2 * time.Second
	// HoldTTL is when reserved seats are released if the order was never saved
	// (crash or lost answer). Much longer than any request to Events.
	HoldTTL = 2 * time.Minute

	releaseBatch = 50
)

// CreateItemInput is one requested ticket type of a new order.
type CreateItemInput struct {
	TicketTypeID string
	Quantity     int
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
	Update(ctx context.Context, id, userID string, changes models.OrderChanges) (*models.Order, error)
	Cancel(ctx context.Context, id, userID string) error
	ExpirePending(ctx context.Context) (int64, error)
	StatsByEvent(ctx context.Context, eventID string) (*models.EventStats, error)
	ConfirmPaid(ctx context.Context, messageID, orderID string) error
	CancelUnpaid(ctx context.Context, messageID, orderID string) error
	CancelForEvent(ctx context.Context, messageID, eventID string) error
	PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error)
	PlanRelease(ctx context.Context, orderID string, delay time.Duration) error
	ReleaseSeats(ctx context.Context, limit int, release func(ctx context.Context, orderID string) error) (int, error)
}

// SeatReserver is the Events service, which owns the seats and the prices.
type SeatReserver interface {
	Reserve(ctx context.Context, orderID, eventID, userID string, items []models.OrderItem) (*models.Reservation, error)
	Release(ctx context.Context, orderID string) error
}

type OrderService struct {
	store OrderStore
	seats SeatReserver
}

func NewOrderService(store OrderStore, seats SeatReserver) *OrderService {
	return &OrderService{store: store, seats: seats}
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

// Create reserves the seats in Events and saves the pending order. The total uses
// the prices Events answers with, never one sent by the client.
func (s *OrderService) Create(ctx context.Context, userID string, input CreateInput, now time.Time) (*models.Order, error) {
	if len(input.Items) == 0 {
		return nil, models.ErrValidation
	}

	seen := make(map[string]struct{}, len(input.Items))
	items := make([]models.OrderItem, 0, len(input.Items))

	for _, requested := range input.Items {
		if requested.TicketTypeID == "" || requested.Quantity <= 0 {
			return nil, models.ErrValidation
		}
		if _, duplicate := seen[requested.TicketTypeID]; duplicate {
			return nil, models.ErrDuplicateItem
		}
		seen[requested.TicketTypeID] = struct{}{}

		items = append(items, models.OrderItem{TicketTypeID: requested.TicketTypeID, Quantity: requested.Quantity})
	}

	// Saved before calling Events: whatever fails from here on, the seats go back
	orderID := uuid.NewV4().String()
	if err := s.store.PlanRelease(ctx, orderID, HoldTTL); err != nil {
		return nil, err
	}
	order, err := s.reserveAndSave(ctx, orderID, userID, input.EventID, items, now)
	if err != nil {
		// Release now instead of after HoldTTL, even if the client already left
		if planErr := s.store.PlanRelease(context.WithoutCancel(ctx), orderID, 0); planErr != nil {
			log.Ctx(ctx).Error().Err(planErr).Str("orderId", orderID).Msg("seats will only be released later")
		}
		return nil, err
	}
	return order, nil
}

func (s *OrderService) reserveAndSave(ctx context.Context, orderID, userID, eventID string, items []models.OrderItem, now time.Time) (*models.Order, error) {
	reserved, err := s.seats.Reserve(ctx, orderID, eventID, userID, items)
	if err != nil {
		return nil, err
	}
	var total int64
	for _, item := range reserved.Items {
		total += int64(item.Quantity) * item.UnitPrice
	}

	return s.store.Create(ctx, &models.Order{
		ID:          orderID,
		UserID:      userID,
		EventID:     eventID,
		Status:      models.OrderPending,
		Total:       total,
		ExpiresAt:   now.Add(ReservationTTL),
		Items:       reserved.Items,
		CancelUntil: reserved.CancelUntil,
	})
}

// Update changes the invoice details of an order that is still pending or confirmed.
func (s *OrderService) Update(ctx context.Context, id, userID string, changes models.OrderChanges) (*models.Order, error) {
	return s.store.Update(ctx, id, userID, changes)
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

// CancelForEvent applies event.updated of a cancelled event. messageID makes it safe to repeat.
func (s *OrderService) CancelForEvent(ctx context.Context, messageID, eventID string) error {
	return s.store.CancelForEvent(ctx, messageID, eventID)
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

// RunExpiryWorker expires pending orders older than ReservationTTL until ctx is
// cancelled. Safe to run in every replica thanks to the atomic UPDATE in the model.
func (s *OrderService) RunExpiryWorker(ctx context.Context, interval time.Duration) {
	every(ctx, interval, func(ctx context.Context) {
		expired, err := s.ExpireOnce(ctx)
		if err != nil {
			log.Ctx(ctx).Error().Err(err).Msg("expiry worker failed")
			return
		}
		if expired > 0 {
			log.Ctx(ctx).Info().Int64("orders", expired).Msg("pending orders expired")
		}
	})
}

// ReleaseOnce gives back to Events the seats that are due.
func (s *OrderService) ReleaseOnce(ctx context.Context) (int, error) {
	return s.store.ReleaseSeats(ctx, releaseBatch, s.seats.Release)
}

// RunSeatReleaser retries ReleaseOnce until ctx is cancelled: while Events is
// down, the releases wait in the database. Safe to run in every replica.
func (s *OrderService) RunSeatReleaser(ctx context.Context, interval time.Duration) {
	every(ctx, interval, func(ctx context.Context) {
		released, err := s.ReleaseOnce(ctx)
		if err != nil {
			log.Ctx(ctx).Error().Err(err).Msg("could not release seats, will retry")
		}
		if released > 0 {
			log.Ctx(ctx).Info().Int("orders", released).Msg("seats released")
		}
	})
}

// every runs work at each interval, with a new correlation id, until ctx is cancelled.
func every(ctx context.Context, interval time.Duration, work func(context.Context)) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			work(correlation.With(ctx, ""))
		}
	}
}
