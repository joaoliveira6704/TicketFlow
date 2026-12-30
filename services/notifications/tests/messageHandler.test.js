// Unit tests: ack/nack decisions of the RabbitMQ consumer, with a fake channel.
import { jest } from '@jest/globals';
import pino from 'pino';
import { createMessageHandler } from '../src/messaging/rabbitmq.js';
import { InvalidMessageError } from '../src/utils/errors.js';

const logger = pino({ level: 'silent' });

function fakeChannel() {
  return { ack: jest.fn(), nack: jest.fn() };
}

function message(body, { redelivered = false } = {}) {
  const content = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return { content, fields: { routingKey: 'payment.succeeded', redelivered } };
}

const envelope = { id: 'm1', type: 'payment.succeeded', correlationId: 'c1', data: {} };

describe('createMessageHandler', () => {
  test('acks after the message is handled', async () => {
    const channel = fakeChannel();
    const handle = jest.fn().mockResolvedValue([]);
    const msg = message(envelope);

    await createMessageHandler(channel, handle, logger)(msg);

    expect(handle).toHaveBeenCalledWith(envelope, expect.anything());
    expect(channel.ack).toHaveBeenCalledWith(msg);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  test('sends invalid JSON straight to the DLQ', async () => {
    const channel = fakeChannel();
    const handle = jest.fn();
    const msg = message('{not json');

    await createMessageHandler(channel, handle, logger)(msg);

    expect(handle).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(msg, false, false);
  });

  test('sends invalid envelopes straight to the DLQ', async () => {
    const channel = fakeChannel();
    const handle = jest.fn().mockRejectedValue(new InvalidMessageError('missing id'));
    const msg = message(envelope);

    await createMessageHandler(channel, handle, logger)(msg);

    expect(channel.nack).toHaveBeenCalledWith(msg, false, false);
  });

  test('survives a failure that goes away, like a database failover', async () => {
    const channel = fakeChannel();
    const handle = jest.fn().mockRejectedValueOnce(new Error('no primary')).mockResolvedValue([]);
    await createMessageHandler(channel, handle, logger, undefined, [1])(message(envelope));
    expect(handle).toHaveBeenCalledTimes(2);
    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  test('a channel that closed meanwhile does not crash the service', async () => {
    const channel = { ack: jest.fn(() => { throw new Error('Channel closed'); }), nack: jest.fn() };
    await createMessageHandler(channel, jest.fn().mockResolvedValue([]), logger)(message(envelope));
    expect(channel.nack).not.toHaveBeenCalled();
  });

  test('gives up after the retries: back to the queue once, then to the DLQ', async () => {
    const channel = fakeChannel();
    const handle = jest.fn().mockRejectedValue(new Error('database is down'));
    const onMessage = createMessageHandler(channel, handle, logger, undefined, [1, 1]);

    const first = message(envelope);
    await onMessage(first);
    expect(channel.nack).toHaveBeenLastCalledWith(first, false, true);

    const second = message(envelope, { redelivered: true });
    await onMessage(second);
    expect(channel.nack).toHaveBeenLastCalledWith(second, false, false);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  test('reports a null delivery (consumer cancelled by the broker)', async () => {
    const channel = fakeChannel();
    const onCancelled = jest.fn();
    await createMessageHandler(channel, jest.fn(), logger, onCancelled)(null);
    expect(onCancelled).toHaveBeenCalledTimes(1);
    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).not.toHaveBeenCalled();
  });
});
