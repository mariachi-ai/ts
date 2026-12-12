import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BaseController, bearerStrategy, createApiServer } from '@mariachi/api-facade';
import { withPersonalTenants } from '@mariachi/auth';
import { createCommunication } from '@mariachi/communication';
import { loadConfig, resetConfig } from '@mariachi/config';
import { createContext } from '@mariachi/core';
import { signStandardWebhook } from '@mariachi/webhooks/verify';
import { AuthUsers, createHostedAuthVerifier, HostedAuthAdmin, MemoryAuthUserStore, registerAuthUserProcedures, registerHostedAuthConfig, useHostedAuthConfig } from './index';
import { AuthEventsController, authUsersMiddleware, mountAuthProxy } from './http/index';
import { userEvent } from './test/contract';
import { FakeIssuer } from './test/fake-issuer';
import { send } from './test/http';

/** The wiring the docs show, end to end, from settings in the environment. */
const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const service = new FakeIssuer();
const eventsKey = randomBytes(32);

class MeController extends BaseController {
  readonly prefix = 'me';
  init(): void {
    this.get('', { schema: { response: z.object({ id: z.string(), email: z.string().nullable() }) } }, async (ctx) => {
      const user = await this.call<{ id: string; email: string | null }>(ctx, 'authUsers.get', { id: ctx.identity?.claims?.sub });
      return { id: user.id, email: user.email };
    });
  }
}

let base: string;
let api: ReturnType<typeof createApiServer>;
const store = new MemoryAuthUserStore();
beforeAll(async () => {
  await service.start();
  registerHostedAuthConfig();
  loadConfig({}, {
    env: {
      NODE_ENV: 'test',
      AUTH_ISSUER: service.issuer,
      AUTH_AUDIENCE: service.tenant,
      AUTH_SERVER_KEY: 'sk_test_0123456789abcdef',
      AUTH_SERVER_KEY_HEADER: 'X-App-Server-Key',
      AUTH_EVENTS_SECRET: `whsec_${eventsKey.toString('base64')}`,
    },
  });
  const auth = useHostedAuthConfig();
  const communication = createCommunication({}, { logger: silent });
  registerAuthUserProcedures(communication, new AuthUsers(store));
  const verifier = withPersonalTenants(createHostedAuthVerifier(auth), { namespace: 'main' });
  api = createApiServer({ name: 'app', logger: silent, prefix: '/api' })
    .withAuthStrategy('session', bearerStrategy(verifier))
    .withAuth('session')
    .withMiddleware(authUsersMiddleware(communication, auth))
    .registerController(new AuthEventsController(communication, auth))
    .registerController(new MeController(communication));
  mountAuthProxy(api, auth);
  base = await api.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await api.close();
  await service.stop();
  resetConfig();
});

describe('an app wired as the docs say', () => {
  it('signs in through /auth/v1, knows the user on its API, and hears their changes', async () => {
    const token = await service.token({ email: 'ada@example.com' }, { sub: 'user-ada' });
    service.handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 3600, refresh_token: 'r' }));
    };
    const signIn = await send(base, { method: 'POST', path: '/auth/v1/token?grant_type=password', headers: { host: 'app.example.com', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'ada@example.com', password: 'pw' }) });
    expect(service.requests[0].headers['x-app-server-key']).toBe('sk_test_0123456789abcdef');
    const { access_token } = JSON.parse(signIn.body);

    const me = await send(base, { path: '/api/me', headers: { host: 'app.example.com', authorization: `Bearer ${access_token}` } });
    expect(JSON.parse(me.body)).toEqual({ id: 'user-ada', email: 'ada@example.com' });

    const body = JSON.stringify({ ...userEvent('user.updated', 'user-ada', '2026-12-01T12:00:00.000Z', { email: 'ada@new.example.com' }), issuer: service.issuer });
    const timestamp = Math.floor(Date.now() / 1000);
    const signed = await send(base, {
      method: 'POST',
      path: '/auth/v1/events',
      headers: { host: 'app.example.com', 'content-type': 'application/json', 'webhook-id': 'msg_1', 'webhook-timestamp': String(timestamp), 'webhook-signature': signStandardWebhook(eventsKey, 'msg_1', timestamp, body) },
      body,
    });
    expect(signed.status).toBe(200);
    expect((await store.get(createContext({ logger: silent }), 'user-ada'))?.email).toBe('ada@new.example.com');
  });

  it('builds the admin client from the same settings', () => {
    expect(new HostedAuthAdmin(useHostedAuthConfig())).toBeInstanceOf(HostedAuthAdmin);
  });
});
