/** A cookie name (RFC 6265), or a prefix ending in `*`. */
export function isCookiePattern(value: string): boolean {
  return /^[!#$%&'+.^_`|~0-9A-Za-z-]+\*?$/.test(value);
}

/** The cookies of a `Cookie` header that `patterns` name, as a `Cookie` header; undefined when none is left. */
export function pickCookies(header: string, patterns: readonly string[]): string | undefined {
  const kept = header
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => {
      const name = pair.split('=')[0].trim();
      return patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern));
    });
  return kept.length > 0 ? kept.join('; ') : undefined;
}
