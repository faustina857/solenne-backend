const Joi = require('joi');
const { objectId } = require('../../middleware/validate');
const { paginationKeys } = require('../../utils/pagination');
const {
  ORDER_STATUS,
  PAYMENT_STATUS,
  ADMIN_STATUS_FROM,
  CANCELLATION_DECISION,
} = require('../../constants');

const NOTE_MAX_LENGTH = 300;
const note = Joi.string().trim().max(NOTE_MAX_LENGTH);

// ISO 8601 timestamps. `to` can't be before `from` (checked only when `from` is sent).
const rangeKeys = {
  from: Joi.date().iso(),
  to: Joi.date().iso().when('from', { is: Joi.exist(), then: Joi.date().min(Joi.ref('from')) }),
};

const dashboardQuery = Joi.object({ ...rangeKeys });

const ordersQuery = Joi.object({
  ...paginationKeys,
  ...rangeKeys,
  status: Joi.string().valid(...Object.values(ORDER_STATUS)),
  paymentStatus: Joi.string().valid(...Object.values(PAYMENT_STATUS)),
  // The exact order number. Uppercased because order numbers are uppercase.
  q: Joi.string().trim().uppercase().max(40).empty(''),
});

const customersQuery = Joi.object({
  ...paginationKeys,
  q: Joi.string().trim().max(100).empty(''),
});

// Only the targets in ADMIN_STATUS_FROM are allowed (shipped, delivered, cancelled).
const statusBody = Joi.object({
  status: Joi.string()
    .valid(...Object.keys(ADMIN_STATUS_FROM))
    .required(),
  note,
});

const cancellationBody = Joi.object({
  decision: Joi.string()
    .valid(...Object.values(CANCELLATION_DECISION))
    .required(),
  note,
});

const idParams = Joi.object({ id: objectId().required() });

module.exports = {
  dashboardQuery,
  ordersQuery,
  customersQuery,
  statusBody,
  cancellationBody,
  idParams,
};