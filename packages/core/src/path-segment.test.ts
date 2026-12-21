import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { pathSegment } from './path-segment';

describe('pathSegment', () => {
  it.each(['', '.', '..'])('refuses %j', (value) => {
    expect(() => pathSegment(value)).toThrow(ValidationError);
    expect(() => pathSegment(value)).toThrow(expect.objectContaining({ code: 'validation/invalid-input', issues: [expect.objectContaining({ path: ['id'] })] }));
  });

  it('refuses what is not a string or a number', () => {
    for (const value of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, {}]) expect(() => pathSegment(value as string)).toThrow(ValidationError);
  });

  it.each(['user_123', 'auth0|5f7c8ec7c33c6c004bbafe82', 'ada@example.test', 'a/b', '../admin', '...', '.hidden', 'a..b', '%2e%2e', 'a?b#c', 'é 1', '..;', ' ', "it's (ok)!*~"])(
    'encodes %j as encodeURIComponent does, and it stays one segment',
    (value) => {
      expect(pathSegment(value)).toBe(encodeURIComponent(value));
      const path = new URL(`https://api.example.test/users/${pathSegment(value)}/roles`).pathname.split('/');
      expect(path).toHaveLength(4);
      expect(decodeURIComponent(path[2]!)).toBe(value);
    },
  );

  it('takes a number', () => {
    expect(pathSegment(0)).toBe('0');
    expect(pathSegment(85746065432)).toBe('85746065432');
  });
});
