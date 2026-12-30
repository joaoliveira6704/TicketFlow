package messaging

// Integration tests against PostgreSQL and RabbitMQ. They run when DATABASE_URL
// (and RABBITMQ_URL, for the broker test) is set, as in CI, in their own schema.

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	amqp "github.com/rabbitmq/amqp091-go"

	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/config"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/models"
	"github.com/joaoliveira6704/TicketFlow/services/tickets/internal/services"
)

const (
	schema = "tickets_messaging_test"
	userID = "00000000-0000-0000-0000-000000000001"
)

func newService(t *testing.T) (*services.TicketService, *pgxpool.Pool) {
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
	return services.NewTicketService(models.NewTicketModel(pool)), pool
}

// drain publishes everything in the outbox to a slice.
func drain(t *testing.T, service *services.TicketService) []models.Event {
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

const (
	message1 = "10000000-0000-4000-8000-000000000001"
	message2 = "10000000-0000-4000-8000-000000000002"
	orderID  = "0a000000-0000-4000-8000-0000000000aa"
)

func confirmed(messageID string) []byte {
	return []byte(`{"id":"` + messageID + `","type":"order.confirmed","correlationId":"corr-1","data":{
		"orderId":"` + orderID + `","userId":"` + userID + `","eventId":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
		"items":[{"ticketTypeId":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","quantity":2},
		         {"ticketTypeId":"dddddddd-dddd-dddd-dddd-dddddddddddd","quantity":1}]}}`)
}

func cancelled(messageID string) []byte {
	return []byte(`{"id":"` + messageID + `","type":"order.cancelled","data":{"orderId":"` + orderID + `"}}`)
}

func handle(t *testing.T, service *services.TicketService, body []byte) {
	t.Helper()
	if err := handleMessage(context.Background(), service, body); err != nil {
		t.Fatal(err)
	}
}

// wantStatuses checks how many tickets of the user have each status.
func wantStatuses(t *testing.T, service *services.TicketService, want map[models.TicketStatus]int) []models.Ticket {
	t.Helper()
	tickets, err := service.ListByUser(context.Background(), userID)
	if err != nil {
		t.Fatal(err)
	}
	got := map[models.TicketStatus]int{}
	for _, ticket := range tickets {
		got[ticket.Status]++
	}
	if !maps.Equal(got, want) {
		t.Fatalf("tickets = %v, want %v", got, want)
	}
	return tickets
}

func TestConfirmedOrderIssuesTicketsOnce(t *testing.T) {
	service, _ := newService(t)
	handle(t, service, confirmed(message1))
	handle(t, service, confirmed(message1)) // redelivery

	tickets := wantStatuses(t, service, map[models.TicketStatus]int{models.TicketValid: 3})

	events := drain(t, service)
	if len(events) != 1 || events[0].Type != models.EventTicketsIssued || events[0].CorrelationID != "corr-1" {
		t.Fatalf("events = %+v, want one tickets.issued", events)
	}
	var data struct {
		OrderID string
		UserID  string
		Tickets []struct{ Code string }
	}
	if err := json.Unmarshal(events[0].Data, &data); err != nil {
		t.Fatal(err)
	}
	codes := map[string]bool{}
	for _, ticket := range data.Tickets {
		codes[ticket.Code] = true
	}
	if data.OrderID != orderID || data.UserID != userID || len(codes) != 3 {
		t.Fatalf("tickets.issued data = %s", events[0].Data)
	}
	for _, ticket := range tickets {
		if !codes[ticket.Code] {
			t.Fatalf("ticket %s is not in the event", ticket.Code)
		}
	}
}

func TestCancelledOrderCancelsOnlyValidTickets(t *testing.T) {
	service, _ := newService(t)
	handle(t, service, confirmed(message1))
	tickets := wantStatuses(t, service, map[models.TicketStatus]int{models.TicketValid: 3})
	if _, err := service.Validate(context.Background(), tickets[0].Code); err != nil {
		t.Fatal(err)
	}

	handle(t, service, cancelled(message2))

	wantStatuses(t, service, map[models.TicketStatus]int{models.TicketUsed: 1, models.TicketCancelled: 2})
	if _, err := service.Validate(context.Background(), tickets[1].Code); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("validate cancelled ticket = %v, want %v", err, models.ErrConflict)
	}
}

