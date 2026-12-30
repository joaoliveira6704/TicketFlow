package messaging

// Integration tests against PostgreSQL and RabbitMQ. They run when DATABASE_URL
// (and RABBITMQ_URL, for the broker test) is set, as in CI, in their own schema.

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	amqp "github.com/rabbitmq/amqp091-go"

	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/config"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/correlation"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/orders/internal/services"
)

const (
	schema = "orders_messaging_test"
	userID = "00000000-0000-0000-0000-000000000001"
)

// fakeEvents stands in for the Events service and remembers the released orders.
type fakeEvents struct {
	mu       sync.Mutex
	deadline *time.Time // cancelUntil of the reservations
	err      error
	released []string
}

func (f *fakeEvents) Reserve(_ context.Context, _, _, _ string, items []models.OrderItem) (*models.Reservation, error) {
	priced := make([]models.OrderItem, len(items))
	for i, item := range items {
		item.UnitPrice = 2500
		priced[i] = item
	}
	return &models.Reservation{Items: priced, CancelUntil: f.deadline}, nil
}

func (f *fakeEvents) Release(_ context.Context, orderID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.released = append(f.released, orderID)
	return nil
}

func newService(t *testing.T) (*services.OrderService, *pgxpool.Pool) {
	t.Helper()
	return newServiceWith(t, &fakeEvents{})
}

