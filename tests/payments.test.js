const { describe, it, expect, beforeEach } = require('@jest/globals');
const {
  API,
  INITIAL_STOCK,
  useTestDb,
  ok,
  createUser,
  createCatalog,
  createBuyer,
  placeOrder,
  payViaWebhook,
  markPaid,
  findOrder,
  getStock,
  getSoldCount,
  waitForEmail,
} = require('./helpers');

const QUANTITY = 2;

useTestDb();

let catalog;
let buyer;
let order;

beforeEach(async () => {
  const admin = await createUser({ role: 'admin' });
  catalog = await createCatalog(admin.agent);
  buyer = await createBuyer(catalog, { quantity: QUANTITY });
  const placed = ok(await placeOrder(buyer));
  order = await findOrder(placed.body.data.orderId);
});

const verify = (agent, reference) => agent.post(`${API}/payments/verify`).send({ reference });

describe('webhook', () => {
  it('rejects a bad signature and leaves the order unpaid', async () => {
    const res = await payViaWebhook(order.payment.reference, { signature: 'not-a-real-signature' });

    expect(res.status).toBe(401);
    expect((await findOrder(order._id)).paymentStatus).toBe('pending');
  });

  it('confirms the order, removes the cart lines and sends the confirmation email', async () => {
    await payViaWebhook(order.payment.reference).expect(200);

    const paid = await findOrder(order._id);
    expect(paid).toMatchObject({ paymentStatus: 'paid', orderStatus: 'processing' });
    expect(await getSoldCount(catalog.productId)).toBe(QUANTITY);
    const cart = await buyer.agent.get(`${API}/cart`);
    expect(cart.body.data.items).toHaveLength(0);
    await waitForEmail(`Your Solenne order ${order.orderNumber}`);
  });

  it('does nothing the second time the same event arrives', async () => {
    await payViaWebhook(order.payment.reference).expect(200);
    await payViaWebhook(order.payment.reference).expect(200);

    const paid = await findOrder(order._id);
    expect(await getSoldCount(catalog.productId)).toBe(QUANTITY);
    expect(paid.statusHistory.filter((entry) => entry.status === 'processing')).toHaveLength(1);
    expect(paid.needsRefund).toBeFalsy();
  });
});

describe('verify', () => {
  it('rejects a payment that was not completed', async () => {
    const res = await verify(buyer.agent, order.payment.reference);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAYMENT_FAILED');
  });

  it('rejects a wrong amount, then confirms the right one, and is safe to repeat', async () => {
    markPaid(order.payment.reference, { amount: 1 });
    const mismatch = await verify(buyer.agent, order.payment.reference);
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe('PAYMENT_MISMATCH');
    expect((await findOrder(order._id)).paymentStatus).toBe('pending');

    markPaid(order.payment.reference, { amount: order.total });
    const first = await verify(buyer.agent, order.payment.reference);
    const second = await verify(buyer.agent, order.payment.reference);

    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ paymentStatus: 'paid', orderStatus: 'processing' });
    expect(second.status).toBe(200);
    expect(await getSoldCount(catalog.productId)).toBe(QUANTITY);
  });

  it("does not confirm another customer's order", async () => {
    const stranger = await createBuyer(catalog, { quantity: 1 });
    markPaid(order.payment.reference);
    const res = await verify(stranger.agent, order.payment.reference);

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await findOrder(order._id)).paymentStatus).toBe('pending');
  });
});

describe('retries and late payments', () => {
  it('recognises an old reference after "try again", and flags a second payment for refund', async () => {
    const oldReference = order.payment.reference;
    const retry = ok(await buyer.agent.post(`${API}/orders/${order._id}/retry-payment`));
    expect(retry.body.data.authorizationUrl).toBeDefined();
    const retried = await findOrder(order._id);
    expect(retried.payment.reference).not.toBe(oldReference);
    expect(retried.payment.previousReferences).toContain(oldReference);

    await payViaWebhook(oldReference).expect(200);
    const paid = await findOrder(order._id);
    expect(paid.paymentStatus).toBe('paid');
    expect(paid.payment.paidReference).toBe(oldReference);

    // The customer also paid on the new reference: money was taken twice.
    await payViaWebhook(retried.payment.reference).expect(200);
    const doubled = await findOrder(order._id);
    expect(doubled.paymentStatus).toBe('paid');
    expect(doubled.needsRefund).toBe(true);
    expect(doubled.payment.duplicateReferences).toHaveLength(1);
    expect(await getSoldCount(catalog.productId)).toBe(QUANTITY);
  });

  it('revives a cancelled order when a late payment arrives and stock is still there', async () => {
    ok(await buyer.agent.post(`${API}/orders/${order._id}/cancel`));
    await payViaWebhook(order.payment.reference).expect(200);

    expect(await findOrder(order._id)).toMatchObject({
      orderStatus: 'processing',
      paymentStatus: 'paid',
    });
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK - QUANTITY);
  });

  it('keeps the order cancelled and flags a refund when a late payment finds no stock', async () => {
    ok(await buyer.agent.post(`${API}/orders/${order._id}/cancel`));
    const rival = await createBuyer(catalog, { quantity: INITIAL_STOCK });
    ok(await placeOrder(rival));

    await payViaWebhook(order.payment.reference).expect(200);

    expect(await findOrder(order._id)).toMatchObject({
      orderStatus: 'cancelled',
      paymentStatus: 'paid',
      needsRefund: true,
    });
    expect(await getStock(catalog.slug)).toBe(0);
  });
});