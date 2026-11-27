const Joi = require('joi');

const REFERENCE_MAX_LENGTH = 100;

// Joi checks this is a plain string, so it can never be an object like { $ne: '' }.
const verifyBody = Joi.object({
  reference: Joi.string().trim().max(REFERENCE_MAX_LENGTH).required(),
});

module.exports = { verifyBody };