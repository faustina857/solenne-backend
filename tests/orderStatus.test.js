const { describe, it, expect, beforeEach } = require('@jest/globals');
const {
  API,
  INITIAL_STOCK,
  useTestDb,
  ok,
  createUser,
  createCatalog,
  createBuyer,
  placePaidOrder,
  findOrder,
  getStock,
} = require('./helpers');

const QUANTITY = 2;
const STOCK_AFTER_ORDER = INITIAL_STOCK - QUANTITY;

useTestDb();

let admin;
let catalog;
let buyer;
let order; // a paid order, so orderStatus is "processing"

beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  catalog = await createCatalog(admin.agent);
  buyer = await createBuyer(catalog, { quantity: QUANTITY });
  order = await placePaidOrder(buyer);
});

const setStatus = (status) =>
  admin.agent.patch(`${API}/admin/orders/${order._id}/status`).send({ status });
const decide = (decision) =>
  admin.agent.patch(`${API}/admin/orders/${order._id}/cancellation`).send({ decision });
const requestCancellation = () =>
  buyer.agent
    .post(`${API}/orders/${order._id}/cancellation-request`)
    .send({ reason: 'Ordered by mistake' });

describe('admin status changes', () => {
  it('moves processing to shipped to delivered', async () => {
    await setStatus('shipped').expect(200);
    await setStatus('delivered').expect(200);

    const delivered = await findOrder(order._id);
    expect(delivered.orderStatus).toBe('delivered');
    expect(delivered.statusHistory.map((entry) => entry.status)).toEqual(
      expect.arrayContaining(['processing', 'shipped', 'delivered']),
    );
  });

  it('refuses to skip a step or go backwards', async () => {
    const skipped = await setStatus('delivered');
    expect(skipped.status).toBe(409);
    expect(skipped.body.code).toBe('ORDER_STATUS_INVALID');

    await setStatus('shipped').expect(200);
    const cancelShipped = await setStatus('cancelled');
    expect(cancelShipped.status).toBe(409);
    expect(cancelShipped.body.code).toBe('ORDER_STATUS_INVALID');
  });

  it('is not available to customers', async () => {
    const res = await buyer.agent
      .patch(`${API}/admin/orders/${order._id}/status`)
      .send({ status: 'shipped' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('restores stock once when two admins cancel at the same moment', async () => {
    const results = await Promise.all([setStatus('cancelled'), setStatus('cancelled')]);

    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK);
    expect((await findOrder(order._id)).needsRefund).toBe(true);
  });

  it('records a refund once', async () => {
    await setStatus('cancelled').expect(200);
    const refundUrl = `${API}/admin/orders/${order._id}/refund`;

    await admin.agent.patch(refundUrl).expect(200);
    const again = await admin.agent.patch(refundUrl);

    expect(again.status).toBe(409);
    expect(again.body.code).toBe('REFUND_NOT_NEEDED');
    expect(await findOrder(order._id)).toMatchObject({
      paymentStatus: 'refunded',
      needsRefund: false,
    });
  });
});

describe('customer cancellation', () => {
  it('sends a paid order through a request that the admin approves', async () => {
    const direct = await buyer.agent.post(`${API}/orders/${order._id}/cancel`);
    expect(direct.status).toBe(409);
    expect(direct.body.code).toBe('ORDER_NOT_CANCELLABLE');

    ok(await requestCancellation());
    const second = await requestCancellation();
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('CANCELLATION_ALREADY_REQUESTED');

    // While a request waits, the admin must decide it first.
    for (const status of ['shipped', 'cancelled']) {
      const blocked = await setStatus(status);
      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe('CANCELLATION_PENDING');
    }

    await decide('approve').expect(200);
    expect(await findOrder(order._id)).toMatchObject({ orderStatus: 'cancelled', needsRefund: true });
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK);

    const again = await decide('approve');
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ORDER_STATUS_INVALID');
    expect(await getStock(catalog.slug)).toBe(INITIAL_STOCK);
  });

  it('keeps the order going when the admin rejects the request', async () => {
    ok(await requestCancellation());
    await decide('reject').expect(200);

    expect((await findOrder(order._id)).orderStatus).toBe('processing');
    expect(await getStock(catalog.slug)).toBe(STOCK_AFTER_ORDER);
    await setStatus('shipped').expect(200);
  });

  it('cannot cancel an order that has shipped', async () => {
    await setStatus('shipped').expect(200);

    for (const res of [
      await buyer.agent.post(`${API}/orders/${order._id}/cancel`),
      await requestCancellation(),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ORDER_NOT_CANCELLABLE');
    }
  });
});