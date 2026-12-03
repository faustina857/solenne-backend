const crypto = require('node:crypto');
const mongoose = require('mongoose');
const cron = require('node-cron');
const Order = require('./order.model');
const Product = require('../products/product.model');
const AppError = require('../../utils/appError');
const env = require('../../config/env');
const logger = require('../../config/logger');
const { ERRORS, MESSAGES } = require('../../utils/messages');
const { initializeTransaction } = require('../../utils/paystack');
const { getSkip } = require('../../utils/pagination');
const { getCart } = require('../cart/cart.service');
const { getAddress } = require('../users/users.service');
const { getDeliveryFee } = require('../delivery/delivery.service');
const {
  ORDER_STATUS,
  PAYMENT_STATUS,
  CANCELLATION_STATUS,
  CURRENCY,
  SYSTEM_ACTOR,
  MS_PER_SECOND,
  DUPLICATE_KEY_ERROR_CODE,
} = require('../../constants');

// Only this file uses these, so they live here.
const ORDER_EXPIRY_MS = 30 * 60 * MS_PER_SECOND;
const EXPIRY_JOB_SCHEDULE = '*/15 * * * *'; // every 15 minutes
const EXPIRY_BATCH_SIZE = 50;
const MAX_ORDER_NUMBER_ATTEMPTS = 3;
// No 0/O/1/I: easier to read out over the phone.
const ORDER_NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ORDER_NUMBER_SUFFIX_LENGTH = 5;
const REFERENCE_SUFFIX_BYTES = 4;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
const PAYMENT_CALLBACK_PATH = '/payment/verify';
const PUBLIC_ORDER_FIELDS =
  'orderNumber items shippingAddress subtotal deliveryFee total currency paymentStatus orderStatus statusHistory cancellationRequest expiresAt createdAt';
// An order nobody has paid for yet.
const UNPAID = Object.freeze({
  orderStatus: ORDER_STATUS.PENDING_PAYMENT,
  paymentStatus: PAYMENT_STATUS.PENDING,
});

// ---------- Small shared helpers ----------

// Runs `work(session)` as one all-or-nothing database transaction. withTransaction retries
// on temporary conflicts, and if `work` throws, everything done inside is rolled back.
// Every database call inside `work` must receive the `session`.
const inTransaction = async (work) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
};

const historyEntry = (status, note, by) => ({ status, at: new Date(), note, by });

const isDuplicateOn = (error, field) =>
  error.code === DUPLICATE_KEY_ERROR_CODE && Boolean(error.keyPattern?.[field]);

// The only order shape the API returns (no payment internals, no idempotency key).
const toPublicOrder = (order) => ({
  _id: order._id,
  orderNumber: order.orderNumber,
  items: order.items.map(({ product, ...item }) => ({ productId: product, ...item })),
  shippingAddress: order.shippingAddress,
  subtotal: order.subtotal,
  deliveryFee: order.deliveryFee,
  total: order.total,
  currency: order.currency,
  paymentStatus: order.paymentStatus,
  orderStatus: order.orderStatus,
  statusMessage: MESSAGES.ORDER_STATUS_LINE[order.orderStatus],
  statusHistory: order.statusHistory.map(({ status, at, note }) => ({ status, at, note })),
  cancellationRequest: order.cancellationRequest?.status
    ? {
        status: order.cancellationRequest.status,
        reason: order.cancellationRequest.reason,
        requestedAt: order.cancellationRequest.requestedAt,
      }
    : null,
  expiresAt: order.expiresAt,
  createdAt: order.createdAt,
});

// ---------- Stock ----------

// Takes the stock for every item in ONE bulk write. Each update only matches if that
// variant still has enough stock, so two buyers can't both get the last item.
// Returns true only if EVERY item was reserved. On false the caller must throw, so the
// surrounding transaction undoes the items that did match.
const reserveStock = async (items, session) => {
  const operations = items.map(({ product, sku, quantity }) => ({
    updateOne: {
      filter: {
        _id: product,
        isActive: true,
        variants: { $elemMatch: { sku, stock: { $gte: quantity } } },
      },
      // `$` means "the array element the filter matched": the variant with this sku.
      update: { $inc: { 'variants.$.stock': -quantity } },
    },
  }));
  const { matchedCount } = await Product.bulkWrite(operations, { session });
  return matchedCount === operations.length;
};

const restoreStock = (items, session) =>
  Product.bulkWrite(
    items.map(({ product, sku, quantity }) => ({
      updateOne: {
        filter: { _id: product, 'variants.sku': sku },
        update: { $inc: { 'variants.$.stock': quantity } },
      },
    })),
    { session },
  );

// "Popular" sorting uses soldCount. Called when an order becomes paid.
const recordSales = (items, session) =>
  Product.bulkWrite(
    items.map(({ product, quantity }) => ({
      updateOne: { filter: { _id: product }, update: { $inc: { soldCount: quantity } } },
    })),
    { session },
  );

