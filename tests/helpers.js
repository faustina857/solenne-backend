const crypto = require('node:crypto');
const { beforeAll, beforeEach, afterAll } = require('@jest/globals');
const mongoose = require('mongoose');
const request = require('supertest');
const app = require('../src/app');
const env = require('../src/config/env');
const { connectDb, disconnectDb } = require('../src/config/db');
const User = require('../src/modules/users/user.model');
const Product = require('../src/modules/products/product.model');
const Order = require('../src/modules/orders/order.model');

const API = '/api/solenne/v1';
const PASSWORD = 'Passw0rd!test';
const SKU = 'HOOD-BLK-M';
const PRICE = 1500000; // kobo
const DELIVERY_FEE = 150000; // kobo
const INITIAL_STOCK = 5;
const PAYSTACK_URL = 'https://api.paystack.co';
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const PAYSTACK_TRANSACTION_ID = 123456;
const EMAIL_POLL_MS = 50;
const EMAIL_POLL_TRIES = 20;

// ---------- Fake Paystack and Brevo ----------
// The app calls both with the built-in fetch, so one fake fetch stands in for both.
const sentEmails = [];
const charges = new Map(); // reference -> { amount, status }

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fakeFetch = async (url, options = {}) => {
  if (url === BREVO_URL) {
    sentEmails.push(JSON.parse(options.body));
    return jsonResponse({ messageId: 'test' }, 201);
  }
  if (url.startsWith(PAYSTACK_URL)) {
    const { pathname } = new URL(url);
    if (pathname === '/transaction/initialize') {
      const { reference, amount } = JSON.parse(options.body);
      charges.set(reference, { amount, status: 'abandoned' });
      return jsonResponse({
        status: true,
        message: 'ok',
        data: { authorization_url: `https://paystack.test/pay/${reference}` },
      });
    }
    if (pathname.startsWith('/transaction/verify/')) {
      const reference = decodeURIComponent(pathname.split('/').pop());
      const charge = charges.get(reference);
      if (!charge) return jsonResponse({ status: false, message: 'Transaction not found' }, 404);
      return jsonResponse({
        status: true,
        message: 'ok',
        data: {
          reference,
          status: charge.status,
          amount: charge.amount,
          currency: 'NGN',
          id: PAYSTACK_TRANSACTION_ID,
        },
      });
    }
  }
  // Anything else would be a real network call from a test.
  throw new Error(`Unexpected fetch in tests: ${url}`);
};

jest.spyOn(global, 'fetch').mockImplementation(fakeFetch);

// Pretends the customer paid. Pass an amount to simulate a wrong amount.
const markPaid = (reference, { amount } = {}) => {
  const charge = charges.get(reference);
  charge.status = 'success';
  if (amount !== undefined) charge.amount = amount;
};

// Sends a Paystack-style webhook signed the way Paystack signs it: an HMAC-SHA512 of the
// exact raw body. The body is sent as a string so the bytes match what was signed.
const payViaWebhook = (reference, { signature } = {}) => {
  markPaid(reference);
  const body = JSON.stringify({
    event: 'charge.success',
    data: {
      reference,
      amount: charges.get(reference).amount,
      currency: 'NGN',
      status: 'success',
      id: PAYSTACK_TRANSACTION_ID,
    },
  });
  const validSignature = crypto
    .createHmac('sha512', env.paystack.secretKey)
    .update(body)
    .digest('hex');
  return request(app)
    .post(`${API}/payments/webhook`)
    .set('Content-Type', 'application/json')
    .set('x-paystack-signature', signature ?? validSignature)
    .send(body);
};

// Emails are sent without being awaited, so poll briefly for one.
const waitForEmail = async (subject) => {
  for (let tries = 0; tries < EMAIL_POLL_TRIES; tries += 1) {
    const email = sentEmails.find((item) => item.subject === subject);
    if (email) return email;
    await new Promise((resolve) => {
      setTimeout(resolve, EMAIL_POLL_MS);
    });
  }
  throw new Error(`No email was sent with the subject "${subject}"`);
};

