import { ValidationError } from './errors';

/**
 * An id as one segment of a request's path: `/users/${pathSegment(id)}`. It's percent-encoded, and an empty id, `.`
 * and `..` are refused with a `ValidationError`. Use it for every value that goes into a path, one already checked
 * included: `pnpm lint:conventions` fails on a path built without it.
 */
export function pathSegment(value: string | number): string {
  const text = typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? String(value) : '';
  if (text === '' || text === '.' || text === '..') {
    const message = text === '' ? 'An id is required' : 'An id can\'t be "." or ".."';
    throw new ValidationError(message, [{ path: ['id'], message, code: 'custom' }]);
  }
  return encodeURIComponent(text);
}