// ---------- Cancelling (shared by the customer, the expiry job and failed payment starts) ----------

// Cancels the order that matches `filter` and puts its stock back, in one transaction.
// The filter decides which orders may be cancelled, so only one caller can win:
// the stock is restored exactly once. Returns the cancelled order, or null if none matched.
// `extraSet` adds fields to the same atomic update (the admin uses it to set needsRefund).
const cancelOrder = (filter, { note, by, extraSet }) =>
  inTransaction(async (session) => {
    const order = await Order.findOneAndUpdate(
      filter,
      {
        $set: { orderStatus: ORDER_STATUS.CANCELLED, ...extraSet },
        $push: { statusHistory: historyEntry(ORDER_STATUS.CANCELLED, note, by) },
      },
      { new: true, session },
    ).lean();
    if (order) await restoreStock(order.items, session);
    return order;
  });

// ---------- Checkout ----------

// Everything about the order is rebuilt from live data here: cart lines (status, price)
// and the delivery fee from the zone. Nothing comes from the client.
const loadCheckout = async (userId, addressId) => {
  const [address, cart] = await Promise.all([getAddress(userId, addressId), getCart(userId)]);
  if (cart.items.length === 0) throw AppError.fromCode(ERRORS.CART_EMPTY);
  const deliveryFee = await getDeliveryFee(address);
  return {
    address,
    items: cart.items,
    issues: cart.issues,
    subtotal: cart.subtotal,
    deliveryFee,
    total: cart.subtotal + deliveryFee,
  };
};

const getCheckoutSummary = async (userId, addressId) => {
  const { items, subtotal, deliveryFee, total, issues } = await loadCheckout(userId, addressId);
  return { items, subtotal, deliveryFee, total, issues };
};

const assertReady = ({ issues, total }, expectedTotal) => {
  if (issues.length > 0) {
    throw AppError.fromCode(ERRORS.CART_HAS_ISSUES, undefined, { items: issues });
  }
  if (expectedTotal !== undefined && expectedTotal !== total) {
    throw AppError.fromCode(ERRORS.PRICE_CHANGED, MESSAGES.TOTAL_CHANGED(expectedTotal, total));
  }
};

const assertValidIdempotencyKey = (key) => {
  if (key !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw AppError.fromCode(ERRORS.BAD_REQUEST);
  }
};

const generateOrderNumber = () => {
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const suffix = Array.from(
    { length: ORDER_NUMBER_SUFFIX_LENGTH },
    () => ORDER_NUMBER_ALPHABET[crypto.randomInt(ORDER_NUMBER_ALPHABET.length)],
  ).join('');
  return `ORD-${date}-${suffix}`;
};

const buildReference = (orderNumber) =>
  `${orderNumber}-${crypto.randomBytes(REFERENCE_SUFFIX_BYTES).toString('hex')}`;

const toShippingAddress = ({ fullName, phone, street, landmark, city, state }) => ({
  fullName,
  phone,
  street,
  landmark,
  city,
  state,
});

const buildOrderDocument = (userId, checkout, idempotencyKey) => ({
  user: userId,
  items: checkout.items.map((line) => ({
    product: line.productId,
    sku: line.sku,
    name: line.name,
    image: line.image,
    size: line.size,
    color: line.color,
    unitPrice: line.unitPrice,
    quantity: line.quantity,
    lineTotal: line.lineTotal,
  })),
  shippingAddress: toShippingAddress(checkout.address),
  subtotal: checkout.subtotal,
  deliveryFee: checkout.deliveryFee,
  total: checkout.total,
  currency: CURRENCY,
  paymentStatus: PAYMENT_STATUS.PENDING,
  orderStatus: ORDER_STATUS.PENDING_PAYMENT,
  statusHistory: [
    historyEntry(ORDER_STATUS.PENDING_PAYMENT, MESSAGES.ORDER_PLACED, userId.toString()),
  ],
  expiresAt: new Date(Date.now() + ORDER_EXPIRY_MS),
  ...(idempotencyKey && { idempotencyKey }),
});

// The cart showed enough stock, but the real guard is the reservation. If it fails, the
// shopper gets the up-to-date list of problems. The read is outside the transaction on
// purpose: it shows the real, committed stock.
const stockChangedError = async (userId) => {
  const { issues } = await getCart(userId);
  return AppError.fromCode(ERRORS.CART_HAS_ISSUES, undefined, { items: issues });
};

