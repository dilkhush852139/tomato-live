// Needs a running server with EVAL_HOOKS=true and a fresh database.
import test from 'node:test';
import assert from 'node:assert';
import { api, actors, readyOrder } from '../scripts/lib.js';

test('parallel accepts never double-assign or exceed capacity', { timeout: 60_000 }, async () => {
  const a = await actors(2, 1, 1);
  const orders = await Promise.all(Array.from({ length: 8 }, () => readyOrder(a.customers[0], a.restaurants[0])));
  const wins = [];
  for (let round = 0; round < 10; round++) {
    await new Promise((r) => setTimeout(r, 1000));
    for (const rider of a.riders) {
      const { data } = await api(`/riders/${rider.id}/offers`, { token: rider.token });
      await Promise.all(data.offers.flatMap((o) => [1, 2, 3].map(async () => {
        const r = await api(`/riders/${rider.id}/offers/${o.offer_id}/accept`, { token: rider.token, method: 'POST' });
        if (r.status === 200) wins.push([o.order_id, rider.id]);
      })));
    }
  }
  assert.strictEqual(wins.length, 4, '2 riders x capacity 2');
  assert.strictEqual(new Set(wins.map((w) => w[0])).size, 4);
  for (const rider of a.riders) assert.strictEqual(wins.filter((w) => w[1] === rider.id).length, 2);
  assert.strictEqual(orders.length, 8);
});
