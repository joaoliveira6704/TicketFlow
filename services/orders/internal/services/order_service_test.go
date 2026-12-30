package services

import (
	"context"
	"errors"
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
	plans     []time.Duration
	planErr   error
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
	return order, nil
}

func (f *fakeStore) Cancel(ctx context.Context, id, userID string) error {
	f.cancelID = id
	f.cancelUID = userID
	return f.cancelErr
}

func (f *fakeStore) Update(ctx context.Context, id, userID string, changes models.OrderChanges) (*models.Order, error) {
	return f.order, f.findErr
}

func (f *fakeStore) CancelForEvent(ctx context.Context, messageID, eventID string) error { return nil }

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

func (f *fakeStore) PlanRelease(ctx context.Context, orderID string, delay time.Duration) error {
	f.plans = append(f.plans, delay)
	return f.planErr
}

func (f *fakeStore) ReleaseSeats(ctx context.Context, limit int, release func(ctx context.Context, orderID string) error) (int, error) {
	return 1, release(ctx, "order-1")
}

// fakeEvents reserves everything at 1500 cents, the price set by the organizer.
type fakeEvents struct {
	err      error
	reserved int
	released []string
}

func (f *fakeEvents) Reserve(ctx context.Context, orderID, eventID, userID string, items []models.OrderItem) (*models.Reservation, error) {
	f.reserved++
	if f.err != nil {
		return nil, f.err
	}
	priced := make([]models.OrderItem, len(items))
	for i, item := range items {
		item.UnitPrice = 1500
		priced[i] = item
	}
	return &models.Reservation{Items: priced}, nil
}

func (f *fakeEvents) Release(ctx context.Context, orderID string) error {
	f.released = append(f.released, orderID)
	return f.err
}

