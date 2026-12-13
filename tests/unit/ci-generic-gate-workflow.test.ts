import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Plan v4.1 §0.G: every CI run (forks included) runs the portable gate; it needs no secret. */
const ci = readFileSync(fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)), 'utf8');

describe('ci workflow — generic gate', () => {
  it('runs no-personal-defaults:portable unconditionally and without secrets', () => {
    const at = ci.search(/run: npm run no-personal-defaults:portable/);
    expect(at).toBeGreaterThan(-1);
    const step = ci.slice(ci.lastIndexOf('- name:', at), at + 60);
    expect(step).not.toMatch(/if:|continue-on-error|secrets\./);
    expect(ci).not.toMatch(/no-personal-defaults:full/);                                     // full needs the maintainer list: release only
  });
});