// ---------- Database ----------
const useTestDb = () => {
  beforeAll(async () => {
    await connectDb();
    // init() waits until the indexes exist, because tests rely on unique and partial indexes.
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  });
  beforeEach(async () => {
    // Empty the collections but keep them (and their indexes).
    await Promise.all(
      Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})),
    );
    sentEmails.length = 0;
    charges.clear();
  });
  afterAll(disconnectDb);
};

// ---------- Setup helpers ----------
// Throws a readable error when a setup request fails, so a broken setup isn't mistaken for a failed test.
const ok = (res) => {
  if (res.status >= 400) {
    throw new Error(`Setup request failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res;
};

let userCount = 0;

// Registers through the real endpoint. The agent keeps the login cookie between requests.
const createUser = async ({ role = 'customer', verified = true } = {}) => {
  userCount += 1;
  const email = `user${userCount}@example.com`;
  const agent = request.agent(app);
  ok(await agent.post(`${API}/auth/register`).send({ name: 'Test User', email, password: PASSWORD }));
  // The role is read from the database on every request, so this takes effect immediately.
  await User.updateOne({ email }, { $set: { role, emailVerified: verified } });
  return { agent, email };
};

// One category, one sub-category, one delivery zone and one product with a single variant.
const createCatalog = async (admin, { stock = INITIAL_STOCK } = {}) => {
  const main = ok(await admin.post(`${API}/categories`).send({ name: 'Clothing Collection' }));
  const sub = ok(
    await admin.post(`${API}/categories`).send({ name: 'Shirts', parent: main.body.data.id }),
  );
  const zone = ok(
    await admin
      .post(`${API}/delivery/zones`)
      .send({ state: 'Lagos', city: 'Lekki', fee: DELIVERY_FEE }),
  );
  const product = ok(
    await admin.post(`${API}/products`).send({
      name: 'Black Hoodie',
      description: 'A soft black hoodie.',
      category: main.body.data.id,
      subCategory: sub.body.data.id,
      gender: 'unisex',
      images: [
        {
          url: `https://res.cloudinary.com/${env.cloudinary.cloudName}/image/upload/v1/hoodie.jpg`,
          publicId: 'solenne/hoodie',
        },
      ],
      price: PRICE,
      variants: [{ sku: SKU, size: 'M', color: 'Black', stock }],
    }),
  );
  return {
    productId: product.body.data.id,
    slug: product.body.data.slug,
    zoneId: zone.body.data.id,
    sku: SKU,
  };
};

// A customer with a saved delivery address and `quantity` hoodies in the cart.
const createBuyer = async (catalog, { quantity = 2, verified = true } = {}) => {
  const buyer = await createUser({ verified });
  const address = ok(
    await buyer.agent.post(`${API}/users/me/addresses`).send({
      fullName: 'Ada Obi',
      phone: '08012345678',
      street: '12 Palm Avenue',
      city: 'Lekki',
      state: 'Lagos',
    }),
  );
  if (quantity > 0) {
    ok(
      await buyer.agent
        .post(`${API}/cart/items`)
        .send({ productId: catalog.productId, sku: catalog.sku, quantity }),
    );
  }
  return { ...buyer, addressId: address.body.data.id };
};

const placeOrder = (buyer, key = crypto.randomUUID()) =>
  buyer.agent.post(`${API}/orders`).set('Idempotency-Key', key).send({ addressId: buyer.addressId });

const findOrder = (id) => Order.findById(id).lean();

const placePaidOrder = async (buyer) => {
  const placed = ok(await placeOrder(buyer));
  const order = await findOrder(placed.body.data.orderId);
  await payViaWebhook(order.payment.reference).expect(200);
  return findOrder(order._id);
};

// Public product endpoint, so stock is read the way the frontend reads it.
const getStock = async (slug) => {
  const res = await request(app).get(`${API}/products/${slug}`);
  return res.body.data.variants[0].stock;
};

const getSoldCount = async (productId) => (await Product.findById(productId).lean()).soldCount;

module.exports = {
  API,
  PASSWORD,
  PRICE,
  DELIVERY_FEE,
  INITIAL_STOCK,
  useTestDb,
  ok,
  createUser,
  createCatalog,
  createBuyer,
  placeOrder,
  placePaidOrder,
  payViaWebhook,
  markPaid,
  findOrder,
  getStock,
  getSoldCount,
  waitForEmail,
};