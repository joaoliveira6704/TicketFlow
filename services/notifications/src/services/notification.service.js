// Business rules for notifications. No database calls (models) and no req/res (controllers).
import * as notificationModel from '../models/notification.model.js';
import * as delivery from './delivery.service.js';
import { forbidden, notFound } from '../utils/errors.js';
import { logger } from '../config/logger.js';

const isAdmin = (user) => user.role === 'admin';

/**
 * Stores and sends notifications. Used by the RabbitMQ consumer and by POST.
 * Drafts already sent for the same sourceMessageId and user are skipped,
 * so a redelivered message does not notify twice.
 *
 * @param {Array<{ userId: string, type: string, subject: string, message: string, data?: object }>} drafts
 * @param {{ correlationId?: string, sourceMessageId?: string, log?: import('pino').Logger }} ctx
 * @returns {Promise<object[]>} the notifications sent now
 */
export async function notify(drafts, { correlationId, sourceMessageId, log = logger } = {}) {
  const created = [];
  for (const draft of drafts) {
    let notification = await notificationModel.insert({
      userId: draft.userId,
      type: draft.type,
      channel: delivery.CHANNEL,
      subject: draft.subject,
      message: draft.message,
      data: draft.data ?? {},
      status: 'pending',
      sourceMessageId: sourceMessageId ?? null,
      correlationId: correlationId ?? null,
      createdAt: new Date(),
      sentAt: null,
      readAt: null,
    });

    if (!notification) {
      // Already stored. If it is still pending, we stopped after saving it and
      // before sending it: send it now, otherwise the customer never gets it.
      notification = await notificationModel.findBySourceMessage(sourceMessageId, draft.userId);
      if (notification?.status !== 'pending') {
        log.info({ userId: draft.userId, sourceMessageId }, 'duplicate message, notification already sent');
        continue;
      }
    }

    const sentAt = delivery.deliver(notification, log);
    created.push(await notificationModel.updateById(notification.id, { status: 'sent', sentAt }));
  }
  return created;
}

// ---------- REST ----------

/**
 * History of the caller. Admins may read another user's history with ?userId=.
 * @param {{ id: string, role: string }} user
 */
export async function listNotifications(filters, user) {
  const { userId: requestedUserId, ...rest } = filters;
  let userId = user.id;
  if (requestedUserId && requestedUserId !== user.id) {
    if (!isAdmin(user)) throw forbidden('FORBIDDEN', 'Only admins can read another user\'s notifications');
    userId = requestedUserId;
  }
  return notificationModel.findByUser({ ...rest, userId });
}

/** Owners and admins can see a notification. Others get 404 so its existence isn't leaked. */
export async function getNotification(id, user) {
  const notification = await notificationModel.findById(id);
  if (!notification || (notification.userId !== user.id && !isAdmin(user))) {
    throw notFound('NOTIFICATION_NOT_FOUND', `Notification ${id} not found`);
  }
  return notification;
}

/** Admin sends a manual notification to a user (e.g. a support message). */
export async function createNotification(input, user, ctx) {
  if (!isAdmin(user)) throw forbidden('FORBIDDEN', 'Only admins can send notifications');
  const [notification] = await notify([{ ...input, type: 'manual' }], ctx);
  return notification;
}

/** Only the owner marks a notification as read or unread. */
export async function updateNotification(id, { read }, user) {
  const notification = await notificationModel.findById(id);
  if (!notification || notification.userId !== user.id) {
    throw notFound('NOTIFICATION_NOT_FOUND', `Notification ${id} not found`);
  }
  return notificationModel.updateById(id, { readAt: read ? (notification.readAt ?? new Date()) : null });
}

/** Owners and admins can delete a notification. */
export async function deleteNotification(id, user) {
  await getNotification(id, user);
  await notificationModel.deleteById(id);
}
