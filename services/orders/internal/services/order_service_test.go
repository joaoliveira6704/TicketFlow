package services

import (
	"context"
	"testing"
	"time"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
)

type fakeStore struct {
	orders []models.Order
	order  *models.Order
	stats  *models.EventStats

	findErr   error
	createErr error
	cancelErr error
	expireErr error

	expired   int64
	expireCh  chan struct{}
	createArg *models.Order
	cancelID  string
	cancelUID string
	statsArg  string
	findArg   models.OrderStatus
}

func (f *fakeStore) FindByUserID(ctx context.Context, userID string, status models.OrderStatus) ([]models.Order, error) {
	f.findArg = status
	return f.orders, f.findErr
}

func (f *fakeStore) FindByID(ctx context.Context, id string) (*models.Order, error) {
	return f.order, f.findErr
}

func (f *fakeStore) Create(ctx context.Context, order *models.Order) (*models.Order, error) {
	f.createArg = order
	if f.createErr != nil {
		return nil, f.createErr
	}
	order.ID = "order-1"
	return order, nil
}

func (f *fakeStore) Cancel(ctx context.Context, id, userID string) error {
	f.cancelID = id
	f.cancelUID = userID
	return f.cancelErr
}

func (f *fakeStore) ExpirePending(ctx context.Context) (int64, error) {
	if f.expireCh != nil {
		select {
		case f.expireCh <- struct{}{}:
		default:
		}
	}
	return f.expired, f.expireErr
}

func (f *fakeStore) StatsByEvent(ctx context.Context, eventID string) (*models.EventStats, error) {
	f.statsArg = eventID
	return f.stats, nil
}

func (f *fakeStore) ConfirmPaid(ctx context.Context, messageID, orderID string) error { return nil }

func (f *fakeStore) CancelUnpaid(ctx context.Context, messageID, orderID string) error { return nil }

func (f *fakeStore) PublishPending(ctx context.Context, limit int, publish func(context.Context, models.Event) error) (int, error) {
	return 0, nil
}

func TestCreateComputesTotalAndExpiry(t *testing.T) {
	store := &fakeStore{}
	service := NewOrderService(store)
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

	order, err := service.Create(context.Background(), "user-1", CreateInput{
		EventID: "event-1",
		Items: []CreateItemInput{
			{TicketTypeID: "type-1", Quantity: 2, UnitPrice: 1500},
			{TicketTypeID: "type-2", Quantity: 1, UnitPrice: 2500},
		},
	}, now)
	if err != nil {
		t.Fatalf("Create returned error: %v", err)
	}

	if order.UserID != "user-1" || order.EventID != "event-1" {
		t.Fatalf("Create order = %+v, want user-1/event-1", order)
	}
	if order.Status != models.OrderPending {
		t.Fatalf("Status = %q, want %q", order.Status, models.OrderPending)
	}
	if order.Total != 5500 {
		t.Fatalf("Total = %d, want 5500", order.Total)
	}
	if want := now.Add(ReservationTTL); !order.ExpiresAt.Equal(want) {
		t.Fatalf("ExpiresAt = %v, want %v", order.ExpiresAt, want)
	}
	if len(order.Items) != 2 {
		t.Fatalf("Items = %d, want 2", len(order.Items))
	}
	if store.createArg != order {
		t.Fatal("service did not persist the built order")
	}
}

func TestCreateRejectsDuplicateTicketTypes(t *testing.T) {
	service := NewOrderService(&fakeStore{})

	_, err := service.Create(context.Background(), "user-1", CreateInput{
		EventID: "event-1",
		Items: []CreateItemInput{
			{TicketTypeID: "type-1", Quantity: 1, UnitPrice: 1000},
			{TicketTypeID: "type-1", Quantity: 2, UnitPrice: 1000},
		},
	}, time.Now())
	if err != models.ErrDuplicateItem {
		t.Fatalf("Create error = %v, want %v", err, models.ErrDuplicateItem)
	}
}

func TestCreateRejectsInvalidItems(t *testing.T) {
	service := NewOrderService(&fakeStore{})

	cases := map[string]CreateInput{
		"no items":      {EventID: "event-1"},
		"zero quantity": {EventID: "event-1", Items: []CreateItemInput{{TicketTypeID: "type-1", Quantity: 0}}},
		"negative price": {EventID: "event-1", Items: []CreateItemInput{
			{TicketTypeID: "type-1", Quantity: 1, UnitPrice: -1},
		}},
	}

	for name, input := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := service.Create(context.Background(), "user-1", input, time.Now()); err != models.ErrValidation {
				t.Fatalf("Create error = %v, want %v", err, models.ErrValidation)
			}
		})
	}
}

func TestGetByIDHidesOtherUsersOrders(t *testing.T) {
	service := NewOrderService(&fakeStore{order: &models.Order{ID: "order-1", UserID: "user-2"}})

	if _, err := service.GetByID(context.Background(), "order-1", "user-1"); err != models.ErrNotFound {
		t.Fatalf("GetByID error = %v, want %v", err, models.ErrNotFound)
	}
}

func TestGetByIDReturnsOwnOrder(t *testing.T) {
	want := &models.Order{ID: "order-1", UserID: "user-1"}
	service := NewOrderService(&fakeStore{order: want})

	got, err := service.GetByID(context.Background(), "order-1", "user-1")
	if err != nil {
		t.Fatalf("GetByID returned error: %v", err)
	}
	if got != want {
		t.Fatalf("GetByID = %+v, want %+v", got, want)
	}
}

func TestListPassesStatusFilter(t *testing.T) {
	store := &fakeStore{orders: []models.Order{{ID: "order-1"}}}
	service := NewOrderService(store)

	got, err := service.List(context.Background(), "user-1", models.OrderPending)
	if err != nil {
		t.Fatalf("List returned error: %v", err)
	}
	if len(got) != 1 || store.findArg != models.OrderPending {
		t.Fatalf("List = %+v, status = %q, want one pending order", got, store.findArg)
	}
}

func TestCancelPropagatesConflict(t *testing.T) {
	service := NewOrderService(&fakeStore{cancelErr: models.ErrConflict})

	if err := service.Cancel(context.Background(), "order-1", "user-1"); err != models.ErrConflict {
		t.Fatalf("Cancel error = %v, want %v", err, models.ErrConflict)
	}
}

func TestStatsPassesEventID(t *testing.T) {
	want := &models.EventStats{EventID: "event-1", ConfirmedOrders: 3}
	store := &fakeStore{stats: want}
	service := NewOrderService(store)

	got, err := service.Stats(context.Background(), "event-1")
	if err != nil {
		t.Fatalf("Stats returned error: %v", err)
	}
	if got != want || store.statsArg != "event-1" {
		t.Fatalf("Stats = %+v (event %q), want %+v", got, store.statsArg, want)
	}
}

func TestExpireOnceReturnsCount(t *testing.T) {
	service := NewOrderService(&fakeStore{expired: 4})

	got, err := service.ExpireOnce(context.Background())
	if err != nil || got != 4 {
		t.Fatalf("ExpireOnce = (%d, %v), want (4, nil)", got, err)
	}
}

func TestRunExpiryWorkerStopsOnContextCancel(t *testing.T) {
	store := &fakeStore{expireCh: make(chan struct{}, 1)}
	service := NewOrderService(store)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})

	go func() {
		service.RunExpiryWorker(ctx, time.Millisecond)
		close(done)
	}()

	select {
	case <-store.expireCh:
	case <-time.After(time.Second):
		t.Fatal("expiry worker did not run")
	}

	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("expiry worker did not stop after context cancel")
	}
}