func newServiceWith(t *testing.T, events *fakeEvents) (*services.OrderService, *pgxpool.Pool) {
	t.Helper()
	rawURL := os.Getenv("DATABASE_URL")
	if rawURL == "" {
		t.Skip("DATABASE_URL is not set")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	query := parsed.Query()
	query.Set("search_path", schema)
	parsed.RawQuery = query.Encode()

	ctx := context.Background()
	pool, err := config.NewPool(ctx, parsed.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := pool.Exec(ctx, "DROP SCHEMA IF EXISTS "+schema+" CASCADE; CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	files, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	sort.Strings(files)
	for _, file := range files {
		sql, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
	}
	return services.NewOrderService(models.NewOrderModel(pool), events), pool
}

func createOrder(t *testing.T, service *services.OrderService, now time.Time) *models.Order {
	t.Helper()
	order, err := service.Create(correlation.With(context.Background(), "corr-1"), userID, services.CreateInput{
		EventID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
		Items: []services.CreateItemInput{
			{TicketTypeID: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", Quantity: 2},
		},
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	return order
}

func payment(t *testing.T, messageID, eventType, orderID string) []byte {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"id": messageID, "type": eventType, "correlationId": "corr-pay", "data": map[string]string{"orderId": orderID},
	})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

// drain publishes everything in the outbox to a slice.
func drain(t *testing.T, service *services.OrderService) []models.Event {
	t.Helper()
	var events []models.Event
	_, err := service.PublishPending(context.Background(), 100, func(_ context.Context, event models.Event) error {
		events = append(events, event)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return events
}

func wantTypes(t *testing.T, events []models.Event, want ...string) {
	t.Helper()
	got := make([]string, 0, len(events))
	for _, event := range events {
		got = append(got, event.Type)
	}
	if len(got) != len(want) {
		t.Fatalf("events = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("events = %v, want %v", got, want)
		}
	}
}

func wantStatus(t *testing.T, service *services.OrderService, id string, want models.OrderStatus) {
	t.Helper()
	order, err := service.GetByID(context.Background(), id, userID)
	if err != nil {
		t.Fatal(err)
	}
	if order.Status != want {
		t.Fatalf("status = %s, want %s", order.Status, want)
	}
}

const (
	message1 = "10000000-0000-4000-8000-000000000001"
	message2 = "10000000-0000-4000-8000-000000000002"
)

func TestPaymentSucceededConfirmsOnce(t *testing.T) {
	service, _ := newService(t)
	order := createOrder(t, service, time.Now())

	for range 2 { // the second one is a redelivery
		if err := handleMessage(context.Background(), service, payment(t, message1, paymentSucceeded, order.ID)); err != nil {
			t.Fatal(err)
		}
	}

	wantStatus(t, service, order.ID, models.OrderConfirmed)
	events := drain(t, service)
	wantTypes(t, events, models.EventOrderCreated, models.EventOrderConfirmed)
	if events[0].CorrelationID != "corr-1" || events[1].CorrelationID != "corr-pay" {
		t.Fatalf("correlation ids = %q, %q", events[0].CorrelationID, events[1].CorrelationID)
	}
	var data struct {
		OrderID, UserID, EventID string
		Items                    []models.OrderItem
	}
	if err := json.Unmarshal(events[1].Data, &data); err != nil {
		t.Fatal(err)
	}
	if data.OrderID != order.ID || data.UserID != userID || len(data.Items) != 1 || data.Items[0].Quantity != 2 {
		t.Fatalf("order.confirmed data = %s", events[1].Data)
	}
}

func TestPaymentFailedCancelsWithoutRefund(t *testing.T) {
	service, _ := newService(t)
	order := createOrder(t, service, time.Now())

	if err := handleMessage(context.Background(), service, payment(t, message1, paymentFailed, order.ID)); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, service, order.ID, models.OrderCancelled)
	wantTypes(t, drain(t, service), models.EventOrderCreated)

	// The customer retried just before the failure was handled: they must be refunded
	if err := handleMessage(context.Background(), service, payment(t, message2, paymentSucceeded, order.ID)); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, service, order.ID, models.OrderCancelled)
	wantTypes(t, drain(t, service), models.EventOrderCancelled)
}

func TestPaymentForExpiredOrderAsksForRefund(t *testing.T) {
	service, _ := newService(t)
	order := createOrder(t, service, time.Now().Add(-time.Hour))
	if _, err := service.ExpireOnce(context.Background()); err != nil {
		t.Fatal(err)
	}

	if err := handleMessage(context.Background(), service, payment(t, message1, paymentSucceeded, order.ID)); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, service, order.ID, models.OrderExpired)
	wantTypes(t, drain(t, service), models.EventOrderCreated, models.EventOrderCancelled)
}

func TestConcurrentCancelAndPayment(t *testing.T) {
	service, _ := newService(t)
	for range 10 {
		order := createOrder(t, service, time.Now())
		drain(t, service)

		var (
			wg        sync.WaitGroup
			cancelErr error
			payErr    error
		)
		wg.Add(2)
		go func() { defer wg.Done(); cancelErr = service.Cancel(context.Background(), order.ID, userID) }()
		// The order id is unique, so it also works as a message id
		go func() { defer wg.Done(); payErr = service.ConfirmPaid(context.Background(), order.ID, order.ID) }()
		wg.Wait()
		if payErr != nil {
			t.Fatal(payErr)
		}

		if cancelErr != nil {
			t.Fatal(cancelErr)
		}

		// Whoever wins, the order ends cancelled and the last event asks for the refund
		wantStatus(t, service, order.ID, models.OrderCancelled)
		events := drain(t, service)
		if len(events) != 2 || events[1].Type != models.EventOrderCancelled {
			t.Fatalf("events = %+v, want order.cancelled last", events)
		}
	}
}

func TestCancelPaidOrder(t *testing.T) {
	service, _ := newService(t)
	order := createOrder(t, service, time.Now())
	if err := service.ConfirmPaid(context.Background(), message1, order.ID); err != nil {
		t.Fatal(err)
	}

	if err := service.Cancel(context.Background(), order.ID, "00000000-0000-0000-0000-000000000002"); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("cancel by another user = %v, want %v", err, models.ErrNotFound)
	}
	if err := service.Cancel(context.Background(), order.ID, userID); err != nil {
		t.Fatal(err)
	}
	if err := service.Cancel(context.Background(), order.ID, userID); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("second cancel = %v, want %v", err, models.ErrConflict)
	}

	wantStatus(t, service, order.ID, models.OrderCancelled)
	wantTypes(t, drain(t, service), models.EventOrderCreated, models.EventOrderConfirmed, models.EventOrderCancelled)
}

func TestCancellationDeadline(t *testing.T) {
	passed := time.Now().Add(-time.Minute)
	service, _ := newServiceWith(t, &fakeEvents{deadline: &passed})
	ctx := context.Background()

	unpaid := createOrder(t, service, time.Now())
	if err := service.Cancel(ctx, unpaid.ID, userID); err != nil {
		t.Fatalf("an unpaid order can always be cancelled: %v", err)
	}
	paid := createOrder(t, service, time.Now())
	if err := service.ConfirmPaid(ctx, message1, paid.ID); err != nil {
		t.Fatal(err)
	}
	if err := service.Cancel(ctx, paid.ID, userID); !errors.Is(err, models.ErrCancellationClosed) {
		t.Fatalf("error = %v, want %v", err, models.ErrCancellationClosed)
	}
	wantStatus(t, service, paid.ID, models.OrderConfirmed)
}

func TestCancelledEventRefundsItsOrders(t *testing.T) {
	passed := time.Now().Add(-time.Minute) // the deadline does not matter here
	service, _ := newServiceWith(t, &fakeEvents{deadline: &passed})
	ctx := context.Background()
	const eventID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"

	pending, paid := createOrder(t, service, time.Now()), createOrder(t, service, time.Now())
	if err := service.ConfirmPaid(ctx, message1, paid.ID); err != nil {
		t.Fatal(err)
	}
	drain(t, service)

	updated := func(status string) []byte {
		return []byte(`{"id":"` + message2 + `","type":"event.updated","data":{"eventId":"` + eventID + `","status":"` + status + `"}}`)
	}
	if err := handleMessage(ctx, service, updated("published")); err != nil {
		t.Fatal(err)
	}
	wantStatus(t, service, paid.ID, models.OrderConfirmed)

	for range 2 { // the second delivery is a duplicate
		if err := handleMessage(ctx, service, updated("cancelled")); err != nil {
			t.Fatal(err)
		}
	}
	wantStatus(t, service, pending.ID, models.OrderCancelled)
	wantStatus(t, service, paid.ID, models.OrderCancelled)
	wantTypes(t, drain(t, service), models.EventOrderCancelled, models.EventOrderCancelled)

	// Seats reserved just before the cancellation, order saved after it
	_, err := service.Create(ctx, userID, services.CreateInput{EventID: eventID, Items: []services.CreateItemInput{
		{TicketTypeID: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", Quantity: 1},
	}}, time.Now())
	if !errors.Is(err, models.ErrEventNotOnSale) {
		t.Fatalf("error = %v, want %v", err, models.ErrEventNotOnSale)
	}
}

func TestUpdateInvoiceDetails(t *testing.T) {
	service, _ := newService(t)
	ctx := context.Background()
	order := createOrder(t, service, time.Now())
	name, taxID := "Ana Silva", "PT123456789"

	if _, err := service.Update(ctx, order.ID, userID, models.OrderChanges{BillingName: &name}); err != nil {
		t.Fatal(err)
	}
	got, err := service.Update(ctx, order.ID, userID, models.OrderChanges{BillingTaxID: &taxID})
	if err != nil || got.BillingName == nil || *got.BillingName != name || *got.BillingTaxID != taxID {
		t.Fatalf("order = %+v, err = %v", got, err)
	}
	other := "00000000-0000-0000-0000-000000000002"
	if _, err := service.Update(ctx, order.ID, other, models.OrderChanges{BillingName: &name}); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("another user: error = %v", err)
	}
	if err := service.Cancel(ctx, order.ID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Update(ctx, order.ID, userID, models.OrderChanges{BillingName: &name}); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("cancelled order: error = %v", err)
	}
}

// flaky fails a number of times before it works, like a database during a failover.
type flaky struct {
	Service
	failures int
}

func (f *flaky) ConfirmPaid(context.Context, string, string) error {
	if f.failures > 0 {
		f.failures--
		return errors.New("database is failing over")
	}
	return nil
}

func TestFailedMessagesAreRetried(t *testing.T) {
	saved := retryDelays
	retryDelays = []time.Duration{time.Millisecond, time.Millisecond}
	defer func() { retryDelays = saved }()

	delivery := amqp.Delivery{Body: payment(t, message1, paymentSucceeded, message2)}
	if err := handleWithRetries(context.Background(), &flaky{failures: 2}, delivery); err != nil {
		t.Fatalf("error = %v, want it to work on the third attempt", err)
	}
	if err := handleWithRetries(context.Background(), &flaky{failures: 3}, delivery); err == nil {
		t.Fatal("expected an error when every attempt fails")
	}
}

func TestCancelExpiredOrderConflicts(t *testing.T) {
	service, _ := newService(t)
	order := createOrder(t, service, time.Now().Add(-time.Hour))
	if _, err := service.ExpireOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := service.Cancel(context.Background(), order.ID, userID); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("cancel = %v, want %v", err, models.ErrConflict)
	}
}

func TestFailedPublishKeepsTheEvent(t *testing.T) {
	service, _ := newService(t)
	createOrder(t, service, time.Now())

	broken := errors.New("broker is down")
	_, err := service.PublishPending(context.Background(), 10, func(context.Context, models.Event) error { return broken })
	if !errors.Is(err, broken) {
		t.Fatalf("error = %v, want %v", err, broken)
	}
	wantTypes(t, drain(t, service), models.EventOrderCreated)
}

func TestSeatsAreReleasedOnce(t *testing.T) {
	events := &fakeEvents{}
	service, _ := newServiceWith(t, events)
	ctx := context.Background()
	releaseAll := func(want ...string) {
		t.Helper()
		events.released = nil
		if _, err := service.ReleaseOnce(ctx); err != nil {
			t.Fatal(err)
		}
		if len(events.released) != len(want) || (len(want) == 1 && events.released[0] != want[0]) {
			t.Fatalf("released = %v, want %v", events.released, want)
		}
	}

	confirmed := createOrder(t, service, time.Now())
	if err := service.ConfirmPaid(ctx, message1, confirmed.ID); err != nil {
		t.Fatal(err)
	}
	releaseAll() // a paid order keeps its seats

	if err := service.Cancel(ctx, confirmed.ID, userID); err != nil {
		t.Fatal(err)
	}
	releaseAll(confirmed.ID)
	releaseAll()

	declined := createOrder(t, service, time.Now())
	if err := service.CancelUnpaid(ctx, message2, declined.ID); err != nil {
		t.Fatal(err)
	}
	releaseAll(declined.ID)

	expired := createOrder(t, service, time.Now().Add(-time.Hour))
	if n, err := service.ExpireOnce(ctx); err != nil || n != 1 {
		t.Fatalf("ExpireOnce = (%d, %v), want (1, nil)", n, err)
	}
	// Events is down: the release waits in the database
	events.err = errors.New("events is down")
	if _, err := service.ReleaseOnce(ctx); err == nil {
		t.Fatal("ReleaseOnce returned no error while Events is down")
	}
	events.err = nil
	releaseAll(expired.ID)
}

func TestPlannedReleaseAndSavedOrder(t *testing.T) {
	_, pool := newService(t)
	model := models.NewOrderModel(pool)
	ctx := correlation.With(context.Background(), "corr-1")
	released := 0
	count := func(context.Context, string) error { released++; return nil }
	order := &models.Order{ID: message1, UserID: userID, EventID: message2, Status: models.OrderPending, ExpiresAt: time.Now()}

	// The seats were already given back, so the late order is refused
	if err := model.PlanRelease(ctx, order.ID, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := model.ReleaseSeats(ctx, 10, count); err != nil || released != 1 {
		t.Fatalf("released = %d, err = %v", released, err)
	}
	if _, err := model.Create(ctx, order); err == nil {
		t.Fatal("Create saved an order without seats")
	}

	// A saved order never loses its seats, even if the caller thinks saving failed
	if err := model.PlanRelease(ctx, order.ID, time.Minute); err != nil {
		t.Fatal(err)
	}
	if _, err := model.Create(ctx, order); err != nil {
		t.Fatal(err)
	}
	if err := model.PlanRelease(ctx, order.ID, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := model.ReleaseSeats(ctx, 10, count); err != nil || released != 1 {
		t.Fatalf("released = %d, err = %v", released, err)
	}
}

func TestInvalidMessagesAreRejected(t *testing.T) {
	for name, body := range map[string]string{
		"not json":     `{nope`,
		"bad order id": `{"id":"` + message1 + `","type":"payment.succeeded","data":{"orderId":"x"}}`,
		"other type":   `{"id":"` + message1 + `","type":"tickets.issued","data":{"orderId":"` + message2 + `"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			if err := handleMessage(context.Background(), nil, []byte(body)); !errors.Is(err, errInvalidMessage) {
				t.Fatalf("error = %v, want %v", err, errInvalidMessage)
			}
		})
	}
}

func TestRunWithRabbitMQ(t *testing.T) {
	brokerURL := os.Getenv("RABBITMQ_URL")
	if brokerURL == "" {
		t.Skip("RABBITMQ_URL is not set")
	}
	service, _ := newService(t)

	conn, err := amqp.Dial(brokerURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	channel, err := conn.Channel()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := consume(channel); err != nil { // declares the topology
		t.Fatal(err)
	}
	if err := channel.Close(); err != nil { // and leaves the deliveries to Run
		t.Fatal(err)
	}
	if channel, err = conn.Channel(); err != nil {
		t.Fatal(err)
	}
	if _, err := channel.QueuePurge(DeadLetterQueue, false); err != nil {
		t.Fatal(err)
	}
	probe, err := channel.QueueDeclare("", false, true, true, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := channel.QueueBind(probe.Name, "order.*", Exchange, false, nil); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); Run(ctx, brokerURL, service) }()
	defer func() { cancel(); <-done }()

	next := func(queue string) amqp.Delivery {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
			if delivery, ok, err := channel.Get(queue, true); err != nil {
				t.Fatal(err)
			} else if ok {
				return delivery
			}
		}
		t.Fatalf("no message in %q", queue)
		return amqp.Delivery{}
	}
	send := func(key string, body []byte) {
		t.Helper()
		if err := channel.PublishWithContext(ctx, Exchange, key, false, false, amqp.Publishing{Body: body}); err != nil {
			t.Fatal(err)
		}
	}

	order := createOrder(t, service, time.Now())
	if got := next(probe.Name).RoutingKey; got != models.EventOrderCreated {
		t.Fatalf("first event = %s", got)
	}
	send(paymentSucceeded, payment(t, message1, paymentSucceeded, order.ID))
	if got := next(probe.Name).RoutingKey; got != models.EventOrderConfirmed {
		t.Fatalf("second event = %s", got)
	}
	wantStatus(t, service, order.ID, models.OrderConfirmed)

	send(paymentSucceeded, []byte("{nope"))
	if got := string(next(DeadLetterQueue).Body); got != "{nope" {
		t.Fatalf("dead letter = %q", got)
	}
}
