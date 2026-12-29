// "Sends" a notification. Email is simulated: the message is written to the log,
// which is enough for the demo. A real provider would be called from here.
export const CHANNEL = 'email';

/**
 * @param {object} notification the stored notification
 * @param {import('pino').Logger} log
 * @returns {Date} when it was sent
 */
export function deliver(notification, log) {
  log.info({
    notificationId: notification.id,
    userId: notification.userId,
    channel: notification.channel,
    subject: notification.subject,
  }, 'email sent (simulated)');
  return new Date();
}
