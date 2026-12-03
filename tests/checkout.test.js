const request = require('supertest');
const { describe, it, expect, beforeEach } = require('@jest/globals');
const app = require('../src/app');
const Order = require('../src/modules/orders/order.model');
const {
  API,
  PRICE,
  DELIVERY_FEE,
  INITIAL_STOCK,
  useTestDb,
  ok,
  createUser,
  createCatalog,
  createBuyer,
  placeOrder,
  findOrder,
  getStock,
} = require('./helpers');

useTestDb();

let admin;
let catalog;

// Runs after the database is emptied (hooks run in the order they were registered).
beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  catalog = await createCatalog(admin.agent);
});

describe('pricing', () => {
  it('prices the order on the server and ignores client-sent totals', async () => {
    const buyer = await createBuyer(catalog, { quantity: 2 });
    const res = await buyer.agent
      .post(`${API}/orders`)
      .set('Idempotency-Key', 'key-price-0001')
      .send({ addressId: buyer.addressId, total: 1, subtotal: 1, deliveryFee: 0 });

    expect(res.status).toBe(201);
    const order = await findOrder(res.body.data.orderId);
    expect(order).toMatchObject({
      subtotal: 2 * PRICE,
      deliveryFee: DELIVERY_FEE,
      total: 2 * PRICE + DELIVERY_FEE,
      currency: 'NGN',
      paymentStatus: 'pending',
      orderStatus: 'pending_payment',
    });
    expect(order.items[0]).toMatchObject({ unitPrice: PRICE, quantity: 2, lineTotal: 2 * PRICE });
  });

  it('shows the same total in the checkout summary', async () => {
    const buyer = await createBuyer(catalog, { quantity: 2 });
    const res = await buyer.agent.get(`${API}/orders/summary`).query({ addressId: buyer.addressId });

    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2 * PRICE + DELIVERY_FEE);
  });

  it('rejects a changed total with PRICE_CHANGED and creates nothing', async () => {
    const buyer = await createBuyer(catalog, { quantity: 2 });
    const res = await buyer.agent
      .post(`${API}/orders`)
      .send({ addressId: buyer.addressId, expectedTotal: 1 });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PRICE_CHANGED');
    expect(await Order.countDocuments()).toBe(0);
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK);
  });
});

describe('stock', () => {
  it('reserves stock when the order is created', async () => {
    const buyer = await createBuyer(catalog, { quantity: 2 });
    ok(await placeOrder(buyer));

    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK - 2);
  });

  it('refuses to add more to the cart than is in stock', async () => {
    const buyer = await createBuyer(catalog, { quantity: 0 });
    const res = await buyer.agent
      .post(`${API}/cart/items`)
      .send({ productId: catalog.productId, sku: catalog.sku, quantity: INITIAL_STOCK + 1 });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INSUFFICIENT_STOCK');
  });

  it('sells the last item to only one of two simultaneous buyers', async () => {
    await admin.agent
      .patch(`${API}/products/${catalog.productId}/variants/${catalog.sku}/stock`)
      .send({ stock: 1 })
      .expect(200);
    const [first, second] = await Promise.all([
      createBuyer(catalog, { quantity: 1 }),
      createBuyer(catalog, { quantity: 1 }),
    ]);

    const results = await Promise.all([placeOrder(first), placeOrder(second)]);

    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    const loser = results.find((res) => res.status === 409);
    expect(loser.body.code).toBe('CART_HAS_ISSUES');
    expect(await Order.countDocuments()).toBe(1);
    expect(await getStock(catalog.slug)).toBe(0);
  });

  it('restores stock once when an unpaid order is cancelled twice', async () => {
    const buyer = await createBuyer(catalog, { quantity: 2 });
    const placed = ok(await placeOrder(buyer));
    const cancelUrl = `${API}/orders/${placed.body.data.orderId}/cancel`;

    ok(await buyer.agent.post(cancelUrl));
    const again = await buyer.agent.post(cancelUrl);

    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ORDER_NOT_CANCELLABLE');
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK);
  });
});

describe('checkout rules', () => {
  it('repeats the same Idempotency-Key without creating a second order', async () => {
    const buyer = await createBuyer(catalog, { quantity: 2 });
    const first = ok(await placeOrder(buyer, 'same-key-0001'));
    const second = await placeOrder(buyer, 'same-key-0001');

    expect(second.status).toBeLessThan(300);
    expect(second.body.data.orderId).toBe(first.body.data.orderId);
    expect(await Order.countDocuments()).toBe(1);
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK - 2);
  });

  it('requires a verified email', async () => {
    const buyer = await createBuyer(catalog, { verified: false });
    const res = await placeOrder(buyer);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('rejects an empty cart', async () => {
    const buyer = await createBuyer(catalog, { quantity: 0 });
    const res = await placeOrder(buyer);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CART_EMPTY');
  });

  it("rejects an address whose city is no longer delivered, and reserves nothing", async () => {
    const buyer = await createBuyer(catalog);
    await admin.agent.delete(`${API}/delivery/zones/${catalog.zoneId}`).expect(200);
    const res = await placeOrder(buyer);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('AREA_NOT_DELIVERABLE');
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK);
  });

  it("cannot use another customer's address", async () => {
    const buyer = await createBuyer(catalog);
    const other = await createBuyer(catalog);
    const res = await buyer.agent.post(`${API}/orders`).send({ addressId: other.addressId });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('ADDRESS_NOT_FOUND');
  });

  it('rejects a guest', async () => {
    const res = await request(app).post(`${API}/orders`).send({});

    expect(res.status).toBe(401);
  });
});