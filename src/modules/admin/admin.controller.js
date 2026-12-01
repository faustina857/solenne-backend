const adminService = require('./admin.service');
const { sendSuccess, sendList } = require('../../utils/sendResponse');
const { EMPTY } = require('../../utils/messages');

const getDashboard = async (req, res) => {
  const dashboard = await adminService.getDashboard(req.valid.query);
  const isWellStocked = dashboard.lowStock.length === 0 && dashboard.outOfStock.length === 0;
  sendSuccess(res, dashboard, isWellStocked ? { message: EMPTY.ADMIN_LOW_STOCK } : {});
};

const listOrders = async (req, res) => {
  const { page, limit } = req.valid.query;
  const { orders, total } = await adminService.listOrders(req.valid.query);
  sendList(res, orders, { page, limit, total, emptyMessage: EMPTY.ADMIN_ORDERS });
};

const getOrder = async (req, res) =>
  sendSuccess(res, await adminService.getOrder(req.valid.params.id));

const updateStatus = async (req, res) =>
  sendSuccess(
    res,
    await adminService.updateOrderStatus(req.user, req.valid.params.id, req.valid.body),
  );

const decideCancellation = async (req, res) =>
  sendSuccess(
    res,
    await adminService.decideCancellation(req.user, req.valid.params.id, req.valid.body),
  );

const markRefunded = async (req, res) =>
  sendSuccess(res, await adminService.markRefunded(req.user, req.valid.params.id));

const listCustomers = async (req, res) => {
  const { page, limit } = req.valid.query;
  const { customers, total } = await adminService.listCustomers(req.valid.query);
  sendList(res, customers, { page, limit, total, emptyMessage: EMPTY.ADMIN_CUSTOMERS });
};

const getCustomer = async (req, res) =>
  sendSuccess(res, await adminService.getCustomer(req.valid.params.id));

module.exports = {
  getDashboard,
  listOrders,
  getOrder,
  updateStatus,
  decideCancellation,
  markRefunded,
  listCustomers,
  getCustomer,
};