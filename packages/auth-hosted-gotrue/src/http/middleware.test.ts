import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BaseController, bearerStrategy, createApiServer } from '@mariachi/api-facade';
import { withPersonalTenants } from '@mariachi/auth';
import { createCommunication } from '@mariachi/communication';
import { createContext } from '@mariachi/core';
import { registerAuthUserProcedures } from '../users/procedures';
import { MemoryAuthUserStore } from '../users/memory';
import { AuthUsers } from '../users/service';
import { deletedEvent, userEvent } from '../test/contract';
import { FakeIssuer } from '../test/fake-issuer';
import { createHostedAuthVerifier } from '../verifier';
import { authUsersMiddleware } from './middleware';

const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent };
const ctx = createContext({ logger: silent });
const issuer = new FakeIssuer();

class MeController extends BaseController {
  readonly prefix = 'me';
  init(): void {
    this.get('', { schema: { response: z.object({ userId: z.string().nullable(), tenantId: z.string().nullable() }) } }, async (c) => ({ userId: c.userId, tenantId: c.tenantId }));
    this.get('/public', { auth: false }, async () => ({ ok: true }));
  }
}

let store: MemoryAuthUserStore;
let api: ReturnType<typeof createApiServer>;
beforeAll(async () => {
  await issuer.start();
  const communication = createCommunication({}, { logger: silent });
  store = new MemoryAuthUserStore();
  registerAuthUserProcedures(communication, new AuthUsers(store));
  const verifier = withPersonalTenants(createHostedAuthVerifier({ issuer: issuer.issuer, audience: issuer.tenant }), { namespace: 'main' });
  api = createApiServer({ name: 'mw-test', logger: silent, prefix: '/api' })
    .withAuthStrategy('session', bearerStrategy(verifier))
    .withAuth('session')
    .withMiddleware(authUsersMiddleware(communication, { issuer: issuer.issuer }))
    .registerController(new MeController(communication));
});
afterAll(() => issuer.stop());

const get = async (token?: string, url = '/api/me') => {
  const res = await api.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.statusCode, body: res.json<Record<string, any>>() };
};

describe('authUsersMiddleware', () => {
  it("makes the user's row the first time their token is seen, once", async () => {
    const token = await issuer.token({ email: 'grace@example.com', phone: '' }, { sub: 'user-grace' });
    expect(await store.get(ctx, 'user-grace')).toBeNull();
    const first = await get(token);
    expect(first).toEqual({ status: 200, body: { userId: 'user-grace', tenantId: 'user.main.user-grace' } });
    const row = await store.get(ctx, 'user-grace');
    expect(row).toMatchObject({ id: 'user-grace', email: 'grace@example.com', phone: null, emailVerified: false });
    await get(token);
    expect((await store.get(ctx, 'user-grace'))?.createdAt).toEqual(row?.createdAt);
  });

  it('refuses a deleted or banned user whose token has not expired', async () => {
    const deleted = await issuer.token({}, { sub: 'user-gone' });
    expect((await get(deleted)).status).toBe(200);
    await store.apply(ctx, 'msg-del', { kind: 'delete', id: 'user-gone', occurredAt: new Date() });
    expect(await get(deleted)).toMatchObject({ status: 401, body: { error: { code: 'auth/user-deleted' } } });

    const { toChange } = await import('../users/types');
    await store.apply(ctx, 'msg-ban', toChange(userEvent('user.updated', 'user-banned', '2026-12-01T10:00:00.000Z', { banned_until: new Date(Date.now() + 3_600_000).toISOString() })));
    expect(await get(await issuer.token({}, { sub: 'user-banned' }))).toMatchObject({ status: 401, body: { error: { code: 'auth/user-banned' } } });
    // Deleted before ever signing in: still refused, and no row is made from the token
    await store.apply(ctx, 'msg-del-2', toChange(deletedEvent('user-never')));
    expect((await get(await issuer.token({}, { sub: 'user-never' }))).status).toBe(401);
  });

  it('does nothing on a public route or for an invalid token', async () => {
    expect(await get(undefined, '/api/me/public')).toEqual({ status: 200, body: { ok: true } });
    expect((await get('not-a-token')).status).toBe(401);
  });
});
