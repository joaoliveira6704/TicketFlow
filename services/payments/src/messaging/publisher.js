// Publishes domain events to the shared topic exchange (see .agents/events.md).
export const EXCHANGE = 'ticketflow.events';

let channel = null;

/** @param {import('amqplib').ConfirmChannel | null} confirmChannel null when there is no broker */
export function setPublisherChannel(confirmChannel) {
  channel = confirmChannel;
}

export const isPublisherReady = () => channel !== null;

/** Resolves once RabbitMQ confirms it has the message. The routing key is the event type. */
export function publish(event) {
  return new Promise((resolve, reject) => {
    channel.publish(
      EXCHANGE,
      event.type,
      Buffer.from(JSON.stringify(event)),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: event.id,
        correlationId: event.correlationId,
      },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}
