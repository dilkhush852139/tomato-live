// `npm start`: uses .env if present; with no reachable MongoDB it starts a temporary one.
import { existsSync } from 'node:fs';
import mongoose from 'mongoose';

if (existsSync('.env')) process.loadEnvFile('.env');
const url = process.env.MONGO_URL;
const local = !url || /\/\/(localhost|127\.0\.0\.1)[:/]/.test(url);

if (local) { // development defaults only; never applied to a remote database
  process.env.JWT_SECRET ||= 'local-dev-secret';
  process.env.PAYMENT_WEBHOOK_SECRET ||= 'whsec_aiopen_r2_test';
  process.env.EVAL_HOOKS ||= 'true';
  let up = false;
  if (url) try {
    await mongoose.connect(url, { serverSelectionTimeoutMS: 2000 });
    await mongoose.disconnect();
    up = true;
  } catch { await mongoose.disconnect(); }
  if (!up) {
    console.log('No MongoDB found. Starting a temporary one (the first run downloads it, please wait)...');
    const { MongoMemoryServer } = await import('mongodb-memory-server-core');
    const server = await MongoMemoryServer.create();
    process.env.MONGO_URL = server.getUri('tomato');
    console.log('Temporary MongoDB ready. Data is erased when the app stops.');
  }
}
await import('./app.js');