func TestHolderAndDelete(t *testing.T) {
	service, _ := newService(t)
	ctx := context.Background()
	handle(t, service, confirmed(message1))
	code := wantStatuses(t, service, map[models.TicketStatus]int{models.TicketValid: 3})[0].Code
	other := "00000000-0000-0000-0000-000000000002"

	ticket, err := service.SetHolder(ctx, code, userID, "Ana Silva")
	if err != nil || ticket.HolderName == nil || *ticket.HolderName != "Ana Silva" {
		t.Fatalf("ticket = %+v, err = %v", ticket, err)
	}
	if _, err := service.SetHolder(ctx, code, other, "Thief"); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("another user renames: %v", err)
	}
	if err := service.Delete(ctx, code, userID); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("delete valid ticket: %v", err)
	}
	if _, err := service.Validate(ctx, code); err != nil {
		t.Fatal(err)
	}
	if _, err := service.SetHolder(ctx, code, userID, "Too late"); !errors.Is(err, models.ErrConflict) {
		t.Fatalf("rename used ticket: %v", err)
	}
	if err := service.Delete(ctx, code, other); !errors.Is(err, models.ErrNotFound) {
		t.Fatalf("another user deletes: %v", err)
	}
	if err := service.Delete(ctx, code, userID); err != nil {
		t.Fatal(err)
	}
	wantStatuses(t, service, map[models.TicketStatus]int{models.TicketValid: 2})

	handle(t, service, confirmed(message1)) // a redelivery does not bring it back
	wantStatuses(t, service, map[models.TicketStatus]int{models.TicketValid: 2})
}

func TestCancellationBeforeConfirmationIssuesNothing(t *testing.T) {
	service, _ := newService(t)
	handle(t, service, cancelled(message2))
	handle(t, service, confirmed(message1))

	wantStatuses(t, service, map[models.TicketStatus]int{})
	if events := drain(t, service); len(events) != 0 {
		t.Fatalf("events = %+v, want none", events)
	}
}

func TestConcurrentConfirmAndCancelLeaveNoValidTicket(t *testing.T) {
	service, pool := newService(t)
	for range 20 {
		if _, err := pool.Exec(context.Background(), "TRUNCATE tickets, processed_messages, cancelled_orders, outbox"); err != nil {
			t.Fatal(err)
		}
		var wg sync.WaitGroup
		errs := make([]error, 2)
		for i, body := range [][]byte{confirmed(message1), cancelled(message2)} {
			wg.Add(1)
			go func() { defer wg.Done(); errs[i] = handleMessage(context.Background(), service, body) }()
		}
		wg.Wait()
		if err := errors.Join(errs...); err != nil {
			t.Fatal(err)
		}
		tickets, err := service.ListByUser(context.Background(), userID)
		if err != nil {
			t.Fatal(err)
		}
		for _, ticket := range tickets {
			if ticket.Status != models.TicketCancelled {
				t.Fatalf("ticket is %s after the order was cancelled", ticket.Status)
			}
		}
	}
}

func TestInvalidMessagesAreRejected(t *testing.T) {
	for name, body := range map[string]string{
		"not json":     `{nope`,
		"bad order id": `{"id":"` + message1 + `","type":"order.cancelled","data":{"orderId":"x"}}`,
		"no items":     `{"id":"` + message1 + `","type":"order.confirmed","data":{"orderId":"` + orderID + `","userId":"` + userID + `","eventId":"` + orderID + `"}}`,
		"bad quantity": strings.Replace(string(confirmed(message1)), `"quantity":2`, `"quantity":0`, 1),
		"other type":   `{"id":"` + message1 + `","type":"payment.failed","data":{"orderId":"` + orderID + `"}}`,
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
	if err := channel.QueueBind(probe.Name, "tickets.*", Exchange, false, nil); err != nil {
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

	send(orderConfirmed, confirmed(message1))
	if got := next(probe.Name).RoutingKey; got != models.EventTicketsIssued {
		t.Fatalf("event = %s", got)
	}
	wantStatuses(t, service, map[models.TicketStatus]int{models.TicketValid: 3})

	send(orderConfirmed, []byte("{nope"))
	if got := string(next(DeadLetterQueue).Body); got != "{nope" {
		t.Fatalf("dead letter = %q", got)
	}
}