// Reserve the stock and create the order in ONE transaction: either both happen or neither.
// Paystack is never called in here (a slow network call would keep the transaction open).
// A duplicate order number (very rare) simply gets a new number.
const insertOrder = async (userId, checkout, idempotencyKey) => {
  const document = buildOrderDocument(userId, checkout, idempotencyKey);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await inTransaction(async (session) => {
        if (!(await reserveStock(document.items, session))) throw await stockChangedError(userId);
        const [order] = await Order.create([{ ...document, orderNumber: generateOrderNumber() }], {
          session,
        });
        return order.toObject();
      });
    } catch (error) {
      // Sequential on purpose: each attempt only makes sense if the one before it failed.
      if (!isDuplicateOn(error, 'orderNumber') || attempt === MAX_ORDER_NUMBER_ATTEMPTS) throw error;
    }
  }
};

// ---------- Starting a payment (first time and "try again") ----------

// Gives the order a NEW reference and keeps the old one in previousReferences, so a late
// payment on an old reference can still be found. The filter checks the reference we read
// is still the current one, so two parallel "try again" requests can't lose a reference.
const assignReference = async (order) => {
  const previous = order.payment?.reference;
  const reference = buildReference(order.orderNumber);
  const { matchedCount } = await Order.updateOne(
    {
      _id: order._id,
      ...UNPAID,
      'payment.reference': previous ?? { $exists: false },
    },
    {
      $set: { 'payment.reference': reference },
      ...(previous && { $push: { 'payment.previousReferences': previous } }),
    },
  );
  if (matchedCount === 0) throw AppError.fromCode(ERRORS.ORDER_NOT_PAYABLE);
  return reference;
};

const startPayment = async (order, email) => {
  // The reference is saved BEFORE Paystack is called, so a payment can always be traced.
  const reference = await assignReference(order);
  let authorizationUrl;
  try {
    authorizationUrl = await initializeTransaction({
      email,
      amount: Math.round(order.total),
      reference,
      callbackUrl: `${env.frontendUrl}${PAYMENT_CALLBACK_PATH}`,
    });
  } catch (error) {
    logger.error({ err: error, orderId: order._id }, 'Paystack could not start the payment');
    throw AppError.fromCode(ERRORS.PAYMENT_INIT_FAILED);
  }
  await Order.updateOne({ _id: order._id }, { $set: { 'payment.authorizationUrl': authorizationUrl } });
  return { orderId: order._id, orderNumber: order.orderNumber, authorizationUrl };
};

// A repeated Idempotency-Key gets the original answer instead of a second order.
const toCheckoutResult = (order) => {
  const isOpen = order.orderStatus === ORDER_STATUS.PENDING_PAYMENT;
  if (!isOpen || !order.payment?.authorizationUrl) {
    throw AppError.fromCode(ERRORS.CONFLICT, MESSAGES.CHECKOUT_USED);
  }
  return {
    orderId: order._id,
    orderNumber: order.orderNumber,
    authorizationUrl: order.payment.authorizationUrl,
  };
};

const findByIdempotencyKey = (userId, key) =>
  Order.findOne({ user: userId, idempotencyKey: key })
    .select('orderNumber orderStatus payment.authorizationUrl')
    .lean();

const createOrder = async (user, { addressId, expectedTotal }, idempotencyKey) => {
  if (!user.emailVerified) throw AppError.fromCode(ERRORS.EMAIL_NOT_VERIFIED);
  assertValidIdempotencyKey(idempotencyKey);

  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(user._id, idempotencyKey);
    if (existing) return toCheckoutResult(existing);
  }

  const checkout = await loadCheckout(user._id, addressId);
  assertReady(checkout, expectedTotal);

  let order;
  try {
    order = await insertOrder(user._id, checkout, idempotencyKey);
  } catch (error) {
    // Two parallel requests with the same key: the unique index let only one through.
    if (!isDuplicateOn(error, 'idempotencyKey')) throw error;
    return toCheckoutResult(await findByIdempotencyKey(user._id, idempotencyKey));
  }

  try {
    return await startPayment(order, user.email);
  } catch (error) {
    // Clean up: nobody can pay for this order, so give the stock back.
    await cancelOrder(
      { _id: order._id, ...UNPAID },
      { note: MESSAGES.PAYMENT_START_FAILED_NOTE, by: SYSTEM_ACTOR },
    );
    throw error;
  }
};

// ---------- Reading and cancelling own orders ----------

const findOwnOrder = async (userId, id) => {
  const order = await Order.findOne({ _id: id, user: userId }).select(PUBLIC_ORDER_FIELDS).lean();
  if (!order) throw AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
  return order;
};

const getOrder = async (userId, id) => toPublicOrder(await findOwnOrder(userId, id));

