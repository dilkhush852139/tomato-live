import { randomUUID } from 'node:crypto';
import { Order, Rider, Job } from './db.js';
import { bus } from './tracking.js';

const OFFER_MS = 30_000, RADIUS_M = 5000, STALE_MS = 60_000;
export const enqueue = (orderId) =>
  Job.updateOne({ _id: orderId }, { $set: { runAt: new Date() }, $inc: { v: 1 } }, { upsert: true });
export const release = (orderId, riderId) =>
  Rider.updateMany({ ...(riderId && { _id: riderId }), 'slots.o': orderId }, { $pull: { slots: { o: orderId } } });

// Returns the next run time, or null when the job is finished.
async function dispatch(orderId) {
  let order = await Order.findById(orderId).lean();
  if (!order || order.status !== 'READY' || order.riderId) return null;
  if (order.offer) {
    if (order.offer.expiresAt > new Date()) return order.offer.expiresAt;
    const { id, riderId } = order.offer;
    const r = await Order.updateOne({ _id: orderId, 'offer.id': id, riderId: null },
      { $set: { offer: null }, $addToSet: { tried: riderId } });
    if (r.modifiedCount) await release(orderId, riderId);
    order = await Order.findById(orderId).lean();
    if (order.status !== 'READY' || order.riderId || order.offer) return new Date();
  }
  const free = { $expr: { $lt: [{ $size: '$slots' }, '$capacity'] } };
  const riders = await Rider.find({
    _id: { $nin: order.tried }, lastSeen: { $gt: new Date(Date.now() - STALE_MS) }, ...free,
    location: { $near: { $geometry: order.pickup, $maxDistance: RADIUS_M } } // sorted nearest first
  }).limit(20).lean();

  for (const rider of riders) {
    // Atomic capacity reservation: this single-document update cannot oversubscribe a rider.
    const held = await Rider.updateOne({ _id: rider._id, 'slots.o': { $ne: orderId }, ...free },
      { $push: { slots: { o: orderId, at: new Date() } } });
    if (!held.modifiedCount) continue;
    const offer = { id: randomUUID(), riderId: rider._id, expiresAt: new Date(Date.now() + OFFER_MS) };
    const set = await Order.updateOne({ _id: orderId, status: 'READY', riderId: null, offer: null }, { $set: { offer } });
    if (set.modifiedCount) { bus.emit(orderId); return offer.expiresAt; }
    await release(orderId, rider._id);
    return new Date(Date.now() + 1000);
  }
  if (order.tried.length) await Order.updateOne({ _id: orderId }, { $set: { tried: [] } }); // start a new round
  return new Date(Date.now() + 3000);
}

async function tick() {
  const job = await Job.findOneAndUpdate({ runAt: { $lte: new Date() } },
    { $set: { runAt: new Date(Date.now() + 15_000) } }, { sort: { runAt: 1 }, new: true }); // 15s lease
  if (!job) return false;
  const next = await dispatch(job._id);
  const same = { _id: job._id, v: job.v }; // don't overwrite a newer enqueue
  if (next) await Job.updateOne(same, { $set: { runAt: next } });
  else await Job.deleteOne(same);
  return true;
}

// Repairs state left behind by a crash between two writes.
async function sweep() {
  const ready = await Order.find({ status: 'READY', riderId: null }, '_id').lean();
  if (ready.length) await Job.bulkWrite(ready.map(({ _id }) => ({
    updateOne: { filter: { _id }, update: { $setOnInsert: { runAt: new Date(), v: 0 } }, upsert: true } })));
  const old = new Date(Date.now() - STALE_MS);
  for (const rider of await Rider.find({ 'slots.at': { $lt: old } }).lean())
    for (const s of rider.slots.filter((x) => x.at < old)) {
      const valid = await Order.exists({ _id: s.o, status: { $nin: ['DELIVERED', 'CANCELLED'] },
        $or: [{ riderId: rider._id }, { 'offer.riderId': rider._id }] });
      if (!valid) await release(s.o, rider._id);
    }
}

export function startWorker(concurrency = 10) {
  const loop = async () => {
    let busy = false;
    try { busy = await tick(); } catch (e) { console.error('dispatch', e); }
    setTimeout(loop, busy ? 0 : 250);
  };
  for (let i = 0; i < concurrency; i++) loop();
  setInterval(() => sweep().catch(console.error), 10_000);
}
