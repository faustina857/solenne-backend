const { verifyPayment, handleWebhook } = require('./payments.service');
const { sendSuccess } = require('../../utils/sendResponse');

const SIGNATURE_HEADER = 'x-paystack-signature';

// req.body is the raw Buffer here (see app.js), because the signature covers the exact bytes.
const webhook = async (req, res) => {
  await handleWebhook(req.body, req.get(SIGNATURE_HEADER));
  sendSuccess(res, { received: true });
};

const verify = async (req, res) =>
  sendSuccess(res, await verifyPayment(req.user._id, req.valid.body));

module.exports = { webhook, verify };