const listOrders = async (userId, { page, limit }) => {
  const filter = { user: userId };
  const [orders, total] = await Promise.all([
    Order.find(filter)
      .select(PUBLIC_ORDER_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip(getSkip({ page, limit }))
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  return { orders: orders.map(toPublicOrder), total };
};

// Customers can cancel only an UNPAID order. The filter does the ownership and status
// check in the same step as the change, so a payment arriving at the same moment can't slip by.
const cancelOwnOrder = async (userId, id) => {
  const cancelled = await cancelOrder(
    { _id: id, user: userId, ...UNPAID },
    { note: MESSAGES.ORDER_CANCELLED_BY_CUSTOMER, by: userId.toString() },
  );
  if (cancelled) return toPublicOrder(cancelled);
  // Nothing matched: either it isn't theirs (404) or its status says why.
  const current = await findOwnOrder(userId, id);
  throw AppError.fromCode(
    ERRORS.ORDER_NOT_CANCELLABLE,
    MESSAGES.ORDER_CANCEL_BLOCKED[current.orderStatus],
  );
};

// A paid order is not cancelled by the customer. They send a request with a reason and an
// admin decides (the admin side is built in step 8). One request per order.
const requestCancellation = async (userId, id, { reason }) => {
  const order = await Order.findOneAndUpdate(
    {
      _id: id,
      user: userId,
      orderStatus: ORDER_STATUS.PROCESSING,
      'cancellationRequest.status': { $exists: false },
    },
    {
      $set: {
        cancellationRequest: {
          status: CANCELLATION_STATUS.PENDING,
          reason,
          requestedAt: new Date(),
        },
      },
    },
    { new: true },
  )
    .select(PUBLIC_ORDER_FIELDS)
    .lean();
  if (order) return toPublicOrder(order);

  const current = await findOwnOrder(userId, id);
  if (current.cancellationRequest?.status) {
    throw AppError.fromCode(ERRORS.CANCELLATION_ALREADY_REQUESTED);
  }
  throw AppError.fromCode(
    ERRORS.ORDER_NOT_CANCELLABLE,
    MESSAGES.ORDER_CANCEL_BLOCKED[current.orderStatus],
  );
};

// ---------- Trying payment again ----------

const assertPayable = ({ orderStatus, paymentStatus, expiresAt }) => {
  if (paymentStatus === PAYMENT_STATUS.PAID) {
    throw AppError.fromCode(ERRORS.ORDER_NOT_PAYABLE, MESSAGES.ORDER_ALREADY_PAID);
  }
  if (orderStatus !== ORDER_STATUS.PENDING_PAYMENT) throw AppError.fromCode(ERRORS.ORDER_NOT_PAYABLE);
  // The expiry job runs every 15 minutes, so an order can be past its time but not cancelled yet.
  if (expiresAt <= new Date()) {
    throw AppError.fromCode(ERRORS.ORDER_NOT_PAYABLE, MESSAGES.ORDER_EXPIRED);
  }
};

const retryPayment = async (user, id) => {
  const order = await Order.findOne({ _id: id, user: user._id })
    .select('orderNumber total orderStatus paymentStatus expiresAt payment.reference')
    .lean();
  if (!order) throw AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
  assertPayable(order);
  const { authorizationUrl } = await startPayment(order, user.email);
  return { authorizationUrl };
};

// ---------- Expiry job ----------

// Safe to run on several servers at once: each cancel is conditional, so an order is
// cancelled and its stock restored only once.
const expireUnpaidOrders = async () => {
  const now = new Date();
  const expired = await Order.find({ ...UNPAID, expiresAt: { $lte: now } })
    .select('_id')
    .limit(EXPIRY_BATCH_SIZE)
    .lean();
  const results = await Promise.all(
    expired.map(({ _id }) =>
      cancelOrder({ _id, ...UNPAID }, { note: MESSAGES.ORDER_EXPIRED, by: SYSTEM_ACTOR }),
    ),
  );
  const cancelledCount = results.filter(Boolean).length;
  if (cancelledCount > 0) logger.info({ cancelledCount }, 'Expired unpaid orders cancelled');
};

// Returns a function that stops the schedule and waits for a run that is already in
// progress, so shutdown never closes the database under a running cancel.
const startExpiryJob = () => {
  let currentRun = Promise.resolve();
  // Never let a failed run become an unhandled rejection (that would stop the server).
  const run = () => {
    currentRun = expireUnpaidOrders().catch((error) =>
      logger.error({ err: error }, 'Order expiry job failed'),
    );
    return currentRun;
  };
  // Once at start, because a free host may have been asleep past some expiry times.
  run();
  const task = cron.schedule(EXPIRY_JOB_SCHEDULE, run);
  return async () => {
    task.stop();
    await currentRun;
  };
};

module.exports = {
  getCheckoutSummary,
  createOrder,
  listOrders,
  getOrder,
  cancelOwnOrder,
  requestCancellation,
  retryPayment,
  startExpiryJob,
  // Used by the payments and admin service:
  inTransaction,
  cancelOrder,
  reserveStock,
  recordSales,
  historyEntry,
  toPublicOrder,
};