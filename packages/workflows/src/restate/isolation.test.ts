import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('Restate isolation guard (Spec §2)', () => {
  it('ensures no file outside src/restate/ imports or references @restatedev/*', () => {
    const srcDir = path.resolve(__dirname, '..');
    const restateDir = path.resolve(srcDir, 'restate');
    const files = walkTsFiles(srcDir).filter((f) => !f.startsWith(restateDir + path.sep));

    const offenders: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (/@restatedev\//.test(content)) {
        offenders.push(path.relative(srcDir, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
