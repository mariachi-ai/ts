import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeIssuer, unsafeToken } from './test/fake-issuer';
import { createHostedAuthVerifier } from './verifier';

const issuer = new FakeIssuer();
beforeAll(() => issuer.start());
afterAll(() => issuer.stop());

const verifier = (options: { jwksCooldownMs?: number } = {}) => createHostedAuthVerifier({ issuer: issuer.issuer, audience: issuer.tenant, jwksCooldownMs: options.jwksCooldownMs ?? 60_000 });
const now = () => Math.floor(Date.now() / 1000);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('HostedAuthVerifier', () => {
  it("accepts the issuer's ES256 token and maps it onto the identity", async () => {
    const identity = await verifier().verify(await issuer.token({ email: 'ada@example.com' }, { sub: 'user-42' }));
    expect(identity).toMatchObject({ userId: 'user-42', tenantId: '', sessionId: 'session-1', roles: ['authenticated'], identityType: 'session' });
    expect(identity.claims).toMatchObject({ iss: issuer.issuer, aud: issuer.tenant, email: 'ada@example.com', aal: 'aal1' });
  });

  it('refuses an HS256 token and a token with no signature (alg none), before reading any key', async () => {
    const v = verifier();
    const payload = { iss: issuer.issuer, aud: issuer.tenant, sub: 'user-1', exp: now() + 600 };
    const reads = issuer.jwksReads;
    await expect(v.verify(unsafeToken('HS256', payload))).rejects.toMatchObject({ code: 'auth/invalid-token', message: expect.stringContaining('ES256') });
    await expect(v.verify(unsafeToken('none', payload))).rejects.toMatchObject({ code: 'auth/invalid-token' });
    expect(issuer.jwksReads).toBe(reads);
  });

  it('refuses a token that names no key, and one that is not a JWT', async () => {
    const v = verifier();
    const token = await issuer.token();
    const [, payload, signature] = token.split('.');
    const noKid = `${Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url')}.${payload}.${signature}`;
    await expect(v.verify(noKid)).rejects.toMatchObject({ code: 'auth/invalid-token', message: expect.stringContaining('kid') });
    await expect(v.verify('not-a-token')).rejects.toMatchObject({ code: 'auth/invalid-token' });
  });

  it('reads the keys once more for an unknown kid, then refuses; no second read within the cooldown', async () => {
    const v = verifier({ jwksCooldownMs: 50 });
    await v.verify(await issuer.token());
    await pause(60);
    const reads = issuer.jwksReads;
    await expect(v.verify(await issuer.token({}, { kid: 'rogue', unpublished: true }))).rejects.toMatchObject({ code: 'auth/invalid-token' });
    expect(issuer.jwksReads).toBe(reads + 1);
    await expect(v.verify(await issuer.token({}, { kid: 'rogue-2', unpublished: true }))).rejects.toMatchObject({ code: 'auth/invalid-token' });
    expect(issuer.jwksReads).toBe(reads + 1);
  });

  it('refuses a token signed by an unpublished key that reuses a published kid', async () => {
    await expect(verifier().verify(await issuer.token({}, { kid: 'key-1', unpublished: true }))).rejects.toMatchObject({ code: 'auth/invalid-token' });
  });

  it('accepts a key the issuer has just published, after one read', async () => {
    const v = verifier({ jwksCooldownMs: 50 });
    await v.verify(await issuer.token());
    await pause(60);
    await issuer.addKey('key-2');
    const reads = issuer.jwksReads;
    await expect(v.verify(await issuer.token({}, { kid: 'key-2', sub: 'user-2' }))).resolves.toMatchObject({ userId: 'user-2' });
    expect(issuer.jwksReads).toBe(reads + 1);
  });

  it("refuses another issuer's or another app's token, and an expired or not-yet-valid one", async () => {
    const v = verifier();
    const other = createHostedAuthVerifier({ issuer: issuer.issuer, audience: 'tn_other' });
    await expect(other.verify(await issuer.token())).rejects.toMatchObject({ code: 'auth/invalid-token' });
    await expect(createHostedAuthVerifier({ issuer: `${issuer.issuer}x`, audience: issuer.tenant }).verify(await issuer.token())).rejects.toMatchObject({ code: 'auth/invalid-token' });
    await expect(v.verify(await issuer.token({ exp: now() - 60 }))).rejects.toMatchObject({ code: 'auth/invalid-token' });
    await expect(v.verify(await issuer.token({ nbf: now() + 600 }))).rejects.toMatchObject({ code: 'auth/invalid-token' });
  });

  it('wants an https issuer (http only on this machine) and an audience', () => {
    expect(() => createHostedAuthVerifier({ issuer: 'http://auth.example.com/t/x', audience: 'x' })).toThrow(/https/);
    expect(() => createHostedAuthVerifier({ issuer: 'https://auth.example.com/t/x', audience: '' })).toThrow(/audience/);
    expect(createHostedAuthVerifier({ issuer: 'https://auth.example.com/t/x/', audience: 'x' }).issuer).toBe('https://auth.example.com/t/x');
  });
});
