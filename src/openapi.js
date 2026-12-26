const op = (summary, body, open) => ({ summary, ...(!open && { security: [{ bearer: [] }] }),
  ...(body && { requestBody: { content: { 'application/json': { example: body } } } }),
  responses: { 200: { description: 'OK' }, 400: { description: '{ error: { code, message, details } }' } } });
const pos = { lat: 23.02, lng: 72.57 };
const paths = {
  '/auth/register': { post: op('Register', { email: 'a@b.com', password: 'password1', role: 'customer' }, true) },
  '/auth/login': { post: op('Login', { email: 'a@b.com', password: 'password1' }, true) },
  '/orders': { post: { ...op('Create order', { restaurant_id: 'id', items: [{ name: 'Thali', qty: 1, price: 150 }], drop: pos }),
    parameters: [{ in: 'header', name: 'Idempotency-Key', required: true, schema: { type: 'string' } }] } },
  '/orders/{id}': { get: op('Get order') },
  '/orders/{id}/status': { post: op('Change status', { status: 'ACCEPTED' }) },
  '/orders/{id}/track': { get: op('SSE tracking; token may be passed as ?token=') },
  '/riders/{id}/location': { post: op('Location ping', pos) },
  '/riders/{id}/offers': { get: op('Open offers') },
  '/riders/{id}/offers/{offerId}/accept': { post: op('Accept offer') },
  '/payments/webhook': { post: op('Signed payment webhook (X-Signature)', { id: 'evt_1', type: 'payment.succeeded', data: { order_id: 'id', amount: 150 } }, true) },
  '/support/ask': { post: op('AI support', { order_id: 'id', question: 'Where is my order?' }) },
  '/ops/delays': { get: op('Delay reasons (admin)') },
  '/eval/actors': { post: op('Test actors (EVAL_HOOKS=true)', { riders: 2, restaurants: 1, customers: 1, near: pos, rider_capacity: 2 }, true) }
};
for (const [path, item] of Object.entries(paths)) for (const o of Object.values(item)) {
  const names = [...path.matchAll(/{(\w+)}/g)].map((m) => ({ in: 'path', name: m[1], required: true, schema: { type: 'string' } }));
  o.parameters = [...names, ...(o.parameters || [])];
}
export default { openapi: '3.0.3', info: { title: 'Tomato Live', version: '1.0.0' }, servers: [{ url: '/api' }],
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, paths };
