const Order = require('../orders/order.model');
const Product = require('../products/product.model');
const User = require('../users/user.model');
const AppError = require('../../utils/appError');
const { ERRORS, MESSAGES } = require('../../utils/messages');
const { getSkip } = require('../../utils/pagination');
const { cancelOrder, historyEntry, toPublicOrder } = require('../orders/orders.service');
const {
  ORDER_STATUS,
  PAYMENT_STATUS,
  CANCELLATION_STATUS,
  CANCELLATION_DECISION,
  ADMIN_STATUS_FROM,
  LOW_STOCK_THRESHOLD,
  ROLES,
} = require('../../constants');

// Only this file uses these, so they live here.
const RECENT_LIMIT = 20; // rows in each dashboard list, and orders on a customer page
const ORDER_SUMMARY_FIELDS =
  'orderNumber user shippingAddress.fullName total orderStatus paymentStatus needsRefund cancellationRequest createdAt';
const CUSTOMER_FIELDS = 'name email phone emailVerified isActive createdAt';

// ---------- Shared helpers ----------

// { from, to } -> a Mongo date condition on `field`. Empty when neither is sent.
// Built only from validated dates, never from raw query values.
const dateRange = (field, from, to) =>
  from || to ? { [field]: { ...(from && { $gte: from }), ...(to && { $lte: to }) } } : {};

const adminActor = (admin) => admin._id.toString();

// The full order for admins: the customer shape plus who ordered, refund and payment details,
// who changed each status (`by`), and the whole cancellation request (with the admin's note).
const toAdminOrder = (order) => {
  const { paidReference, transactionId, paidAt, duplicateReferences = [] } = order.payment ?? {};
  return {
    ...toPublicOrder(order),
    userId: order.user,
    needsRefund: order.needsRefund,
    payment: { paidReference, transactionId, paidAt, duplicateReferences },
    statusHistory: order.statusHistory,
    cancellationRequest: order.cancellationRequest?.status ? order.cancellationRequest : null,
  };
};

const findOrderSummaries = (filter, sort, limit) =>
  Order.find(filter).select(ORDER_SUMMARY_FIELDS).sort(sort).limit(limit).lean();

// ---------- Dashboard ----------

const countOrdersByStatus = async () => {
  const rows = await Order.aggregate([{ $group: { _id: '$orderStatus', count: { $sum: 1 } } }]);
  // Start every status at 0, so the frontend always gets all five keys.
  const counts = Object.fromEntries(Object.values(ORDER_STATUS).map((status) => [status, 0]));
  rows.forEach(({ _id, count }) => {
    counts[_id] = count;
  });
  return counts;
};

// Revenue = paid orders that are still real sales (a cancelled order waiting for a refund isn't).
// The date range is the day the payment was confirmed.
const sumRevenue = async (from, to) => {
  const [row] = await Order.aggregate([
    {
      $match: {
        paymentStatus: PAYMENT_STATUS.PAID,
        orderStatus: { $ne: ORDER_STATUS.CANCELLED },
        ...dateRange('payment.paidAt', from, to),
      },
    },
    { $group: { _id: null, total: { $sum: '$total' }, orderCount: { $sum: 1 } } },
  ]);
  return { total: row?.total ?? 0, orderCount: row?.orderCount ?? 0 };
};

// One row per variant (size and color), not per product, so the admin knows what to restock.
// $unwind turns a product with 3 variants into 3 rows so each can be matched on its own stock.
const findVariantsByStock = (stockCondition) =>
  Product.aggregate([
    { $match: { isActive: true } },
    { $unwind: '$variants' },
    { $match: { 'variants.stock': stockCondition } },
    { $sort: { 'variants.stock': 1, _id: 1, 'variants.sku': 1 } },
    { $limit: RECENT_LIMIT },
    {
      $project: {
        _id: 0,
        productId: '$_id',
        name: 1,
        sku: '$variants.sku',
        size: '$variants.size',
        color: '$variants.color',
        stock: '$variants.stock',
      },
    },
  ]);

