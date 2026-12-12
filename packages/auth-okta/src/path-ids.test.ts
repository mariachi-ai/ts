import { type LocalProvider, assertPathId, localProvider } from '@mariachi/integrations/testing';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { createOktaIdentityClient } from './index';


let provider: LocalProvider;
let okta: ReturnType<typeof make>;
const make = () => createOktaIdentityClient({ issuer: 'https://acme.okta.test/oauth2/default', clientId: 'c', clientSecret: 's', apiToken: 'a' }, { fetch: provider.fetch });
beforeAll(async () => {
  provider = await localProvider(() => ({ json: { access_token: 't', token_type: 'Bearer', expires_in: 3600 } }));
  okta = make();
});
afterAll(() => provider.close());

/** Each operation with the id that goes into its path, and what `a/b` becomes there. */
const operations: Array<[(id: string) => Promise<unknown>, string?]> = [
  [(id) => okta.getUser(id)],
  [(id) => okta.deleteUser(id)],
];

describe('ids in paths', () => {
  it.each(operations)('refuses an empty id, "." and "..", and keeps a slash inside the id (%#)', async (call, slash) => {
    await assertPathId(provider, call, slash);
  });
});
