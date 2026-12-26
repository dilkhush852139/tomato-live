import { EventEmitter } from 'node:events';
import { Order, Rider } from './db.js';
import { latlng, view } from './core.js';
export const bus = new EventEmitter().setMaxListeners(0); // event name = order id

const km = (a, b) => {
  const [x1, y1, x2, y2] = [...a.coordinates, ...b.coordinates].map((d) => d * Math.PI / 180);
  const h = Math.sin((y2 - y1) / 2) ** 2 + Math.cos(y1) * Math.cos(y2) * Math.sin((x2 - x1) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const travel = (a, b) => km(a, b) / 20 * 3600; // assumes 20 km/h

export async function snapshot(orderId) {
  const o = await Order.findById(orderId).lean();
  const rider = o.riderId ? await Rider.findById(o.riderId).lean() : null;
  let eta = null;
  if (!['DELIVERED', 'CANCELLED'].includes(o.status)) {
    if (o.status === 'PICKED_UP' && rider?.location) eta = travel(rider.location, o.drop);
    else {
      const placed = o.history[0].at.getTime();
      const prep = o.status === 'READY' ? 0 : Math.max(60, 900 - (Date.now() - placed) / 1000);
      const toShop = rider?.location ? travel(rider.location, o.pickup) : 300;
      eta = Math.max(prep, toShop) + travel(o.pickup, o.drop);
    }
  }
  return { ...view(o), rider_location: latlng(rider?.location) ?? null, eta_seconds: eta && Math.round(eta) };
}

export async function stream(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = async () => {
    try { res.write(`event: update\ndata: ${JSON.stringify(await snapshot(req.params.id))}\n\n`); }
    catch (e) { console.error(e); }
  };
  bus.on(req.params.id, send);
  const beat = setInterval(send, 5000);
  req.on('close', () => { clearInterval(beat); bus.off(req.params.id, send); });
  await send();
}
