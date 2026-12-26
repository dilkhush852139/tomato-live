import { api, actors, readyOrder, NEAR } from './lib.js';
const a = await actors(100, 10, 20);
const pos = a.riders.map(() => ({ ...NEAR }));
let delivered = 0;
setInterval(() => a.riders.forEach(async (r, i) => {
  pos[i].lat += (Math.random() - 0.5) * 0.001; pos[i].lng += (Math.random() - 0.5) * 0.001;
  await api(`/riders/${r.id}/location`, { token: r.token, body: pos[i] });
  const { data } = await api(`/riders/${r.id}/offers`, { token: r.token });
  for (const o of data.offers) {
    if ((await api(`/riders/${r.id}/offers/${o.offer_id}/accept`, { token: r.token, method: 'POST' })).status !== 200) continue;
    setTimeout(async () => {
      for (const status of ['PICKED_UP', 'DELIVERED']) await api(`/orders/${o.order_id}/status`, { token: r.token, body: { status } });
      console.log('delivered', ++delivered);
    }, 10_000);
  }
}), 5000);
for (let i = 0; i < 200; i += 20)
  await Promise.all(Array.from({ length: 20 }, (_, j) => readyOrder(a.customers[j], a.restaurants[j % 10])));
console.log('200 orders created');
