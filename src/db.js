import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
const id = { type: String, default: () => randomUUID() };
const model = (name, def, idx = []) => {
  const s = new mongoose.Schema({ _id: id, ...def }, { timestamps: true, minimize: false });
  idx.forEach(([f, o]) => s.index(f, o));
  return mongoose.model(name, s);
};
export const User = model('User', { role: String, email: String, password: String, location: Object },
  [[{ email: 1 }, { unique: true, sparse: true }]]);
export const Rider = model('Rider', {
  capacity: { type: Number, default: 2 },
  location: Object,               // GeoJSON Point
  lastSeen: Date,
  slots: [{ _id: false, o: String, at: Date }] // orders offered to or carried by this rider
}, [[{ location: '2dsphere' }], [{ 'slots.o': 1 }]]);
export const Order = model('Order', {
  customerId: String, restaurantId: String, items: Array, total: Number,
  drop: Object, pickup: Object, status: String, paid: { type: Boolean, default: false },
  riderId: { type: String, default: null }, offer: { type: Object, default: null },
  tried: [String], history: [{ _id: false, status: String, at: Date }],
  idemKey: String, bodyHash: String
}, [[{ customerId: 1, idemKey: 1 }, { unique: true }], [{ riderId: 1, status: 1 }], [{ 'offer.riderId': 1 }]]);
export const Job = model('Job', { runAt: Date, v: { type: Number, default: 0 } }, [[{ runAt: 1 }]]);
export const PayEvent = model('PayEvent', { orderId: String });
