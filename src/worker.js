import {
  HttpError, digest, equalDigests, isToken, json, numberField, readJson, readSessionToken,
  sessionCookie, textField, token
} from './security.js';

const DEMO_HOURS = 24;
const SESSION_HOURS = 8;
const HOUR = 60 * 60 * 1000;
const LIVE = 'live';
const customerIdPattern = /^PD-[A-F0-9]{12}$/;
const recordIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const categories = ['Drink', 'Stationery', 'Extra'];
const sampleRewards = [
  ['Iced coffee voucher', 'Drink', 40, 12],
  ['Pocket notebook', 'Stationery', 65, 8],
  ['Priority pickup pass', 'Extra', 90, 3]
];

function statement(db, sql, ...values) {
  return db.prepare(sql).bind(...values);
}

function customerId() {
  return `PD-${token().slice(0, 12).toUpperCase()}`;
}

async function sessionFor(request, db) {
  const value = readSessionToken(request);
  if (!value) return null;
  const hash = await digest(value);
  return statement(db, `
    SELECT s.token_hash, s.workspace_id, s.customer_id, s.role, s.expires_at, w.expires_at AS demo_expiry
    FROM sessions s JOIN workspaces w ON w.id = s.workspace_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND (w.expires_at IS NULL OR w.expires_at > ?)
  `, hash, Date.now(), Date.now()).first();
}

function requireRole(session, role) {
  if (!session) throw new HttpError(401, 'Sign in to continue.');
  if (session.role !== role) throw new HttpError(403, 'This action requires a different role.');
  return session;
}

async function createSession(db, request, workspace, customer, role, options = {}) {
  const raw = token();
  const oldToken = readSessionToken(request);
  const expires = Math.min(Date.now() + SESSION_HOURS * HOUR, options.workspaceExpires ?? Infinity);
  const statements = [
    ...(options.writes ?? []),
    statement(db, `
      INSERT INTO sessions (token_hash, workspace_id, customer_id, role, expires_at) VALUES (?, ?, ?, ?, ?)
    `, await digest(raw), workspace, customer, role, expires)
  ];
  if (oldToken) statements.push(statement(db, 'DELETE FROM sessions WHERE token_hash = ?', await digest(oldToken)));
  await db.batch(statements);
  return sessionCookie(request, raw, Math.max(0, Math.ceil((expires - Date.now()) / 1000)));
}

