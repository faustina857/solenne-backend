const express = require('express');
const controller = require('./admin.controller');
const { adminOnly } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const {
  dashboardQuery,
  ordersQuery,
  customersQuery,
  statusBody,
  cancellationBody,
  idParams,
} = require('./admin.validation');

const router = express.Router();

// Every route here is admin-only, so the guard is applied once to the whole router.
router.use(adminOnly);

router.get('/dashboard', validate({ query: dashboardQuery }), controller.getDashboard);

router.get('/orders', validate({ query: ordersQuery }), controller.listOrders);
router.get('/orders/:id', validate({ params: idParams }), controller.getOrder);
router.patch(
  '/orders/:id/status',
  validate({ params: idParams, body: statusBody }),
  controller.updateStatus,
);
router.patch('/orders/:id/refund', validate({ params: idParams }), controller.markRefunded);
router.patch(
  '/orders/:id/cancellation',
  validate({ params: idParams, body: cancellationBody }),
  controller.decideCancellation,
);

router.get('/customers', validate({ query: customersQuery }), controller.listCustomers);
router.get('/customers/:id', validate({ params: idParams }), controller.getCustomer);

module.exports = router;