const getDashboard = async ({ from, to }) => {
  const [
    ordersByStatus,
    revenue,
    latestOrders,
    lowStock,
    outOfStock,
    needsRefund,
    pendingCancellations,
  ] = await Promise.all([
    countOrdersByStatus(),
    sumRevenue(from, to),
    findOrderSummaries({}, { createdAt: -1, _id: -1 }, RECENT_LIMIT),
    findVariantsByStock({ $gt: 0, $lte: LOW_STOCK_THRESHOLD }),
    findVariantsByStock(0),
    findOrderSummaries({ needsRefund: true }, { createdAt: -1, _id: -1 }, RECENT_LIMIT),
    // Oldest request first: the one that has waited longest.
    findOrderSummaries(
      {
        orderStatus: ORDER_STATUS.PROCESSING,
        'cancellationRequest.status': CANCELLATION_STATUS.PENDING,
      },
      { 'cancellationRequest.requestedAt': 1, _id: 1 },
      RECENT_LIMIT,
    ),
  ]);
  return {
    ordersByStatus,
    revenue,
    latestOrders,
    lowStock,
    outOfStock,
    needsRefund,
    pendingCancellations,
  };
};

// ---------- Orders ----------

const buildOrderFilter = ({ status, paymentStatus, q, from, to }) => ({
  ...(status && { orderStatus: status }),
  ...(paymentStatus && { paymentStatus }),
  // Exact order number: indexed lookup, and no regular expression is built from user input.
  ...(q && { orderNumber: q }),
  ...dateRange('createdAt', from, to),
});

