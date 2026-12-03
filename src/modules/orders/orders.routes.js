const express = require('express');
const { authenticate } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { createRateLimiter } = require('../../middleware/rateLimit');
const controller = require('./orders.controller');
const {
  createOrderBody,
  summaryQuery,
  listOrdersQuery,
  orderParams,
  cancellationRequestBody,
} = require('./orders.validation');

// Every order holds stock for 30 minutes, so creating orders is limited per customer.
const CREATE_ORDER_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, limit: 10 });

const router = express.Router();

router.use(authenticate);

// authenticate has already run, so req.user exists and the limit counts per customer, not per IP.
const createOrderLimiter = createRateLimiter({
  ...CREATE_ORDER_RATE_LIMIT,
  keyGenerator: (req) => req.user._id.toString(),
});

// /summary must be registered before /:id, otherwise "summary" would be read as an id.
router.get('/summary', validate({ query: summaryQuery }), controller.getSummary);
router.post('/', createOrderLimiter, validate({ body: createOrderBody }), controller.createOrder);
router.get('/', validate({ query: listOrdersQuery }), controller.listOrders);
router.get('/:id', validate({ params: orderParams }), controller.getOrder);
router.post('/:id/cancel', validate({ params: orderParams }), controller.cancelOrder);
router.post(
  '/:id/cancellation-request',
  validate({ params: orderParams, body: cancellationRequestBody }),
  controller.requestCancellation,
);
router.post('/:id/retry-payment', validate({ params: orderParams }), controller.retryPayment);

module.exports = router;