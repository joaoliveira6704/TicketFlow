package messaging

// Consumer subscribes to order.confirmed on the ticketflow.events topic
// exchange and issues the tickets for the order.
//
// Rules (see .agents/events.md):
//   - idempotent: dedupe by the envelope id using processed_messages;
//   - ack only after the tickets are saved;
//   - on error nack and let RabbitMQ route the message to <queue>.dlq;
//   - forward correlationId into logs and any message published as a result.
type Consumer struct {
	URL string
}

func NewConsumer(url string) *Consumer {
	return &Consumer{URL: url}
}
