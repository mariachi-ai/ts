import { AIError } from '@mariachi/core';

/**
 * Wraps an adapter's `fetch` so a redirect is an error (`ai/redirected`), never followed. A provider's
 * key rides in a header that fetch keeps on a redirect to another origin (`x-api-key`, `x-goog-api-key`),
 * so following one would send the key, and the prompt, wherever it points. Point `baseURL` at the
 * address the redirect names instead.
 */
export function refusingRedirects(inner: typeof globalThis.fetch, provider: string): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await inner(input, { ...init, redirect: 'manual' });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new AIError('ai/redirected', `${provider} answered with a redirect, which isn't followed: set baseURL to the address it points to`, {
        provider,
        status: response.status,
      });
    }
    return response;
  };
}
