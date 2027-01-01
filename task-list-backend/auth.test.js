const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const test = require('node:test');
const { createAccessToken, createAuthMiddleware, registerPresenceRoutes, requireAdmin } = require('./auth');

const SECRET = 'test-secret-with-at-least-thirty-two-characters';

async function startServer(t, users = {}) {
  const User = {
    findById(id) {
      return {
        select() {
          return this;
        },
        populate() {
          return Promise.resolve(users[id] ?? null);
        }
      };
    }
  };
  const app = express();
  app.use('/api', createAuthMiddleware(User, SECRET));
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/api/auth/login', (_req, res) => res.status(400).json({ message: 'Email y clave son requeridos' }));
  app.get('/api/tasks/public/:userId', (_req, res) => res.json({ public: true }));
  app.get('/api/private', (req, res) => res.json({ userId: req.authUser._id }));
  app.get('/api/admin', requireAdmin, (_req, res) => res.json({ admin: true }));
  registerPresenceRoutes(app);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  return `http://127.0.0.1:${server.address().port}/api`;
}

test('private routes require a valid, non-expired bearer token', async t => {
  const baseUrl = await startServer(t, { viewer: { _id: 'viewer', role: 'viewer' } });
  const noToken = await fetch(`${baseUrl}/private`);
  assert.equal(noToken.status, 401);
  const heartbeatWithoutToken = await fetch(`${baseUrl}/auth/heartbeat`, { method: 'POST' });
  assert.equal(heartbeatWithoutToken.status, 401);

  const invalidToken = await fetch(`${baseUrl}/private`, {
    headers: { Authorization: 'Bearer invalid' }
  });
  assert.equal(invalidToken.status, 401);

  const expiredToken = jwt.sign({ sub: 'viewer' }, SECRET, {
    algorithm: 'HS256',
    expiresIn: -1
  });
  const expired = await fetch(`${baseUrl}/private`, {
    headers: { Authorization: `Bearer ${expiredToken}` }
  });
  assert.equal(expired.status, 401);
});

test('authorization uses the current database user, not client-supplied role headers', async t => {
  const baseUrl = await startServer(t, {
    viewer: { _id: 'viewer', role: 'viewer' },
    admin: { _id: 'admin', role: 'admin' }
  });
  const forgedAdminToken = jwt.sign({ sub: 'viewer', role: 'admin' }, SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h'
  });
  const headers = {
    Authorization: `Bearer ${forgedAdminToken}`,
    'x-user-role': 'admin'
  };
  const privateResponse = await fetch(`${baseUrl}/private`, { headers });
  assert.deepEqual(await privateResponse.json(), { userId: 'viewer' });

  const adminResponse = await fetch(`${baseUrl}/admin`, { headers });
  assert.equal(adminResponse.status, 403);

  const adminToken = createAccessToken('admin', SECRET, '1h');
  const actualAdminResponse = await fetch(`${baseUrl}/admin`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(actualAdminResponse.status, 200);
});

test('authenticated requests do not change the last login timestamp', async t => {
  const lastActiveAt = new Date('2026-01-01T00:00:00.000Z');
  const user = { _id: 'viewer', role: 'viewer', lastActiveAt };
  const baseUrl = await startServer(t, { viewer: user });
  const headers = { Authorization: `Bearer ${createAccessToken('viewer', SECRET, '1h')}` };

  assert.equal((await fetch(`${baseUrl}/private`, { headers })).status, 200);
  assert.equal((await fetch(`${baseUrl}/private`, { headers })).status, 200);
  assert.equal(user.lastActiveAt, lastActiveAt);
});

test('heartbeat sets the user online and updates last activity', async t => {
  const user = {
    _id: 'viewer',
    role: 'viewer',
    isOnline: false,
    lastActiveAt: new Date('2026-01-01T00:00:00.000Z'),
    async save() {}
  };
  const baseUrl = await startServer(t, { viewer: user });
  const headers = { Authorization: `Bearer ${createAccessToken('viewer', SECRET, '1h')}` };

  const response = await fetch(`${baseUrl}/auth/heartbeat`, { method: 'POST', headers });

  assert.equal(response.status, 204);
  assert.equal(user.isOnline, true);
  assert.ok(user.lastActiveAt.getTime() > Date.now() - 5_000);
});

test('logout sets the user offline without changing last activity', async t => {
  const lastActiveAt = new Date();
  const user = {
    _id: 'viewer',
    role: 'viewer',
    isOnline: true,
    lastActiveAt,
    async save() {}
  };
  const baseUrl = await startServer(t, { viewer: user });
  const headers = { Authorization: `Bearer ${createAccessToken('viewer', SECRET, '1h')}` };

  const response = await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers });

  assert.equal(response.status, 204);
  assert.equal(user.isOnline, false);
  assert.equal(user.lastActiveAt, lastActiveAt);
});

test('health and shared public task routes do not require a token', async t => {
  const baseUrl = await startServer(t);
  assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/tasks/public/sample-user`)).status, 200);
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(login.status, 400);
});