func TestCreateComputesTotalAndExpiry(t *testing.T) {
	store := &fakeStore{}
	service := NewOrderService(store, &fakeEvents{})
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

	order, err := service.Create(context.Background(), "user-1", CreateInput{
		EventID: "event-1",
		Items: []CreateItemInput{
			{TicketTypeID: "type-1", Quantity: 2},
			{TicketTypeID: "type-2", Quantity: 1},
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
	if order.Total != 4500 {
		t.Fatalf("Total = %d, want 4500", order.Total)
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
	if order.ID == "" || len(store.plans) != 1 || store.plans[0] != HoldTTL {
		t.Fatalf("order id = %q, plans = %v, want one release planned after %v", order.ID, store.plans, HoldTTL)
	}
}

func TestCreateReleasesSeatsWhenItFails(t *testing.T) {
	broken := errors.New("database is down")
	cases := map[string]struct {
		store  *fakeStore
		events *fakeEvents
		want   error
	}{
		"sold out":        {&fakeStore{}, &fakeEvents{err: models.ErrSoldOut}, models.ErrSoldOut},
		"order not saved": {&fakeStore{createErr: broken}, &fakeEvents{}, broken},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := NewOrderService(tc.store, tc.events).Create(context.Background(), "user-1", CreateInput{
				EventID: "event-1", Items: []CreateItemInput{{TicketTypeID: "type-1", Quantity: 1}},
			}, time.Now())
			if !errors.Is(err, tc.want) {
				t.Fatalf("error = %v, want %v", err, tc.want)
			}
			if plans := tc.store.plans; len(plans) != 2 || plans[1] != 0 {
				t.Fatalf("plans = %v, want an immediate release after the failure", plans)
			}
		})
	}
}

func TestCreateDoesNotReserveWithoutAPlannedRelease(t *testing.T) {
	events := &fakeEvents{}
	service := NewOrderService(&fakeStore{planErr: errors.New("database is down")}, events)
	_, err := service.Create(context.Background(), "user-1", CreateInput{
		EventID: "event-1", Items: []CreateItemInput{{TicketTypeID: "type-1", Quantity: 1}},
	}, time.Now())
	if err == nil || events.reserved != 0 {
		t.Fatalf("error = %v, reservations = %d, want an error and no reservation", err, events.reserved)
	}
}

func TestReleaseOnceCallsEvents(t *testing.T) {
	events := &fakeEvents{}
	if n, err := NewOrderService(&fakeStore{}, events).ReleaseOnce(context.Background()); err != nil || n != 1 {
		t.Fatalf("ReleaseOnce = (%d, %v), want (1, nil)", n, err)
	}
	if len(events.released) != 1 || events.released[0] != "order-1" {
		t.Fatalf("released = %v, want [order-1]", events.released)
	}
}

func TestCreateRejectsDuplicateTicketTypes(t *testing.T) {
	service := NewOrderService(&fakeStore{}, &fakeEvents{})

	_, err := service.Create(context.Background(), "user-1", CreateInput{
		EventID: "event-1",
		Items: []CreateItemInput{
			{TicketTypeID: "type-1", Quantity: 1},
			{TicketTypeID: "type-1", Quantity: 2},
		},
	}, time.Now())
	if err != models.ErrDuplicateItem {
		t.Fatalf("Create error = %v, want %v", err, models.ErrDuplicateItem)
	}
}

func TestCreateRejectsInvalidItems(t *testing.T) {
	service := NewOrderService(&fakeStore{}, &fakeEvents{})

	cases := map[string]CreateInput{
		"no items":      {EventID: "event-1"},
		"zero quantity": {EventID: "event-1", Items: []CreateItemInput{{TicketTypeID: "type-1", Quantity: 0}}},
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
	service := NewOrderService(&fakeStore{order: &models.Order{ID: "order-1", UserID: "user-2"}}, &fakeEvents{})

	if _, err := service.GetByID(context.Background(), "order-1", "user-1"); err != models.ErrNotFound {
		t.Fatalf("GetByID error = %v, want %v", err, models.ErrNotFound)
	}
}

func TestGetByIDReturnsOwnOrder(t *testing.T) {
	want := &models.Order{ID: "order-1", UserID: "user-1"}
	service := NewOrderService(&fakeStore{order: want}, &fakeEvents{})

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
	service := NewOrderService(store, &fakeEvents{})

	got, err := service.List(context.Background(), "user-1", models.OrderPending)
	if err != nil {
		t.Fatalf("List returned error: %v", err)
	}
	if len(got) != 1 || store.findArg != models.OrderPending {
		t.Fatalf("List = %+v, status = %q, want one pending order", got, store.findArg)
	}
}

func TestCancelPropagatesConflict(t *testing.T) {
	service := NewOrderService(&fakeStore{cancelErr: models.ErrConflict}, &fakeEvents{})

	if err := service.Cancel(context.Background(), "order-1", "user-1"); err != models.ErrConflict {
		t.Fatalf("Cancel error = %v, want %v", err, models.ErrConflict)
	}
}

func TestStatsPassesEventID(t *testing.T) {
	want := &models.EventStats{EventID: "event-1", ConfirmedOrders: 3}
	store := &fakeStore{stats: want}
	service := NewOrderService(store, &fakeEvents{})

	got, err := service.Stats(context.Background(), "event-1")
	if err != nil {
		t.Fatalf("Stats returned error: %v", err)
	}
	if got != want || store.statsArg != "event-1" {
		t.Fatalf("Stats = %+v (event %q), want %+v", got, store.statsArg, want)
	}
}

func TestExpireOnceReturnsCount(t *testing.T) {
	service := NewOrderService(&fakeStore{expired: 4}, &fakeEvents{})

	got, err := service.ExpireOnce(context.Background())
	if err != nil || got != 4 {
		t.Fatalf("ExpireOnce = (%d, %v), want (4, nil)", got, err)
	}
}

func TestRunExpiryWorkerStopsOnContextCancel(t *testing.T) {
	store := &fakeStore{expireCh: make(chan struct{}, 1)}
	service := NewOrderService(store, &fakeEvents{})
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
