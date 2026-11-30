import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localRateLimiter, openDatabase } from '../scripts/sqlite.js';
import worker, { prune } from '../src/worker.js';
import { token } from '../src/security.js';

const origin = 'https://parcel-desk.example';

function setup(enabled = false) {
  const { binding: DB, raw } = openDatabase();
  const env = { DB, OPERATOR_KEY: enabled ? token() : undefined,
    TRAFFIC: localRateLimiter(120), ENTRY: localRateLimiter(8) };
  function browser() {
    let cookie;
    return {
      get cookie() { return cookie; },
      async request(path, options = {}) {
        const headers = new Headers(options.headers);
        if (cookie) headers.set('Cookie', cookie);
        if (options.body !== undefined) {
          if (!headers.has('Origin')) headers.set('Origin', origin);
          if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
        }
        const response = await worker.fetch(new Request(`${origin}/api/${path}`, {
          headers, method: options.body === undefined ? 'GET' : 'POST',
          body: options.body === undefined ? undefined : JSON.stringify(options.body)
        }), env);
        const setCookie = response.headers.get('Set-Cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        return { status: response.status, data: await response.json(), headers: response.headers };
      }
    };
  }
  return { env, raw, browser };
}

test('private demos enforce roles and ownership and record handovers once', async () => {
  const { browser } = setup();
  const customer = browser();
  const visitor = browser();
  assert.equal((await customer.request('health')).status, 200);
  assert.equal((await customer.request('parcels', { body: {} })).status, 401);
  const demo = await customer.request('demo', { body: {} });
  assert.equal(demo.status, 201);
  assert.match(demo.headers.get('Set-Cookie'), /^__Host-parcel_desk=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  assert.equal(demo.headers.get('Cache-Control'), 'no-store');
  assert.equal((await visitor.request('demo', { body: {} })).status, 201);

  const original = (await customer.request('workspace')).data;
  const ready = original.parcels.find(parcel => parcel.status === 'ready');
  const { id } = ready;
  assert.equal(original.profile.role, 'customer');
  assert.equal(original.parcels.length, 3);
  assert.equal((await customer.request(`parcels/${id}/collect`, { body: {} })).status, 403);
  assert.equal((await visitor.request(`parcels/${id}/request`, { body: {} })).status, 404);
  assert.equal((await visitor.request('track', { body: { code: id } })).status, 404);
  assert.equal((await customer.request(`parcels/${id}/request`, { body: {}, headers: { Origin: 'https://example.net' } })).status, 403);
  assert.equal((await customer.request(`parcels/${id}/request`, { body: {} })).status, 200);
  assert.equal((await customer.request(`parcels/${id}/request`, { body: {} })).status, 200);
  const publicView = (await customer.request('track', { body: { code: id } })).data.parcel;
  assert.deepEqual(Object.keys(publicView).sort(), ['arrived_at', 'collected_at', 'courier', 'status', 'tracking']);
  assert.equal(publicView.status, 'requested');

  const oldCookie = customer.cookie;
  assert.equal((await customer.request('demo/switch', { body: {} })).status, 200);
  assert.notEqual(customer.cookie, oldCookie);
  assert.equal((await browser().request('workspace', { headers: { Cookie: oldCookie } })).data.profile, null);
  const staff = (await customer.request('workspace')).data;
  assert.equal(staff.profile.role, 'staff');
  assert.equal(staff.parcels.length, 4);
  const add = { recipient: original.profile.id, tracking: 'EX-1008', courier: 'City-Link' };
  assert.equal((await customer.request('parcels', { body: add })).status, 201);
  assert.equal((await customer.request('parcels', { body: add })).status, 409);
  assert.equal((await customer.request('parcels', { body: { ...add, recipient: 'PD-000000000000' } })).status, 404);
  const collected = await Promise.all([1, 2].map(() =>
    customer.request(`parcels/${id}/collect`, { body: {} })));
  assert.deepEqual(collected.map(result => result.status), [200, 200]);
  assert.equal((await customer.request('demo/switch', { body: {} })).status, 200);
  const after = (await customer.request('workspace')).data;
  assert.equal(after.profile.points, original.profile.points + 20);
  assert.equal(after.parcels.find(parcel => parcel.id === id).fee_cents, 100);
  assert.ok(after.parcels.find(parcel => parcel.id === id).collected_at);
  const other = (await visitor.request('workspace')).data;
  assert.equal(other.profile.points, original.profile.points);
  assert.equal(other.parcels.find(parcel => parcel.tracking === ready.tracking).status, 'ready');
});

test('reward redemption is atomic, retry-safe, and prevents stale inventory edits', async () => {
  const { browser } = setup();
  const client = browser();
  await client.request('demo', { body: {} });
  const initial = (await client.request('workspace')).data;
  const reward = initial.rewards[1];
  const requestId = crypto.randomUUID();
  const route = `rewards/${reward.id}/redeem`;
  assert.equal((await client.request(route, { body: { requestId, cost: reward.cost - 1 } })).status, 409);
  const outcomes = await Promise.all([
    client.request(route, { body: { requestId, cost: reward.cost } }),
    client.request(route, { body: { requestId, cost: reward.cost } }),
    client.request(route, { body: { requestId: crypto.randomUUID(), cost: reward.cost } })
  ]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 201, 409]);
  const current = (await client.request('workspace')).data;
  assert.equal(current.profile.points, initial.profile.points - reward.cost);
  assert.equal(current.rewards[1].stock, reward.stock - 1);
  assert.equal(current.redemptions.length, 1);
  await client.request('demo/switch', { body: {} });
  const editPath = `rewards/${reward.id}/edit`;
  assert.equal((await client.request(editPath, { body: reward })).status, 409);
  assert.equal((await client.request(editPath, { body: { ...current.rewards[1], stock: 0 } })).status, 200);
  await client.request('demo/switch', { body: {} });
  const available = (await client.request('workspace')).data.rewards[1];
  assert.equal(available.stock, 0);
});

test('live accounts use hashed generated keys and cannot use demo role switching', async () => {
  const { browser, env, raw } = setup(true);
  const customer = browser();
  const staff = browser();
  const registration = await customer.request('register', { body: { name: 'Site Member' } });
  assert.equal(registration.status, 201);
  assert.match(registration.data.key, /^[a-f0-9]{64}$/);
  assert.notEqual(raw.prepare("SELECT key_hash FROM customers WHERE workspace_id = 'live'").get().key_hash,
    registration.data.key);
  const initial = (await customer.request('workspace')).data;
  assert.equal(initial.profile.demo, false);
  const logout = await customer.request('sign-out', { body: {} });
  assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await customer.request('workspace')).data.profile, null);
  assert.equal((await customer.request('sign-in', { body: { key: registration.data.key } })).status, 200);
  assert.equal((await customer.request('demo/switch', { body: {} })).status, 403);
  assert.equal((await staff.request('sign-in', { body: { key: env.OPERATOR_KEY } })).status, 200);
  assert.equal((await staff.request('workspace')).data.profile.role, 'staff');
  const add = await staff.request('parcels', { body: { recipient: initial.profile.id, tracking: 'EX-1120', courier: 'DHL' } });
  assert.equal(add.status, 201);
  assert.equal((await browser().request('track', { body: { code: add.data.id } })).status, 200);
  assert.equal((await customer.request('workspace')).data.parcels.length, 1);
});

test('demo-only mode, expiry, request bounds, and rate limits are enforced', async () => {
  const { browser, env, raw } = setup();
  const cleartext = await worker.fetch(new Request('http://parcel-desk.example/api/demo', { method: 'POST' }), env);
  assert.equal(cleartext.status, 308);
  assert.equal(cleartext.headers.get('Location'), `${origin}/api/demo`);
  const client = browser();
  assert.equal((await client.request('register', { body: { name: 'Site Member' } })).status, 403);
  assert.equal((await client.request('demo', { body: { text: 'a'.repeat(2048) } })).status, 413);
  assert.equal((await client.request('demo', { body: {}, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await client.request('demo', { body: {} })).status, 201);
  raw.prepare("UPDATE workspaces SET expires_at = 1 WHERE id <> 'live'").run();
  assert.equal((await client.request('workspace')).data.profile, null);
  await prune(env.DB);
  assert.equal(raw.prepare('SELECT COUNT(*) AS remaining FROM parcels').get().remaining, 0);
  for (let remaining = 0; remaining < 6; remaining += 1) {
    assert.equal((await client.request('sign-in', { body: {} })).status, 401);
  }
  assert.equal((await client.request('demo', { body: {} })).status, 429);
});
