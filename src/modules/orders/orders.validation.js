const Joi = require('joi');
const { objectId } = require('../../middleware/validate');
const { paginationKeys } = require('../../utils/pagination');

const REASON_MIN_LENGTH = 5;
const REASON_MAX_LENGTH = 300;

// expectedTotal is only compared with the server's own total. It is never used as a price.
const createOrderBody = Joi.object({
  addressId: objectId().required(),
  expectedTotal: Joi.number().integer().min(1),
});

const summaryQuery = Joi.object({ addressId: objectId().required() });
const listOrdersQuery = Joi.object({ ...paginationKeys });
const orderParams = Joi.object({ id: objectId().required() });
const cancellationRequestBody = Joi.object({
  reason: Joi.string().trim().min(REASON_MIN_LENGTH).max(REASON_MAX_LENGTH).required(),
});

module.exports = {
  createOrderBody,
  summaryQuery,
  listOrdersQuery,
  orderParams,
  cancellationRequestBody,
};