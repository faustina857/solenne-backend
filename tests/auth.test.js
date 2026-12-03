const express = require('express');
const request = require('supertest');
const { describe, it, expect } = require('@jest/globals');
const app = require('../src/app');
const errorHandler = require('../src/middleware/errorHandler');
const User = require('../src/modules/users/user.model');
const { API, PASSWORD, useTestDb, createUser, waitForEmail } = require('./helpers');

const NEW_PASSWORD = 'NewPassw0rd!x';

useTestDb();

describe('register and verify email', () => {
  it('logs the user in with an HttpOnly cookie and never returns the password or token', async () => {
    const res = await request(app)
      .post(`${API}/auth/register`)
      .send({ name: 'Ada Obi', email: 'ada@example.com', password: PASSWORD });

    expect(res.status).toBe(201);
    expect(res.headers['set-cookie'][0]).toMatch(/^solenne_token=.+HttpOnly/);
    expect(JSON.stringify(res.body)).not.toMatch(/"password"|"token"/);
  });

  it('answers 409 EMAIL_EXISTS, even when two sign-ups race', async () => {
    const body = { name: 'Ada Obi', email: 'ada@example.com', password: PASSWORD };
    const results = await Promise.all([
      request(app).post(`${API}/auth/register`).send(body),
      request(app).post(`${API}/auth/register`).send(body),
    ]);

    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await User.countDocuments({ email: 'ada@example.com' })).toBe(1);
  });

  it('verifies the email with the emailed code and rejects a wrong code', async () => {
    const { agent, email } = await createUser({ verified: false });
    const mail = await waitForEmail('Your Solenne verification code');
    const [, code] = mail.htmlContent.match(/>(\d{6})</);
    const wrongCode = code === '000000' ? '111111' : '000000';

    const bad = await agent.post(`${API}/auth/verify-email`).send({ code: wrongCode });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_CODE');

    const good = await agent.post(`${API}/auth/verify-email`).send({ code });
    expect(good.status).toBe(200);
    expect((await User.findOne({ email })).emailVerified).toBe(true);
  });
});

describe('login and access', () => {
  it('gives the same answer for a wrong password and an unknown email', async () => {
    const { email } = await createUser();
    const wrongPassword = await request(app)
      .post(`${API}/auth/login`)
      .send({ email, password: 'wrong-password-1' });
    const unknownEmail = await request(app)
      .post(`${API}/auth/login`)
      .send({ email: 'nobody@example.com', password: 'wrong-password-1' });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.code).toBe('INVALID_CREDENTIALS');
    expect(unknownEmail.body).toEqual(wrongPassword.body);
  });

  it('rejects a request with no cookie', async () => {
    const res = await request(app).get(`${API}/users/me`);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('keeps customers out of admin routes', async () => {
    const { agent } = await createUser();
    const res = await agent.get(`${API}/admin/dashboard`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('blocks a deactivated account on its next request', async () => {
    const { agent, email } = await createUser();
    await User.updateOne({ email }, { $set: { isActive: false } });
    const res = await agent.get(`${API}/users/me`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_DISABLED');
  });

  it('logs out older sessions when the password changes, but a new login works', async () => {
    const { agent: first, email } = await createUser();
    const second = request.agent(app);
    await second.post(`${API}/auth/login`).send({ email, password: PASSWORD }).expect(200);

    await first
      .post(`${API}/auth/change-password`)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
      .expect(200);

    const oldSession = await second.get(`${API}/users/me`);
    expect(oldSession.status).toBe(401);
    expect(oldSession.body.code).toBe('SESSION_EXPIRED');

    // Logging in right after the change must work, even within the same second.
    const fresh = request.agent(app);
    await fresh.post(`${API}/auth/login`).send({ email, password: NEW_PASSWORD }).expect(200);
    expect((await fresh.get(`${API}/users/me`)).status).toBe(200);
  });
});

describe('rate limiting', () => {
  it('answers 429 RATE_LIMITED in the standard error format with Retry-After', async () => {
    // The suite replaces the limiter with a pass-through, so load the real one here.
    const { createRateLimiter } = jest.requireActual('../src/middleware/rateLimit');
    const limitedApp = express();
    limitedApp.use(createRateLimiter({ windowMs: 60 * 1000, limit: 2 }));
    limitedApp.get('/', (req, res) => res.json({ ok: true }));
    limitedApp.use(errorHandler);

    await request(limitedApp).get('/').expect(200);
    await request(limitedApp).get('/').expect(200);
    const blocked = await request(limitedApp).get('/');

    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ success: false, code: 'RATE_LIMITED' });
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('counts only failed requests when skipSuccessfulRequests is on', async () => {
    const { createRateLimiter } = jest.requireActual('../src/middleware/rateLimit');
    const limitedApp = express();
    limitedApp.use(
      createRateLimiter({ windowMs: 60 * 1000, limit: 2, skipSuccessfulRequests: true }),
    );
    limitedApp.get('/', (req, res) => res.status(req.query.fail ? 401 : 200).json({}));
    limitedApp.use(errorHandler);

    // Three successes in a row would exceed a limit of 2 if they were counted.
    await request(limitedApp).get('/').expect(200);
    await request(limitedApp).get('/').expect(200);
    await request(limitedApp).get('/').expect(200);

    await request(limitedApp).get('/?fail=1').expect(401);
    await request(limitedApp).get('/?fail=1').expect(401);
    const blocked = await request(limitedApp).get('/?fail=1');

    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
  });
});