async function startDemo(db, request) {
  const workspace = crypto.randomUUID();
  const customer = customerId();
  const other = customerId();
  const now = Date.now();
  const expires = now + DEMO_HOURS * HOUR;
  const inserts = [
    statement(db, 'INSERT INTO workspaces (id, expires_at) VALUES (?, ?)', workspace, expires),
    statement(db, 'INSERT INTO customers (workspace_id, id, name, points) VALUES (?, ?, ?, 85)',
      workspace, customer, 'Alex Tan'),
    statement(db, 'INSERT INTO customers (workspace_id, id, name) VALUES (?, ?, ?)',
      workspace, other, 'Taylor Lee')
  ];
  inserts.push(...[
    [customer, 'PD-DEMO-1042', 'Pos Laju', 'ready', now - 2 * HOUR, null],
    [customer, 'PD-DEMO-1038', 'J&T Express', 'requested', now - 20 * HOUR, null],
    [customer, 'PD-DEMO-1027', 'DHL Express', 'collected', now - 75 * HOUR, now - 57 * HOUR],
    [other, 'PD-DEMO-1045', 'Ninja Van', 'ready', now - HOUR, null]
  ].map(parcel => statement(db, `
    INSERT INTO parcels (workspace_id, id, customer_id, tracking, courier, status, arrived_at, collected_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, workspace, crypto.randomUUID(), ...parcel)));
  inserts.push(...sampleRewards.map(reward => statement(db, `
    INSERT INTO rewards (workspace_id, id, name, category, cost, stock) VALUES (?, ?, ?, ?, ?, ?)
  `, workspace, crypto.randomUUID(), ...reward)));
  const cookie = await createSession(db, request, workspace, customer, 'customer', {
    workspaceExpires: expires, writes: inserts
  });
  return json({ ok: true }, 201, { 'Set-Cookie': cookie });
}

async function switchDemo(db, request, session) {
  if (!session?.demo_expiry) throw new HttpError(403, 'Role switching is available in the demo.');
  const role = session.role === 'customer' ? 'staff' : 'customer';
  let customer = null;
  if (role === 'customer') {
    customer = (await statement(db, `
      SELECT id FROM customers WHERE workspace_id = ? AND name = 'Alex Tan'
    `, session.workspace_id).first()).id;
  }
  const raw = token();
  const updated = await statement(db, `
    UPDATE sessions SET token_hash = ?, role = ?, customer_id = ? WHERE token_hash = ?
  `, await digest(raw), role, customer, session.token_hash).run();
  if (updated.meta.changes === 0) throw new HttpError(409, 'The session changed. Refresh to continue.');
  const seconds = Math.max(0, Math.ceil((session.expires_at - Date.now()) / 1000));
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request, raw, seconds) });
}

async function register(db, request, body, env) {
  if (!isToken(env.OPERATOR_KEY)) throw new HttpError(403, 'Account creation is disabled on this deployment.');
  const name = textField(body.name, 'Display name', 70, 2);
  const id = customerId();
  const key = token();
  const insert = statement(db, `
    INSERT INTO customers (workspace_id, id, name, key_hash) VALUES (?, ?, ?, ?)
  `, LIVE, id, name, await digest(key));
  const cookie = await createSession(db, request, LIVE, id, 'customer', { writes: [insert] });
  return json({ key }, 201, { 'Set-Cookie': cookie });
}

async function signIn(db, request, body, env) {
  if (!isToken(env.OPERATOR_KEY) || !isToken(body.key)) {
    throw new HttpError(401, 'That access key is invalid.');
  }
  const keyHash = await digest(body.key);
  if (equalDigests(keyHash, await digest(env.OPERATOR_KEY))) {
    const cookie = await createSession(db, request, LIVE, null, 'staff');
    return json({ ok: true }, 200, { 'Set-Cookie': cookie });
  }
  const customer = await statement(db, 'SELECT id FROM customers WHERE workspace_id = ? AND key_hash = ?',
    LIVE, keyHash).first();
  if (!customer) throw new HttpError(401, 'That access key is invalid.');
  const cookie = await createSession(db, request, LIVE, customer.id, 'customer');
  return json({ ok: true }, 200, { 'Set-Cookie': cookie });
}

async function dashboard(db, session, env) {
  if (!session) return json({ profile: null, accountsEnabled: isToken(env.OPERATOR_KEY) });
  const { workspace_id: workspace, customer_id: customer, role } = session;
  const staff = role === 'staff';
  const profile = staff ? { name: 'Desk operator' } : await statement(db, `
    SELECT id, name, points FROM customers WHERE workspace_id = ? AND id = ?
  `, workspace, customer).first();
  const scope = staff ? [workspace] : [workspace, customer];
  const ownership = staff ? '' : 'AND p.customer_id = ?';
  const queries = [
    statement(db, `
      SELECT p.id, p.tracking, p.courier, p.status, p.arrived_at, p.collected_at,
             p.fee_cents, p.points_awarded, c.name AS recipient
      FROM parcels p JOIN customers c ON c.workspace_id = p.workspace_id AND c.id = p.customer_id
      WHERE p.workspace_id = ? ${ownership} ORDER BY p.arrived_at DESC, p.id LIMIT 100
    `, ...scope),
    statement(db, `
      SELECT status, COUNT(*) AS total FROM parcels p WHERE p.workspace_id = ? ${ownership} GROUP BY status
    `, ...scope),
    statement(db, 'SELECT id, name, category, cost, stock, revision FROM rewards WHERE workspace_id = ? ORDER BY cost, id LIMIT 100',
      workspace)
  ];
  if (!staff) queries.push(statement(db, `
    SELECT request_id AS id, reward_name, points, redeemed_at FROM redemptions
    WHERE workspace_id = ? AND customer_id = ? ORDER BY redeemed_at DESC LIMIT 100
  `, workspace, customer));
  const [parcels, counts, rewards, redemptions] = await db.batch(queries);
  return json({
    profile: { ...profile, role, demo: Boolean(session.demo_expiry) },
    parcels: parcels.results, counts: Object.fromEntries(counts.results.map(row => [row.status, row.total])),
    rewards: rewards.results, redemptions: redemptions?.results ?? []
  });
}

async function track(db, session, body) {
  const code = textField(body.code, 'Tracking code', 36).toLowerCase();
  if (code === 'pd-demo-1042' && session?.demo_expiry) {
    const parcel = await statement(db, `
      SELECT tracking, courier, status, arrived_at, collected_at FROM parcels WHERE workspace_id = ? AND tracking = ?
    `, session.workspace_id, 'PD-DEMO-1042').first();
    if (parcel) return json({ parcel });
  }
  if (code === 'pd-demo-1042' && !session) {
    return json({ parcel: { tracking: 'PD-DEMO-1042', courier: 'Pos Laju', status: 'ready' } });
  }
  if (!recordIdPattern.test(code)) throw new HttpError(404, 'No parcel matches that public tracking code.');
  const workspace = session?.demo_expiry ? session.workspace_id : LIVE;
  const parcel = await statement(db, `
    SELECT tracking, courier, status, arrived_at, collected_at FROM parcels WHERE workspace_id = ? AND id = ?
  `, workspace, code).first();
  if (!parcel) throw new HttpError(404, 'No parcel matches that public tracking code.');
  return json({ parcel });
}

async function addParcel(db, session, body) {
  const recipient = textField(body.recipient, 'Customer ID', 15).toUpperCase();
  const tracking = textField(body.tracking, 'Carrier tracking number', 45, 4).toUpperCase();
  const courier = textField(body.courier, 'Courier', 50, 2);
  if (!customerIdPattern.test(recipient)) throw new HttpError(422, 'Enter a valid ParcelDesk customer ID.');
  if (!/^[A-Z0-9][A-Z0-9-]+$/.test(tracking)) {
    throw new HttpError(422, 'Use letters, numbers and hyphens in the tracking number.');
  }
  const id = crypto.randomUUID();
  const added = await statement(db, `
    INSERT INTO parcels (workspace_id, id, customer_id, tracking, courier, arrived_at)
    SELECT workspace_id, ?, id, ?, ?, ? FROM customers WHERE workspace_id = ? AND id = ?
    ON CONFLICT (workspace_id, tracking) DO NOTHING RETURNING id
  `, id, tracking, courier, Date.now(), session.workspace_id, recipient).first();
  if (!added) {
    const customer = await statement(db, 'SELECT id FROM customers WHERE workspace_id = ? AND id = ?',
      session.workspace_id, recipient).first();
    if (!customer) throw new HttpError(404, 'No customer matches that ID in this workspace.');
    throw new HttpError(409, 'That tracking number is already registered.');
  }
  return json({ id: added.id }, 201);
}

async function updateParcel(db, session, id, next) {
  const staff = next === 'collected';
  const query = staff
    ? `UPDATE parcels SET status = 'collected', collected_at = ? WHERE workspace_id = ? AND id = ?
       AND status IN ('ready', 'requested') RETURNING id`
    : `UPDATE parcels SET status = 'requested' WHERE workspace_id = ? AND id = ? AND customer_id = ?
       AND status = 'ready' RETURNING id`;
  const scope = staff ? [session.workspace_id, id] : [session.workspace_id, id, session.customer_id];
  const updated = await statement(db, query, ...(staff ? [Date.now(), ...scope] : scope)).first();
  if (!updated) {
    const parcel = await statement(db, `
      SELECT status FROM parcels WHERE workspace_id = ? AND id = ? ${staff ? '' : 'AND customer_id = ?'}
    `, ...scope).first();
    if (!parcel) throw new HttpError(404, 'Parcel not found.');
    if (parcel.status !== next) throw new HttpError(409, 'This parcel has already moved to a later stage.');
  }
  return json({ ok: true });
}

async function saveReward(db, session, body, id) {
  const name = textField(body.name, 'Reward name', 65, 2);
  if (!categories.includes(body.category)) throw new HttpError(422, 'Choose a reward category.');
  const cost = numberField(body.cost, 'Points cost', 1, 10000);
  const stock = numberField(body.stock, 'Stock', 0, 10000);
  const fields = [name, body.category, cost, stock];
  if (id) {
    const revision = numberField(body.revision, 'Reward revision', 0, Number.MAX_SAFE_INTEGER);
    const updated = await statement(db, `
      UPDATE rewards SET name = ?, category = ?, cost = ?, stock = ?, revision = revision + 1
      WHERE workspace_id = ? AND id = ? AND revision = ? RETURNING id
    `, ...fields, session.workspace_id, id, revision).first();
    if (!updated) throw new HttpError(409, 'The reward changed. Refresh the workspace and try again.');
    return json({ id });
  }
  const newId = crypto.randomUUID();
  await statement(db, `
    INSERT INTO rewards (workspace_id, id, name, category, cost, stock) VALUES (?, ?, ?, ?, ?, ?)
  `, session.workspace_id, newId, ...fields).run();
  return json({ id: newId }, 201);
}

async function redeem(db, session, id, body) {
  if (typeof body.requestId !== 'string' || !recordIdPattern.test(body.requestId)) {
    throw new HttpError(422, 'A valid redemption request ID is required.');
  }
  const expectedCost = numberField(body.cost, 'Confirmed points cost', 1, 10000);
  const scope = [session.workspace_id, session.customer_id];
  const result = await statement(db, `
    INSERT INTO redemptions (request_id, redeemed_at, workspace_id, customer_id, reward_id, reward_name, points)
    SELECT ?, ?, c.workspace_id, c.id, r.id, r.name, r.cost FROM customers c
    JOIN rewards r ON r.workspace_id = c.workspace_id
    WHERE c.workspace_id = ? AND c.id = ? AND r.id = ? AND r.cost = ? AND r.stock > 0 AND c.points >= r.cost
    ON CONFLICT (workspace_id, customer_id, request_id) DO NOTHING RETURNING request_id
  `, body.requestId, Date.now(), ...scope, id, expectedCost).first();
  if (result) return json({ id: result.request_id }, 201);
  const prior = await statement(db, `
    SELECT reward_id FROM redemptions WHERE workspace_id = ? AND customer_id = ? AND request_id = ?
  `, ...scope, body.requestId).first();
  if (prior?.reward_id === id) return json({ id: body.requestId });
  if (prior) throw new HttpError(409, 'This request ID was already used for another reward.');
  throw new HttpError(409, 'The price, stock, or points balance changed. Refresh the rewards and try again.');
}

export async function route(request, env) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith('/api/')) return json({ error: 'Not found.' }, 404);
  if (!['GET', 'POST'].includes(request.method)) {
    return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
  }
  const key = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.TRAFFIC.limit({ key })).success) {
    return json({ error: 'Too many requests. Try again in a minute.' }, 429, { 'Retry-After': '60' });
  }
  if (pathname === '/api/health' && request.method === 'GET') {
    const live = await statement(env.DB, "SELECT id FROM workspaces WHERE id = 'live'").first();
    if (!live) throw new HttpError(503, 'The database is unavailable.');
    return json({ ok: true });
  }
  if (request.method === 'GET' && pathname === '/api/workspace') {
    return dashboard(env.DB, await sessionFor(request, env.DB), env);
  }
  if (request.method === 'GET') return json({ error: 'Not found.' }, 404);

  const body = await readJson(request);
  const db = env.DB;
  if (['/api/demo', '/api/register', '/api/sign-in'].includes(pathname)) {
    if (!(await env.ENTRY.limit({ key })).success) {
      return json({ error: 'Too many entry attempts. Try again in a minute.' }, 429, { 'Retry-After': '60' });
    }
    if (pathname === '/api/demo') return startDemo(db, request);
    if (pathname === '/api/register') return register(db, request, body, env);
    return signIn(db, request, body, env);
  }
  const session = await sessionFor(request, db);
  if (pathname === '/api/track') return track(db, session, body);
  if (pathname === '/api/demo/switch') return switchDemo(db, request, session);
  if (pathname === '/api/sign-out') {
    if (session) await statement(db, 'DELETE FROM sessions WHERE token_hash = ?', session.token_hash).run();
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request) });
  }
  if (pathname === '/api/parcels') return addParcel(db, requireRole(session, 'staff'), body);
  if (pathname === '/api/rewards') return saveReward(db, requireRole(session, 'staff'), body);
  const [, , collection, id, action, extra] = pathname.split('/');
  if (extra !== undefined || !recordIdPattern.test(id ?? '')) return json({ error: 'Not found.' }, 404);
  if (collection === 'parcels' && action === 'request') {
    return updateParcel(db, requireRole(session, 'customer'), id, 'requested');
  }
  if (collection === 'parcels' && action === 'collect') {
    return updateParcel(db, requireRole(session, 'staff'), id, 'collected');
  }
  if (collection === 'rewards' && action === 'redeem') {
    return redeem(db, requireRole(session, 'customer'), id, body);
  }
  if (collection === 'rewards' && action === 'edit') {
    return saveReward(db, requireRole(session, 'staff'), body, id);
  }
  return json({ error: 'Not found.' }, 404);
}

export async function prune(db, now = Date.now()) {
  await db.batch([
    statement(db, `
      DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= ? LIMIT 100)
    `, now),
    statement(db, `
      DELETE FROM workspaces WHERE id IN (SELECT id FROM workspaces WHERE expires_at <= ? LIMIT 100)
    `, now)
  ]);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol === 'http:' && !local) {
      url.protocol = 'https:';
      return Response.redirect(url, 308);
    }
    if (env.ASSETS && (url.pathname === '/' || url.pathname === '/index.html')) {
      return env.ASSETS.fetch(request);
    }
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error('ParcelDesk API request failed', url.pathname.split('/').slice(0, 3).join('/'));
      return json({ error: 'The service is temporarily unavailable. Try again shortly.' }, 503);
    }
  },
  scheduled(_event, env, context) {
    context.waitUntil(prune(env.DB));
  }
};
