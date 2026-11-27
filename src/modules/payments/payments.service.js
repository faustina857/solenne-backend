const Order = require('../orders/order.model');
const AppError = require('../../utils/appError');
const logger = require('../../config/logger');
const { ERRORS, MESSAGES } = require('../../utils/messages');
const { isValidSignature, verifyTransaction } = require('../../utils/paystack');
const {
  inTransaction,
  reserveStock,
  recordSales,
  historyEntry,
  toPublicOrder,
} = require('../orders/orders.service');
const { removePurchasedItems } = require('../cart/cart.service');
const { findAuthUser } = require('../users/users.service');
const { sendOrderConfirmationEmail } = require('../../utils/mailer');
const { ORDER_STATUS, PAYMENT_STATUS, CURRENCY, SYSTEM_ACTOR } = require('../../constants');

const PAYSTACK_SUCCESS = 'success';
const PAYSTACK_SUCCESS_EVENT = 'charge.success';

// Thrown inside a transaction when a late payment can't get its stock back. Throwing makes
// the transaction roll back, so stock taken for the items that DID match is given back too.
class StockUnavailableError extends Error {}

// A payment can come back on the current reference or on any earlier one.
// `userId` limits the search to that user's orders (used by the verify endpoint).
const findOrderByReference = (reference, userId) =>
  Order.findOne({
    ...(userId && { user: userId }),
    $or: [{ 'payment.reference': reference }, { 'payment.previousReferences': reference }],
  }).lean();

const paidFields = (transaction) => ({
  paymentStatus: PAYMENT_STATUS.PAID,
  'payment.paidReference': transaction.reference,
  'payment.transactionId': String(transaction.id),
  'payment.paidAt': new Date(),
});

// Paystack says what was charged. It must be exactly what we asked for.
const assertPaymentMatchesOrder = (order, transaction) => {
  if (transaction.amount !== order.total || transaction.currency !== CURRENCY) {
    logger.error(
      { orderId: order._id, expected: order.total, received: transaction.amount },
      'Payment does not match the order',
    );
    throw AppError.fromCode(ERRORS.PAYMENT_MISMATCH);
  }
};

// The order was already paid by the time this payment was processed. If it is a DIFFERENT
// reference, the customer paid twice: we keep a record and flag the order for a refund.
// The filter makes it safe to run any number of times (the same reference is recorded once).
const recordRepeatPayment = async (orderId, transaction) => {
  await Order.updateOne(
    {
      _id: orderId,
      paymentStatus: PAYMENT_STATUS.PAID,
      'payment.paidReference': { $ne: transaction.reference },
      'payment.duplicateReferences.reference': { $ne: transaction.reference },
    },
    {
      $push: {
        'payment.duplicateReferences': {
          reference: transaction.reference,
          amount: transaction.amount,
          at: new Date(),
        },
      },
      $set: { needsRefund: true },
    },
  );
  return Order.findById(orderId).lean();
};

// Late payment, and the items are gone: keep the money on record, keep the order cancelled,
// and flag it for a manual refund. Conditional, so only one caller can do it.
const settleWithoutStock = (orderId, transaction) => {
  logger.warn({ orderId }, 'Late payment arrived but the stock is gone: refund needed');
  return Order.findOneAndUpdate(
    { _id: orderId, paymentStatus: PAYMENT_STATUS.PENDING },
    {
      $set: { ...paidFields(transaction), needsRefund: true },
      $push: {
        statusHistory: historyEntry(
          ORDER_STATUS.CANCELLED,
          MESSAGES.PAYMENT_LATE_NO_STOCK,
          SYSTEM_ACTOR,
        ),
      },
    },
    { new: true },
  ).lean();
};

