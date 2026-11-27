const express = require('express');
const { authenticate } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const controller = require('./orders.controller');
const {
  createOrderBody,
  summaryQuery,
  listOrdersQuery,
  orderParams,
  cancellationRequestBody,
} = require('./orders.validation');

const router = express.Router();

router.use(authenticate);

// /summary must be registered before /:id, otherwise "summary" would be read as an id.
router.get('/summary', validate({ query: summaryQuery }), controller.getSummary);
router.post('/', validate({ body: createOrderBody }), controller.createOrder);
router.get('/', validate({ query: listOrdersQuery }), controller.listOrders);
router.get('/:id', validate({ params: orderParams }), controller.getOrder);
router.post(
    '/:id/cancel', 
    validate({ params: orderParams }), 
    controller.cancelOrder
);
router.post(
  '/:id/cancellation-request',
  validate({ params: orderParams, body: cancellationRequestBody }),
  controller.requestCancellation,
);
router.post(
    '/:id/retry-payment', 
    validate({ params: orderParams }), 
    controller.retryPayment
);

module.exports = router;