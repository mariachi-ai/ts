import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { Auth0IdentityClient } from './identity-client';


let provider: LocalProvider;
let auth0: ReturnType<typeof make>;
const make = () => new Auth0IdentityClient({ domain: 'acme.us.auth0.com', clientId: 'c', clientSecret: 's', m2mClientId: 'm', m2mClientSecret: 's' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  auth0 = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => auth0.getUser(id)],
  [(id) => auth0.deleteUser(id)],
  [(id) => auth0.setPassword(id, 'a-long-password')],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
