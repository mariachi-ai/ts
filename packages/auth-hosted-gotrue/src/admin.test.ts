import { inspect } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createContext } from '@mariachi/core';
import { HostedAuthAdmin } from './admin';
import { FakeIssuer } from './test/fake-issuer';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const ctx = createContext({ logger: silent });
const SERVER_KEY = 'sk_admin_0123456789abcdef';
const issuer = new FakeIssuer();
const serviceUser = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  aud: 'tn_test',
  role: 'authenticated',
  email: `${id}@example.com`,
  phone: '',
  email_confirmed_at: '2026-12-01T10:00:00Z',
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
  user_metadata: { name: 'Ada' },
  app_metadata: { provider: 'email' },
  identities: [],
  ...extra,
});

let admin: HostedAuthAdmin;
let reply: { status: number; body: unknown; headers?: Record<string, string> };
beforeAll(async () => {
  await issuer.start();
  admin = new HostedAuthAdmin({ issuer: issuer.issuer, serverKey: SERVER_KEY });
});
afterAll(() => issuer.stop());
beforeEach(() => {
  issuer.requests.length = 0;
  reply = { status: 200, body: {} };
  issuer.handler = (_req, res) => {
    res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
    res.end(JSON.stringify(reply.body));
  };
});

const last = () => {
  const r = issuer.requests[issuer.requests.length - 1];
  return { ...r, path: r.url.replace(`/t/${issuer.tenant}`, ''), json: r.body.length ? JSON.parse(r.body.toString()) : undefined };
};

