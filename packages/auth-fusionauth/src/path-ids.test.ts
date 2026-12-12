import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFusionAuthIdentityClient } from './index';


let provider: LocalProvider;
let fusionauth: ReturnType<typeof make>;
const make = () => createFusionAuthIdentityClient({ serverUrl: provider.url, apiKey: 'k', applicationId: 'app', clientId: 'c', clientSecret: 's' });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  fusionauth = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => fusionauth.getUser(id)],
  [(id) => fusionauth.deleteUser(id)],
  [(id) => fusionauth.setPassword(id, 'a-long-password')],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});

describe('redirects', () => {
  it('fails a redirected token request, and sends nothing to where it points', async () => {
    const elsewhere = await localProvider(() => ({ json: { access_token: 't' } }));
    for (const location of [`${elsewhere.url}/moved`, '/moved']) {
      const moved = await localProvider(() => ({ status: 307, text: '', headers: { location } }));
      const client = createFusionAuthIdentityClient({ serverUrl: moved.url, apiKey: 'k', applicationId: 'app', clientId: 'c', clientSecret: 's' });
      await client.refresh('r').then(
        () => expect.unreachable('a redirect was taken as an answer'),
        (error) => expect(error).toMatchObject({ code: 'auth/identity-provider' }), // not a refused token: the user stays signed in
      );
      expect(moved.requests.map((r) => r.path)).toEqual(['/oauth2/token']);
      await moved.close();
    }
    expect(elsewhere.requests).toEqual([]);
    await elsewhere.close();
  });
});
