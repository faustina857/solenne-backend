const crypto = require('node:crypto');
const env = require('../config/env');
const { CURRENCY } = require('../constants');

const PAYSTACK_BASE_URL = 'https://api.paystack.co';
const REQUEST_TIMEOUT_MS = 10000;
const SIGNATURE_ALGORITHM = 'sha512';

// One place that adds the secret key, the timeout and the error handling.
// Paystack answers { status: true|false, message, data }. We return `data` or throw.
const request = async (path, options = {}) => {
  const response = await fetch(`${PAYSTACK_BASE_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${env.paystack.secretKey}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.status) {
    throw new Error(`Paystack ${response.status}: ${body.message ?? 'no details'}`);
  }
  return body.data;
};

// amount is in kobo, which is what Paystack expects. Returns the page the customer pays on.
const initializeTransaction = async ({ email, amount, reference, callbackUrl }) => {
  const data = await request('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email,
      amount,
      reference,
      currency: CURRENCY,
      callback_url: callbackUrl,
    }),
  });
  return data.authorization_url;
};

// Asks Paystack directly what happened to a payment. We trust this, not the browser.
const verifyTransaction = (reference) =>
  request(`/transaction/verify/${encodeURIComponent(reference)}`);

// Paystack sends an HMAC-SHA512 of the raw body (keyed with our secret key) in the
// x-paystack-signature header. We compute the same value and compare.
const isValidSignature = (rawBody, signature) => {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string') return false;
  const expected = crypto
    .createHmac(SIGNATURE_ALGORITHM, env.paystack.secretKey)
    .update(rawBody)
    .digest('hex');
  const received = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  // timingSafeEqual compares in constant time, so response time can't leak how many
  // characters were right. It throws on different lengths, so that case is rejected first.
  return received.length === wanted.length && crypto.timingSafeEqual(received, wanted);
};

module.exports = { initializeTransaction, verifyTransaction, isValidSignature };