describe('HostedAuthAdmin', () => {
  it('sends the server key as a bearer token, under the issuer', async () => {
    reply.body = serviceUser('u1');
    await admin.getUser(ctx, 'u1');
    expect(last()).toMatchObject({ method: 'GET', path: '/admin/users/u1' });
    expect(last().headers.authorization).toBe(`Bearer ${SERVER_KEY}`);
  });

  it('sends the server key, JSON headers and nothing else of its own by default', async () => {
    const ctxOfRequest = { ...ctx, request: { ip: '203.0.113.9', headers: { host: 'app.example.com', cookie: 'sb=1', 'x-forwarded-for': '6.6.6.6' } } };
    for (const visitorHostHeader of [undefined, 'X-Forwarded-Host']) {
      await new HostedAuthAdmin({ issuer: issuer.issuer, serverKey: SERVER_KEY, visitorHostHeader }).updateUser(ctxOfRequest, 'u1', {}).catch(() => {});
      const names = Object.keys(last().headers).filter((name) => !['host', 'connection', 'content-length', 'accept-encoding', 'accept-language', 'sec-fetch-mode', 'user-agent'].includes(name));
      expect(names.sort()).toEqual(['accept', 'authorization', 'content-type']);
    }
  });

  it("sends the request's host in the app's own header, when the call is made for a request", async () => {
    reply.body = serviceUser('u1');
    const own = new HostedAuthAdmin({ issuer: issuer.issuer, serverKey: SERVER_KEY, visitorHostHeader: 'X-Auth-Proxy-Host', trustedProxies: ['10.0.0.0/8'] });
    const hostFor = async (request?: { ip: string; headers: Record<string, string> }) => {
      const callCtx = { ...ctx, ...(request && { request }) };
      await own.getUser(callCtx, 'u1');
      expect(last().headers.authorization).toBe(`Bearer ${SERVER_KEY}`);
      expect(last().headers['x-forwarded-host']).toBeUndefined();
      expect(last().headers['x-auth-proxy-client-ip']).toBeUndefined();
      return last().headers['x-auth-proxy-host'];
    };
    expect(await hostFor({ ip: '203.0.113.9', headers: { host: 'app.example.com', 'x-auth-proxy-host': 'evil.example.com' } })).toBe('app.example.com');
    expect(await hostFor({ ip: '10.0.0.5', headers: { host: 'internal:3000', 'x-forwarded-host': 'app.example.com' } })).toBe('app.example.com');
    expect(await hostFor({ ip: '203.0.113.9', headers: { host: 'app.example.com', 'x-forwarded-host': 'evil.example.com' } })).toBeUndefined();
    // A job has no visitor
    expect(await hostFor()).toBeUndefined();
    for (const name of ['Authorization', 'Host', 'bad name']) {
      expect(() => new HostedAuthAdmin({ issuer: issuer.issuer, serverKey: SERVER_KEY, visitorHostHeader: name }), name).toThrow(/visitorHostHeader/);
    }
  });

  it('never follows a redirect, and takes the key over https only', async () => {
    const elsewhere = await new FakeIssuer().start();
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        reply = { status, body: {}, headers: { location: `${elsewhere.issuer.replace('127.0.0.1', 'localhost')}/collect` } };
        await expect(admin.getUser(ctx, 'u1')).rejects.toMatchObject({ code: 'hosted-auth/upstream-unavailable' });
        await expect(admin.inviteUser(ctx, { email: 'a@example.com' })).rejects.toMatchObject({ code: 'hosted-auth/upstream-unavailable' });
      }
      expect(issuer.requests).toHaveLength(10);
      expect(elsewhere.requests).toHaveLength(0);
    } finally {
      await elsewhere.stop();
    }
    expect(() => new HostedAuthAdmin({ issuer: 'http://auth.example.com/t/x', serverKey: SERVER_KEY })).toThrow(/https/);
  });

  it('lists a page of users with the total the service reports', async () => {
    reply = { status: 200, body: { users: [serviceUser('u1'), serviceUser('u2')], aud: 'tn_test' }, headers: { 'x-total-count': '7' } };
    const page = await admin.listUsers(ctx, { page: 2, perPage: 2 });
    expect(last().path).toBe('/admin/users?page=2&per_page=2');
    expect(page).toMatchObject({ total: 7, page: 2, perPage: 2 });
    expect(page.users.map((u) => u.id)).toEqual(['u1', 'u2']);
    expect(page.users[0]).toMatchObject({ email: 'u1@example.com', phone: null, emailConfirmedAt: new Date('2026-12-01T10:00:00Z'), userMetadata: { name: 'Ada' } });
  });

  it('updates, deletes, invites and generates links with the service field names', async () => {
    reply.body = serviceUser('u1', { app_metadata: { plan: 'pro' } });
    expect((await admin.updateUser(ctx, 'u1', { appMetadata: { plan: 'pro' }, banDuration: '24h', emailConfirm: true })).appMetadata).toEqual({ plan: 'pro' });
    expect(last()).toMatchObject({ method: 'PUT', path: '/admin/users/u1', json: { app_metadata: { plan: 'pro' }, ban_duration: '24h', email_confirm: true } });

    reply.body = {};
    await admin.deleteUser(ctx, 'u1', { soft: true });
    expect(last()).toMatchObject({ method: 'DELETE', path: '/admin/users/u1', json: { should_soft_delete: true } });

    reply.body = serviceUser('u2');
    expect((await admin.inviteUser(ctx, { email: 'u2@example.com', data: { team: 'a' }, redirectTo: 'https://app.example.com/welcome' })).id).toBe('u2');
    expect(last()).toMatchObject({ method: 'POST', path: `/invite?redirect_to=${encodeURIComponent('https://app.example.com/welcome')}`, json: { email: 'u2@example.com', data: { team: 'a' } } });

    reply.body = { ...serviceUser('u3'), action_link: 'https://app.example.com/auth/v1/verify?token=t', email_otp: '123456', hashed_token: 'h', verification_type: 'magiclink', redirect_to: 'https://app.example.com' };
    const link = await admin.generateLink(ctx, { type: 'magiclink', email: 'u3@example.com', redirectTo: 'https://app.example.com' });
    expect(link).toMatchObject({ actionLink: 'https://app.example.com/auth/v1/verify?token=t', emailOtp: '123456', verificationType: 'magiclink', user: { id: 'u3' } });
    expect(last()).toMatchObject({ method: 'POST', path: '/admin/generate_link', json: { type: 'magiclink', email: 'u3@example.com', redirect_to: 'https://app.example.com' } });
  });

  it("turns the service's errors into HostedAuthErrors with stable codes", async () => {
    const cases: Array<[number, Record<string, unknown>, string, number]> = [
      [404, { code: 404, error_code: 'user_not_found', msg: 'User not found' }, 'hosted-auth/user-not-found', 404],
      [422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' }, 'hosted-auth/user-exists', 409],
      [400, { code: 400, error_code: 'validation_failed', msg: 'Unable to validate email address' }, 'hosted-auth/invalid-input', 400],
      [401, { code: 401, error_code: 'no_authorization', msg: 'no' }, 'hosted-auth/server-key-refused', 500],
      [429, { code: 429, error_code: 'over_request_rate_limit', msg: 'slow down' }, 'hosted-auth/rate-limited', 503],
      [500, { code: 500, error_code: 'unexpected_failure', msg: 'boom' }, 'hosted-auth/upstream-failed', 502],
    ];
    for (const [status, body, code, statusCode] of cases) {
      reply = { status, body };
      const error = (await admin.getUser(ctx, 'u1').catch((e: unknown) => e)) as Record<string, any>;
      expect(error, code).toMatchObject({ code, statusCode, metadata: { status } });
      expect(JSON.stringify({ message: error.message, metadata: error.metadata })).not.toContain(SERVER_KEY);
    }
  });

  it('fails with upstream-unavailable when the service cannot be reached', async () => {
    const down = new HostedAuthAdmin({ issuer: 'http://127.0.0.1:1/t/x', serverKey: SERVER_KEY });
    await expect(down.getUser(ctx, 'u1')).rejects.toMatchObject({ code: 'hosted-auth/upstream-unavailable', statusCode: 502 });
  });

  it('never shows the server key when logged or serialised', () => {
    expect(JSON.stringify({ admin })).not.toContain(SERVER_KEY);
    expect(inspect(admin)).not.toContain(SERVER_KEY);
    expect(String(JSON.stringify(admin))).toContain('[HostedAuthAdmin]');
    expect(() => new HostedAuthAdmin({ issuer: issuer.issuer, serverKey: `${SERVER_KEY}\nx` })).toThrow(/^(?!.*sk_admin).*serverKey/);
  });
});
