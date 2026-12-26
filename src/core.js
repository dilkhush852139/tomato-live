import jwt from 'jsonwebtoken';
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); Object.assign(this, { status, code, details }); }
}
export const fail = (...a) => { throw new ApiError(...a); };
export const sign = (u) => jwt.sign({ sub: u._id, role: u.role }, process.env.JWT_SECRET, { expiresIn: '1d' });
export const auth = (...roles) => (req, _res, next) => {
  const h = req.headers.authorization;
  const token = h?.startsWith('Bearer ') ? h.slice(7) : req.query.token; // ?token= for EventSource
  try { req.user = jwt.verify(token, process.env.JWT_SECRET); }
  catch { fail(401, 'UNAUTHENTICATED', 'Valid token required'); }
  if (roles.length && !roles.includes(req.user.role)) fail(403, 'FORBIDDEN', 'Role not allowed');
  next();
};
export const parse = (schema, data) => {
  const r = schema.safeParse(data);
  if (!r.success) fail(400, 'VALIDATION_ERROR', 'Invalid input', r.error.issues);
  return r.data;
};
export const point = ({ lat, lng }) => ({ type: 'Point', coordinates: [lng, lat] });
export const latlng = (p) => p && { lat: p.coordinates[1], lng: p.coordinates[0] };
export const view = (o) => ({
  id: o._id, status: o.status, total: o.total, paid: o.paid, items: o.items,
  customer_id: o.customerId, restaurant_id: o.restaurantId, rider_id: o.riderId,
  drop: latlng(o.drop), history: o.history
});
