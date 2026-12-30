import mongoose from 'mongoose';

const DUPLICATE_KEY = 11000;

export const PAYMENT_STATUSES = Object.freeze(['succeeded', 'failed', 'refunded']);

const refundSchema = new mongoose.Schema(
  {
    refundedAt: { type: Date, required: true },
    reason: { type: String },
    providerResponse: { type: mongoose.Schema.Types.Mixed },
  },
  { _id: false },
);

// Events waiting to be published. They are saved in the same write as the payment,
// so a crash or a broker outage never loses a payment.* event (transactional outbox).
const outboxSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    type: { type: String, required: true },
    occurredAt: { type: Date, required: true },
    correlationId: { type: String },
    data: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { _id: false },
);

const paymentSchema = new mongoose.Schema(
  {
    orderId: { type: String, required: true },
    userId: { type: String, required: true },
    // Money in cents, same as Orders. Never a float.
    amount: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'amount must be an integer (cents)' },
    },
    currency: { type: String, default: 'EUR', uppercase: true, minlength: 3, maxlength: 3 },
    status: { type: String, enum: PAYMENT_STATUSES, required: true },
    description: { type: String, maxlength: 200 },
    cardLast4: { type: String, match: /^\d{4}$/ },
    // Full simulated provider response, stored as received (flexible shape: the reason for MongoDB here)
    providerResponse: { type: mongoose.Schema.Types.Mixed },
    refund: { type: refundSchema, default: undefined },
    outbox: { type: [outboxSchema], default: [] },
  },
  {
    collection: 'payments',
    timestamps: true, // createdAt, updatedAt
    toJSON: {
      versionKey: false,
      transform: (_doc, ret) => {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.outbox; // internal
        return ret;
      },
    },
  },
);

// "My payments", newest first
paymentSchema.index({ userId: 1, createdAt: -1 });
// At most one successful (or later refunded) payment per order: the database stops double charges,
// even with several replicas handling the same order at once.
paymentSchema.index(
  { orderId: 1 },
  {
    name: 'one_paid_payment_per_order',
    unique: true,
    partialFilterExpression: { status: { $in: ['succeeded', 'refunded'] } },
  },
);
// Lets the relay find unpublished events without scanning every payment
paymentSchema.index({ 'outbox.id': 1 }, { name: 'event_id', sparse: true });
paymentSchema.index({ 'outbox.occurredAt': 1 }, { name: 'pending_events', sparse: true });

const Payment = mongoose.models.Payment ?? mongoose.model('Payment', paymentSchema);

// Data access only. Returns plain objects so Mongoose never leaks into the services layer.
const toPlain = (doc) => (doc ? doc.toJSON() : null);

export async function findById(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  return toPlain(await Payment.findById(id));
}

export async function findByUserId(userId) {
  const docs = await Payment.find({ userId }).sort({ createdAt: -1 });
  return docs.map(toPlain);
}

/** True when this order already has a payment that succeeded (even if refunded later). */
export async function hasPaidPayment(orderId) {
  return Boolean(await Payment.exists({ orderId, status: { $in: ['succeeded', 'refunded'] } }));
}

/**
 * Inserts a payment.
 * @returns {Promise<object|null>} null when the order already has a paid payment
 */
export async function create(data) {
  try {
    return toPlain(await Payment.create(data));
  } catch (err) {
    if (err.code === DUPLICATE_KEY) return null;
    throw err;
  }
}

/**
 * Marks the paid payment of an order as refunded. Atomic, so it happens only once.
 * @returns {Promise<object|null>} null when there is nothing to refund
 */
export async function refundByOrderId(orderId, refund) {
  return toPlain(await Payment.findOneAndUpdate(
    { orderId, status: 'succeeded' },
    { $set: { status: 'refunded', refund } },
    { returnDocument: 'after' },
  ));
}

export async function updateDescription(id, description) {
  return toPlain(await Payment.findByIdAndUpdate(id, { $set: { description } }, { returnDocument: 'after' }));
}

/**
 * Deletes a failed payment, unless its payment.failed event is still waiting to be published.
 * @returns {Promise<boolean>} true if it was deleted
 */
export async function removeFailed(id) {
  const { deletedCount } = await Payment.deleteOne({ _id: id, status: 'failed', outbox: { $size: 0 } });
  return deletedCount > 0;
}

/** Events saved before `before` that were not published yet, oldest first. */
export async function findPendingEvents(before, limit = 100) {
  const docs = await Payment.find({ 'outbox.occurredAt': { $lt: before } })
    .sort({ 'outbox.occurredAt': 1 })
    .limit(limit)
    .lean();
  return docs.flatMap((doc) => doc.outbox);
}

export async function removeEvent(eventId) {
  await Payment.updateOne({ 'outbox.id': eventId }, { $pull: { outbox: { id: eventId } } });
}

export async function deleteAll() {
  await Payment.deleteMany({});
}

/** Creates the indexes. Must finish before taking payments: one of them stops double charges. */
export async function ensureIndexes() {
  await Payment.createIndexes();
}
