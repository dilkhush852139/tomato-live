import { createHmac, randomUUID } from 'node:crypto';
export const BASE = process.env.BASE_URL || 'http://localhost:3000';
export const NEAR = { lat: 23.02, lng: 72.57 };
export async function api(path, { token, body, method = body ? 'POST' : 'GET', headers = {} } = {}) {
  const r = await fetch(`${BASE}/api${path}`, { method, body: typeof body === 'string' ? body : body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers } });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
}
export const actors = async (riders, restaurants, customers) =>
  (await api('/eval/actors', { body: { riders, restaurants, customers, near: NEAR, rider_capacity: 2 } })).data;
export async function readyOrder(customer, restaurant) {
  const { data: order } = await api('/orders', { token: customer.token, headers: { 'Idempotency-Key': randomUUID() },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Thali', qty: 1, price: 150 }], drop: NEAR } });
  const raw = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test').update(`${t}.${raw}`).digest('hex');
  await api('/payments/webhook', { body: raw, headers: { 'X-Signature': `t=${t},v1=${v1}` } });
  for (const status of ['ACCEPTED', 'READY']) await api(`/orders/${order.id}/status`, { token: restaurant.token, body: { status } });
  return order;
}
