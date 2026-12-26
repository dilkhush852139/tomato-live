# Tomato Live
Node, Express 5, MongoDB. One deployable: API, dispatch worker, SSE gateway.

## Quick start (only Node 20.12+ needed)
    npm install
    npm start
Then in a second terminal: `npm test`. For deployment use `node src/app.js` with real environment variables.

## Run with Docker
    docker compose up --build
API on http://localhost:3000, docs at /docs.

## Run without Docker
    docker run -d -p 27017:27017 mongo:7
    cp .env.example .env      # edit secrets
    npm install
    node --env-file=.env src/app.js
Docs: /docs. Then `npm test` and `npm run simulate` (BASE_URL overrides the target).

## Architecture
- **Queue:** a MongoDB `jobs` collection with a 15 s lease. Setting an order READY only enqueues; the worker dispatches.
- **One rider per order:** offer and accept are conditional single-document updates.
- **Capacity:** a rider slot is reserved atomically when the offer is made, and freed on expiry, delivery or cancel.
- **Offers:** 30 s, then the next nearest rider (5 km radius). After everyone is tried, a new round starts.
- **Locations:** 2dsphere index; riders silent for 60 s are excluded.
- **Recovery:** a sweeper re-queues lost jobs and frees orphaned slots.

## Tracking (SSE)
`GET /api/orders/:id/track?token=JWT` sends `update` events with status, rider_location and eta_seconds (assumes 20 km/h).

## Rules
- Restaurant can accept only after payment.
- Customer can cancel while PLACED; restaurant and admin until pickup.
- Order body: `{restaurant_id, items:[{name,qty,price}], drop:{lat,lng}}`.

## Limits
- SSE events are in-process: running several instances needs Redis pub/sub or change streams.
- Item prices come from the client; a real system needs a server-side menu.
- Cancelling a paid order does not refund it.
- Batching and surge-aware assignment are not built.
