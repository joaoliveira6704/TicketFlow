package messaging

// Publisher publishes ticket domain events to the ticketflow.events topic
// exchange using the shared envelope defined in .agents/events.md.
type Publisher struct {
	URL string
}

func NewPublisher(url string) *Publisher {
	return &Publisher{URL: url}
}
