import express from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { User, Rider, Order, PayEvent } from './db.js';
import { auth, fail, parse, sign, view, point } from './core.js';
import { enqueue, release } from './dispatch.js';
import { bus, stream, snapshot } from './tracking.js';
import { ask, delayReason } from './support.js';

export const router = express.Router();
const loc = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const limit = rateLimit({ windowMs: 60_000, limit: 30,
  handler: (_q, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }) });

router.post('/auth/register', limit, async (req, res) => {
  const b = parse(z.object({ email: z.string().email(), password: z.string().min(8),
    role: z.enum(['customer', 'restaurant', 'rider']), location: loc.optional() }), req.body);
  if (b.role === 'restaurant' && !b.location) fail(400, 'VALIDATION_ERROR', 'Restaurant needs a location');
  const u = await User.create({ ...b, password: await bcrypt.hash(b.password, 10), location: b.location && point(b.location) });
  if (u.role === 'rider') await Rider.create({ _id: u._id });
  res.status(201).json({ id: u._id, token: sign(u) });
});
router.post('/auth/login', limit, async (req, res) => {
  const b = parse(z.object({ email: z.string(), password: z.string() }), req.body);
  const u = await User.findOne({ email: b.email });
  if (!u || !(await bcrypt.compare(b.password, u.password))) fail(401, 'UNAUTHENTICATED', 'Bad credentials');
  res.json({ id: u._id, token: sign(u) });
});

router.post('/orders', auth('customer'), async (req, res) => {
  const key = req.headers['idempotency-key'];
  if (!key || key.length > 200) fail(400, 'VALIDATION_ERROR', 'Idempotency-Key header required');
  const b = parse(z.object({
    restaurant_id: z.string(),
    items: z.array(z.object({ name: z.string(), qty: z.number().int().positive(), price: z.number().nonnegative() })).min(1),
    drop: loc }), req.body);
  const bodyHash = createHash('sha256').update(JSON.stringify(b)).digest('hex');
  const rest = await User.findOne({ _id: b.restaurant_id, role: 'restaurant' });
  if (!rest) fail(404, 'NOT_FOUND', 'Restaurant not found');
  let order;
  try {
    order = await Order.create({ customerId: req.user.sub, restaurantId: rest._id, items: b.items,
      total: Math.round(b.items.reduce((s, i) => s + i.qty * i.price, 0) * 100) / 100,
      drop: point(b.drop), pickup: rest.location, status: 'PLACED',
      history: [{ status: 'PLACED', at: new Date() }], idemKey: key, bodyHash });
  } catch (e) {
    if (e.code !== 11000) throw e;
    order = await Order.findOne({ customerId: req.user.sub, idemKey: key });
    if (order.bodyHash !== bodyHash) fail(422, 'IDEMPOTENCY_CONFLICT', 'Key reused with a different body');
  }
  res.status(201).json(view(order));
});

async function visible(req) {
  const o = await Order.findById(req.params.id);
  const { sub, role } = req.user;
  if (!o) fail(404, 'NOT_FOUND', 'Order not found');
  if (role !== 'admin' && ![o.customerId, o.restaurantId, o.riderId].includes(sub)) fail(403, 'FORBIDDEN', 'Not your order');
  return o;
}
router.get('/orders/:id', auth(), async (req, res) => res.json(view(await visible(req))));
router.get('/orders/:id/track', auth(), async (req, res) => { await visible(req); await stream(req, res); });

// target: [allowed current statuses, allowed roles]
const RULES = {
  ACCEPTED: [['PLACED'], ['restaurant']], READY: [['ACCEPTED'], ['restaurant']],
  PICKED_UP: [['READY'], ['rider']], DELIVERED: [['PICKED_UP'], ['rider']],
  CANCELLED: [['PLACED', 'ACCEPTED', 'READY'], ['customer', 'restaurant', 'admin']]
};
router.post('/orders/:id/status', auth('customer', 'restaurant', 'rider', 'admin'), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(Object.keys(RULES)) }), req.body);
  const o = await visible(req);
  const [from, roles] = RULES[status];
  const { role } = req.user;
  if (!roles.includes(role)) fail(403, 'FORBIDDEN', 'Role cannot set this status');
  const allowed = status === 'CANCELLED' && role === 'customer' ? ['PLACED'] : from;
  if (!allowed.includes(o.status)) fail(409, 'ILLEGAL_TRANSITION', `${o.status} -> ${status} not allowed`);
  if (status === 'ACCEPTED' && !o.paid) fail(409, 'PAYMENT_REQUIRED', 'Payment has not succeeded');
  const updated = await Order.findOneAndUpdate({ _id: o._id, status: o.status },
    { $set: { status, ...(status === 'CANCELLED' && { offer: null }) }, $push: { history: { status, at: new Date() } } }, { new: true });
  if (!updated) fail(409, 'CONFLICT', 'Order changed, retry');
  if (status === 'READY') await enqueue(o._id);
  if (['CANCELLED', 'DELIVERED'].includes(status)) await release(o._id);
  bus.emit(o._id);
  res.json(view(updated));
});

