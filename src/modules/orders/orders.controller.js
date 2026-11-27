const ordersService = require('./orders.service');
const { sendSuccess, sendCreated, sendList } = require('../../utils/sendResponse');
const { EMPTY } = require('../../utils/messages');

const IDEMPOTENCY_HEADER = 'Idempotency-Key';

const getSummary = async (req, res) =>
  sendSuccess(
    res,
    await ordersService.getCheckoutSummary(req.user._id, req.valid.query.addressId),
  );

const createOrder = async (req, res) =>
  sendCreated(
    res,
    await ordersService.createOrder(
        req.user, 
        req.valid.body, 
        req.get(IDEMPOTENCY_HEADER)
    ),
  );

const listOrders = async (req, res) => {
  const { page, limit } = req.valid.query;
  const { orders, total } = await ordersService.listOrders(req.user._id, req.valid.query);
  sendList(res, orders, { page, limit, total, emptyMessage: EMPTY.ORDERS });
};

const getOrder = async (req, res) =>
  sendSuccess(res, await ordersService.getOrder(req.user._id, req.valid.params.id));

const cancelOrder = async (req, res) =>
  sendSuccess(
    res, await ordersService.cancelOwnOrder(
        req.user._id, 
        req.valid.params.id
    )
);

const requestCancellation = async (req, res) =>
  sendSuccess(
    res,
    await ordersService.requestCancellation(
        req.user._id, 
        req.valid.params.id, 
        req.valid.body
    ),
  );

const retryPayment = async (req, res) =>
  sendSuccess(res, await ordersService.retryPayment(req.user, req.valid.params.id));

module.exports = {
  getSummary,
  createOrder,
  listOrders,
  getOrder,
  cancelOrder,
  requestCancellation,
  retryPayment,
};