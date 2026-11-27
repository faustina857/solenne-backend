const mongoose = require('mongoose');
const { ORDER_STATUS,PAYMENT_STATUS,CANCELLATION_STATUS,CURRENCY} = require('../../constants');

const { Schema } = mongoose;

// The service already guarantees whole numbers; the model checks again as a second guard.
const wholeNumber = (min) => ({
  type: Number,
  required: true,
  min,
  validate: { 
    validator: Number.isInteger, 
    message: 'Must be a whole number.' 
  },
});

// A snapshot of what was bought, so the order never depends on live product data.
const itemSchema = new Schema(
  {
    product: { 
        type: Schema.Types.ObjectId, 
        ref: 'Product', 
        required: true 
    },
    sku: { type: String, required: true },
    name: { type: String, required: true },
    image: { type: String, default: null },
    size: { type: String, required: true },
    color: { type: String, required: true },
    unitPrice: wholeNumber(0),
    quantity: wholeNumber(1),
    lineTotal: wholeNumber(0),
  },
  { _id: false },
);

const statusHistorySchema = new Schema(
  {
    status: { 
        type: String, 
        enum: Object.values(ORDER_STATUS), 
        required: true 
    },
    at: { type: Date, required: true },
    note: String,
    // A user id, or 'system'. Never returned to customers.
    by: String,
  },
  { _id: false },
);

// A payment that arrived for an order that was already paid (for example the customer paid
// on an old reference and again on a new one). Kept so the extra money can be refunded.
const duplicatePaymentSchema = new Schema(
  { reference: String, amount: Number, at: Date },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderNumber: { 
        type: String, 
        required: true, 
        unique: true 
    },
    user: { 
        type: Schema.Types.ObjectId, 
        ref: 'User', 
        required: true 
    },
    items: { 
        type: [itemSchema], 
        required: true 
    },
    shippingAddress: {
      fullName: { type: String, required: true },
      phone: { type: String, required: true },
      street: { type: String, required: true },
      landmark: String,
      city: { type: String, required: true },
      state: { type: String, required: true },
      country: { type: String, default: 'Nigeria' },
    },
    subtotal: wholeNumber(0),
    deliveryFee: wholeNumber(0),
    total: wholeNumber(1),
    currency: { type: String, default: CURRENCY },
    paymentStatus: {
      type: String,
      enum: Object.values(PAYMENT_STATUS),
      default: PAYMENT_STATUS.PENDING,
    },
    orderStatus: {
      type: String,
      enum: Object.values(ORDER_STATUS),
      default: ORDER_STATUS.PENDING_PAYMENT,
    },
    statusHistory: [statusHistorySchema],
    payment: {
      // The current reference. A new one is made on every "try again"; old ones are kept.
      reference: { 
        type: String, 
        index: { 
            unique: true, 
            sparse: true 
        } 
      },
      previousReferences: { 
        type: [String], 
        index: true 
      },
      // The reference that actually paid. Never overwritten once set.
      paidReference: String,
      authorizationUrl: String,
      gateway: { type: String, default: 'paystack' },
      transactionId: String,
      paidAt: Date,
      duplicateReferences: [duplicatePaymentSchema],
    },
    expiresAt: { type: Date, required: true },
    needsRefund: { type: Boolean, default: false },
    idempotencyKey: String,
    // One request per order. Absent until the customer sends one.
    cancellationRequest: {
      status: { type: String, enum: Object.values(CANCELLATION_STATUS) },
      reason: String,
      requestedAt: Date,
      reviewedAt: Date,
      reviewedBy: String,
      adminNote: String,
    },
  },
  { timestamps: true },
);

orderSchema.index({ user: 1, createdAt: -1 });
// The expiry job looks for unpaid orders past their expiry time.
orderSchema.index({ orderStatus: 1, expiresAt: 1 });
// The same key can't create two orders for one user. Orders without a key are left out of
// the index (partial index), otherwise every order without a key would collide.
orderSchema.index(
  { user: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

module.exports = mongoose.model('Order', orderSchema);