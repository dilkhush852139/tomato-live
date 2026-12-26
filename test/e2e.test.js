// Full contract check. Needs a running server with EVAL_HOOKS=true and a fresh database.
import test from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { api, actors, readyOrder, NEAR, BASE } from '../scripts/lib.js';

test('order lifecycle, errors, tracking, support', { timeout: 60_000 }, async () => {
  const a = await actors(1, 1, 1);
  const [rider] = a.riders, [rest] = a.restaurants, [cust] = a.customers;
  const create = (key, price = 150) => api('/orders', { token: cust.token, headers: { 'Idempotency-Key': key },
    body: { restaurant_id: rest.id, items: [{ name: 'Thali', qty: 1, price }], drop: NEAR } });
  const key = randomUUID();
  const [x, y] = await Promise.all([create(key), create(key)]);
  assert.strictEqual(x.data.id, y.data.id);
  assert.strictEqual((await create(key, 99)).status, 422);
  const early = await api(`/orders/${x.data.id}/status`, { token: rest.token, body: { status: 'ACCEPTED' } });
  assert.strictEqual(early.data.error.code, 'PAYMENT_REQUIRED');
  const bad = await api('/payments/webhook', { body: '{}', headers: { 'X-Signature': 't=1,v1=00' } });
  assert.strictEqual(bad.status, 401);

  const order = await readyOrder(cust, rest);
  let offer;
  for (let i = 0; i < 20 && !offer; i++) {
    await new Promise((r) => setTimeout(r, 500));
    offer = (await api(`/riders/${rider.id}/offers`, { token: rider.token })).data.offers[0];
  }
  assert.ok(offer, 'offer made');
  assert.strictEqual((await api(`/riders/${rider.id}/offers/${offer.offer_id}/accept`, { token: rider.token, method: 'POST' })).status, 200);
  assert.strictEqual((await api(`/riders/${rider.id}/location`, { token: rider.token, body: NEAR })).status, 204);

  const ctl = new AbortController();
  const sse = await fetch(`${BASE}/api/orders/${order.id}/track?token=${cust.token}`, { signal: ctl.signal });
  const chunk = new TextDecoder().decode((await sse.body.getReader().read()).value);
  assert.match(chunk, /eta_seconds/);
  ctl.abort();

  const help = await api('/support/ask', { token: cust.token, body: { order_id: order.id, question: 'where is my order?' } });
  assert.strictEqual(help.data.status, 'READY');
  for (const status of ['PICKED_UP', 'DELIVERED'])
    assert.strictEqual((await api(`/orders/${order.id}/status`, { token: rider.token, body: { status } })).status, 200);
  assert.strictEqual((await api(`/orders/${order.id}`, { token: cust.token })).data.status, 'DELIVERED');
});
