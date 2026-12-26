import express from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import swagger from 'swagger-ui-express';
import spec from './openapi.js';
import { router } from './routes.js';
import { User } from './db.js';
import { startWorker } from './dispatch.js';

for (const k of ['MONGO_URL', 'JWT_SECRET', 'PAYMENT_WEBHOOK_SECRET'])
  if (!process.env[k]) throw new Error(`Missing env ${k}`);

const app = express();
app.set('trust proxy', 1);
app.use('/api/payments/webhook', express.raw({ type: '*/*' }));
app.use(express.json({ limit: '100kb' }));
app.use('/docs', swagger.serve, swagger.setup(spec));
app.use('/api', router);
app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such route' } }));
app.use((e, _req, res, _next) => {
  const status = e.code === 11000 ? 409 : e.status || 500;
  if (status === 500) console.error(e);
  res.status(status).json({ error: {
    code: e.code === 11000 ? 'DUPLICATE' : typeof e.code === 'string' ? e.code : status === 500 ? 'INTERNAL' : 'BAD_REQUEST',
    message: status === 500 ? 'Internal error' : e.message, details: e.details } });
});

await mongoose.connect(process.env.MONGO_URL);
await Promise.all(Object.values(mongoose.models).map((m) => m.init())); // indexes before traffic
const { ADMIN_EMAIL: email, ADMIN_PASSWORD: pw } = process.env;
if (email && pw) await User.updateOne({ email }, { $setOnInsert: { role: 'admin', password: await bcrypt.hash(pw, 10) } }, { upsert: true });
startWorker();
app.listen(process.env.PORT || 3000, () => console.log('Tomato Live running: http://localhost:' + (process.env.PORT || 3000) + '/docs'));
