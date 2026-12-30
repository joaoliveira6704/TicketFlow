import mongoose from 'mongoose';

// Orders that were cancelled. Kept because order.cancelled can arrive while the
// payment for the same order is still being processed.
const cancelledOrderSchema = new mongoose.Schema(
  { _id: String, cancelledAt: { type: Date, required: true } },
  { collection: 'cancelled_orders', versionKey: false },
);

const CancelledOrder = mongoose.models.CancelledOrder ?? mongoose.model('CancelledOrder', cancelledOrderSchema);

/** Idempotent: the same order can be recorded more than once. */
export async function record(orderId) {
  await CancelledOrder.updateOne(
    { _id: orderId },
    { $setOnInsert: { cancelledAt: new Date() } },
    { upsert: true },
  );
}

export async function exists(orderId) {
  return Boolean(await CancelledOrder.exists({ _id: orderId }));
}

export async function deleteAll() {
  await CancelledOrder.deleteMany({});
}