const listOrders = async (query) => {
  const { page, limit } = query;
  const filter = buildOrderFilter(query);
  const [orders, total] = await Promise.all([
    Order.find(filter)
      .select(ORDER_SUMMARY_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip(getSkip({ page, limit }))
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  return { orders, total };
};

const getOrder = async (id) => {
  const order = await Order.findById(id).lean();
  if (!order) throw AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
  return toAdminOrder(order);
};

// shipped and delivered: change the status and add a history line in one conditional update.
const moveOrder = (filter, status, { note, by }) =>
  Order.findOneAndUpdate(
    filter,
    {
      $set: { orderStatus: status },
      $push: { statusHistory: historyEntry(status, note, by) },
    },
    { new: true },
  ).lean();

// Runs only after a conditional update matched nothing: works out WHY, for a clear message.
const explainFailedMove = async (id, target) => {
  const order = await Order.findById(id).select('orderStatus cancellationRequest.status').lean();
  if (!order) return AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
  if (order.cancellationRequest?.status === CANCELLATION_STATUS.PENDING) {
    return AppError.fromCode(ERRORS.CANCELLATION_PENDING);
  }
  return AppError.fromCode(
    ERRORS.ORDER_STATUS_INVALID,
    MESSAGES.STATUS_CHANGE_INVALID(order.orderStatus, target),
  );
};

// processing -> shipped -> delivered, or processing -> cancelled.
// The filter holds the rules (right current status, no pending request), so a double click or
// two admins at once can't apply the change twice. Cancelling restores the stock and flags
// the order for a refund, the same as approving a customer's request.
const updateOrderStatus = async (admin, id, { status, note }) => {
  const by = adminActor(admin);
  const filter = {
    _id: id,
    orderStatus: ADMIN_STATUS_FROM[status],
    'cancellationRequest.status': { $ne: CANCELLATION_STATUS.PENDING },
  };
  const historyNote = note ?? MESSAGES.ORDER_STATUS_LINE[status];
  const order =
    status === ORDER_STATUS.CANCELLED
      ? await cancelOrder(filter, { note: historyNote, by, extraSet: { needsRefund: true } })
      : await moveOrder(filter, status, { note: historyNote, by });
  if (!order) throw await explainFailedMove(id, status);
  return toAdminOrder(order);
};

const rejectCancellation = (filter, review, by) =>
  Order.findOneAndUpdate(
    filter,
    {
      $set: { ...review, 'cancellationRequest.status': CANCELLATION_STATUS.REJECTED },
      $push: {
        statusHistory: historyEntry(
          ORDER_STATUS.PROCESSING,
          MESSAGES.CANCELLATION_REJECTED,
          by,
        ),
      },
    },
    { new: true },
  ).lean();

// Approve: cancel, restore stock, flag for refund (one transaction, through cancelOrder).
// Reject: the order carries on. Both only work while the request is still pending.
// `note` is the admin's private note, kept on the request and never shown to the customer.
const decideCancellation = async (admin, id, { decision, note }) => {
  const by = adminActor(admin);
  const filter = {
    _id: id,
    orderStatus: ORDER_STATUS.PROCESSING,
    'cancellationRequest.status': CANCELLATION_STATUS.PENDING,
  };
  const review = {
    'cancellationRequest.reviewedAt': new Date(),
    'cancellationRequest.reviewedBy': by,
    ...(note && { 'cancellationRequest.adminNote': note }),
  };
  const order =
    decision === CANCELLATION_DECISION.APPROVE
      ? await cancelOrder(filter, {
          note: MESSAGES.CANCELLATION_APPROVED,
          by,
          extraSet: {
            ...review,
            'cancellationRequest.status': CANCELLATION_STATUS.APPROVED,
            needsRefund: true,
          },
        })
      : await rejectCancellation(filter, review, by);

  if (order) return toAdminOrder(order);
  const exists = await Order.exists({ _id: id });
  throw exists
    ? AppError.fromCode(ERRORS.ORDER_STATUS_INVALID, MESSAGES.NO_PENDING_CANCELLATION)
    : AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
};

// Called after the admin has refunded the money in the Paystack dashboard.
// It always clears the "needs refund" flag. It sets paymentStatus to refunded ONLY when the
// order is cancelled: for a double payment on an active order the order itself stays paid,
// because only the extra payment was refunded.
const markRefunded = async (admin, id) => {
  const order = await Order.findById(id).select('orderStatus needsRefund').lean();
  if (!order) throw AppError.fromCode(ERRORS.ORDER_NOT_FOUND);
  if (!order.needsRefund) throw AppError.fromCode(ERRORS.REFUND_NOT_NEEDED);

  const isCancelled = order.orderStatus === ORDER_STATUS.CANCELLED;
  // The filter repeats what we just read, so if the order changed in between, nothing is written.
  const updated = await Order.findOneAndUpdate(
    { _id: id, needsRefund: true, orderStatus: order.orderStatus },
    {
      $set: {
        needsRefund: false,
        ...(isCancelled && { paymentStatus: PAYMENT_STATUS.REFUNDED }),
      },
      $push: {
        statusHistory: historyEntry(order.orderStatus, MESSAGES.REFUND_RECORDED, adminActor(admin)),
      },
    },
    { new: true },
  ).lean();
  if (!updated) throw AppError.fromCode(ERRORS.ORDER_STATUS_INVALID, MESSAGES.ORDER_CHANGED);
  return toAdminOrder(updated);
};

// ---------- Customers ----------

// An email (anything with @) is matched exactly. Anything else is a whole-word name search
// through the text index. No regular expression is ever built from what the admin types.
const buildCustomerFilter = (q) => {
  const filter = { role: ROLES.CUSTOMER };
  if (!q) return filter;
  return q.includes('@') ? { ...filter, email: q.toLowerCase() } : { ...filter, $text: { $search: q } };
};

const listCustomers = async ({ page, limit, q }) => {
  const filter = buildCustomerFilter(q);
  const [customers, total] = await Promise.all([
    User.find(filter)
      .select(CUSTOMER_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip(getSkip({ page, limit }))
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);
  return { customers, total };
};

const getCustomer = async (id) => {
  const [customer, orders, orderCount] = await Promise.all([
    User.findOne({ _id: id, role: ROLES.CUSTOMER }).select(CUSTOMER_FIELDS).lean(),
    findOrderSummaries({ user: id }, { createdAt: -1, _id: -1 }, RECENT_LIMIT),
    Order.countDocuments({ user: id }),
  ]);
  if (!customer) throw AppError.fromCode(ERRORS.USER_NOT_FOUND);
  return { customer, orders, orderCount };
};

module.exports = {
  getDashboard,
  listOrders,
  getOrder,
  updateOrderStatus,
  decideCancellation,
  markRefunded,
  listCustomers,
  getCustomer,
};