const self = (req) => { if (req.user.role !== 'admin' && req.user.sub !== req.params.id) fail(403, 'FORBIDDEN', 'Not your rider id'); };

router.post('/riders/:id/location', auth('rider'), async (req, res) => {
  self(req);
  const b = parse(loc, req.body);
  await Rider.updateOne({ _id: req.params.id }, { $set: { location: point(b), lastSeen: new Date() } });
  for (const o of await Order.find({ riderId: req.params.id, status: { $in: ['READY', 'PICKED_UP'] } }, '_id').lean()) bus.emit(o._id);
  res.status(204).end();
});
router.get('/riders/:id/offers', auth('rider', 'admin'), async (req, res) => {
  self(req);
  const list = await Order.find({ 'offer.riderId': req.params.id, 'offer.expiresAt': { $gt: new Date() }, status: 'READY' }).lean();
  res.json({ offers: list.map((o) => ({ offer_id: o.offer.id, order_id: o._id })) });
});
router.post('/riders/:id/offers/:offerId/accept', auth('rider'), async (req, res) => {
  self(req);
  // Single-document atomic update: only one caller can ever win.
  const o = await Order.findOneAndUpdate(
    { 'offer.id': req.params.offerId, 'offer.riderId': req.params.id, 'offer.expiresAt': { $gt: new Date() }, status: 'READY', riderId: null },
    { $set: { riderId: req.params.id, offer: null } }, { new: true });
  if (!o) fail(409, 'OFFER_UNAVAILABLE', 'Offer expired or already taken');
  bus.emit(o._id);
  res.json(view(o));
});

router.post('/payments/webhook', async (req, res) => {
  const raw = req.body; // Buffer, see app.js
  const sig = Object.fromEntries((req.headers['x-signature'] || '').split(',').map((p) => p.split('=')));
  const good = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(`${sig.t}.`).update(raw ?? '').digest();
  const given = Buffer.from(sig.v1 || '', 'hex');
  if (!sig.t || given.length !== good.length || !timingSafeEqual(given, good) || Math.abs(Date.now() / 1000 - sig.t) > 300)
    fail(401, 'INVALID_SIGNATURE', 'Signature check failed');
  let json; try { json = JSON.parse(raw); } catch { fail(400, 'INVALID_JSON', 'Bad JSON'); }
  const ev = parse(z.object({ id: z.string(), type: z.string(), data: z.object({ order_id: z.string(), amount: z.number() }) }), json);
  if (ev.type !== 'payment.succeeded') return res.json({ received: true });
  if (await PayEvent.exists({ _id: ev.id })) return res.json({ received: true, duplicate: true });
  const o = await Order.findById(ev.data.order_id);
  if (!o) fail(404, 'NOT_FOUND', 'Order not found');
  if (ev.data.amount !== o.total) fail(400, 'AMOUNT_MISMATCH', 'Amount differs from order total');
  await Order.updateOne({ _id: o._id, paid: false }, { $set: { paid: true } }); // safe to repeat
  await PayEvent.updateOne({ _id: ev.id }, { $setOnInsert: { orderId: o._id } }, { upsert: true });
  bus.emit(o._id);
  res.json({ received: true });
});

router.post('/support/ask', limit, auth('customer', 'admin'), async (req, res) => {
  const b = parse(z.object({ order_id: z.string(), question: z.string().min(1).max(500) }), req.body);
  req.params.id = b.order_id;
  await visible(req);
  res.json(await ask(b.order_id, b.question));
});
router.get('/ops/delays', auth('admin'), async (_req, res) => {
  const list = await Order.find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } }).limit(500).lean();
  res.json({ delays: list.map((o) => ({ order_id: o._id, status: o.status, reason: delayReason(o) })).filter((d) => d.reason !== 'NONE') });
});

router.post('/eval/actors', async (req, res) => {
  if (process.env.EVAL_HOOKS !== 'true') fail(404, 'NOT_FOUND', 'Not found');
  const n = z.number().int().min(0).max(500).default(0);
  const b = parse(z.object({ riders: n, restaurants: n, customers: n, near: loc, rider_capacity: z.number().int().min(1).max(10).default(2) }), req.body);
  const near = () => point({ lat: b.near.lat + (Math.random() - 0.5) * 0.01, lng: b.near.lng + (Math.random() - 0.5) * 0.01 });
  const make = async (role, count) => {
    const users = await User.insertMany(Array.from({ length: count }, () => ({ _id: randomUUID(), role, ...(role === 'restaurant' && { location: near() }) })));
    return users.map((u) => ({ id: u._id, token: sign(u) }));
  };
  const riders = await make('rider', b.riders);
  await Rider.insertMany(riders.map((r) => ({ _id: r.id, capacity: b.rider_capacity, location: near(), lastSeen: new Date(), slots: [] })));
  res.json({ riders: riders.map((r) => ({ ...r, capacity: b.rider_capacity })),
    restaurants: await make('restaurant', b.restaurants), customers: await make('customer', b.customers) });
});