// The one place an order becomes paid. Returns the updated order, or null if the order was
// not waiting for payment any more (someone else already settled it).
// Everything runs in one transaction: it reads the order fresh, takes stock back if the order
// had expired, flips it to paid ONLY IF paymentStatus is still pending, and raises soldCount.
const applyPayment = async (orderId, transaction) => {
  try {
    return await inTransaction(async (session) => {
      const current = await Order.findById(orderId).session(session).lean();
      if (current.paymentStatus !== PAYMENT_STATUS.PENDING) return null;

      // Not pending_payment means it expired or was cancelled while the customer paid.
      const isLate = current.orderStatus !== ORDER_STATUS.PENDING_PAYMENT;
      if (isLate && !(await reserveStock(current.items, session))) {
        throw new StockUnavailableError();
      }

      const note = isLate ? MESSAGES.PAYMENT_LATE_RESTOCKED : MESSAGES.PAYMENT_CONFIRMED;
      const order = await Order.findOneAndUpdate(
        { _id: orderId, paymentStatus: PAYMENT_STATUS.PENDING },
        {
          $set: { ...paidFields(transaction), orderStatus: ORDER_STATUS.PROCESSING },
          $push: { statusHistory: historyEntry(ORDER_STATUS.PROCESSING, note, SYSTEM_ACTOR) },
        },
        { new: true, session },
      ).lean();
      await recordSales(order.items, session);
      return order;
    });
  } catch (error) {
    if (!(error instanceof StockUnavailableError)) throw error;
    return settleWithoutStock(orderId, transaction);
  }
};

// The payment is already saved. These steps must not undo it, so a failure is only logged.
const notifyPaid = async (order) => {
  try {
    const skus = order.items.map(({ sku }) => sku);
    const [user] = await Promise.all([
      findAuthUser(order.user),
      removePurchasedItems(order.user, skus),
    ]);
    // Not awaited: the mailer never rejects, and an email must never fail the request.
    sendOrderConfirmationEmail({ to: user.email, name: user.name, order });
  } catch (error) {
    logger.error({ err: error, orderId: order._id }, 'Payment saved, but follow-up steps failed');
  }
};

// Shared by the webhook and the verify endpoint, and safe to run any number of times.
// `transaction` is Paystack's record of the payment ({ id, reference, amount, currency, ... }).
const settlePayment = async (order, transaction) => {
  assertPaymentMatchesOrder(order, transaction);
  const settled =
    order.paymentStatus === PAYMENT_STATUS.PENDING
      ? await applyPayment(order._id, transaction)
      : null;
  if (!settled) return recordRepeatPayment(order._id, transaction);
  if (settled.orderStatus === ORDER_STATUS.PROCESSING) await notifyPaid(settled);
  return settled;
};

// The frontend calls this after Paystack redirects back. We ask Paystack directly.
const verifyPayment = async (userId, { reference }) => {
  const order = await findOrderByReference(reference, userId);
  if (!order) throw AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
  // Already paid on this very reference: nothing to ask Paystack.
  if (order.payment.paidReference === reference) return toPublicOrder(order);

  const transaction = await verifyTransaction(reference);
  if (transaction.status !== PAYSTACK_SUCCESS) throw AppError.fromCode(ERRORS.PAYMENT_FAILED);
  return toPublicOrder(await settlePayment(order, transaction));
};

// Paystack calls this itself. Bad signature = 401. Anything we understand but can't act on
// (unknown reference, amount mismatch) is logged and answered with 200, so Paystack does not
// keep retrying. A real server failure throws, so Paystack DOES retry.
const handleWebhook = async (rawBody, signature) => {
  if (!isValidSignature(rawBody, signature)) throw AppError.fromCode(ERRORS.UNAUTHENTICATED);

  const { event, data = {} } = JSON.parse(rawBody.toString('utf8'));
  if (event !== PAYSTACK_SUCCESS_EVENT || data.status !== PAYSTACK_SUCCESS) return;

  const order = await findOrderByReference(String(data.reference));
  if (!order) {
    logger.warn({ reference: data.reference }, 'Webhook for an unknown payment reference');
    return;
  }
  try {
    await settlePayment(order, data);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    logger.error({ err: error, orderId: order._id }, 'Webhook payment was rejected');
  }
};

module.exports = { verifyPayment, handleWebhook };