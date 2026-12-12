import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true }); });
function run(fixtures: Record<string, string>, missingBaseline = false) {
  const root = mkdtempSync(join(tmpdir(), 'eval-runner-'));
  roots.push(root);
  const dir = join(root, 'fixtures'); mkdirSync(dir);
  const baseline = join(root, 'baseline.json'); if (!missingBaseline) writeFileSync(baseline, '[]\n');
  for (const [name, contents] of Object.entries(fixtures)) writeFileSync(join(dir, name), contents);
  const child = spawnSync(process.execPath, ['--import', 'tsx', 'eval/runner.ts', '--fixtures', dir,
    '--baseline', baseline, ...(missingBaseline ? [] : ['--update-baseline'])], { cwd: process.cwd(), encoding: 'utf8' });
  return { child, baseline: missingBaseline ? null : readFileSync(baseline, 'utf8') };
}
describe('eval runner fails closed', () => {
  it('empty discovery exits nonzero without replacing baseline', () => {
    const result = run({});
    expect(result.child.status).toBe(1);
    expect(result.child.stdout + result.child.stderr).toContain('No fixtures');
    expect(result.baseline).toBe('[]\n');
  });
  it('caught malformed fixture remains in the failure count and preserves baseline', () => {
    const result = run({ 'broken.json': '{broken' });
    expect(result.child.status).toBe(1);
    expect(result.child.stdout + result.child.stderr).toContain('2 error');
    expect(result.baseline).toBe('[]\n');
  });
  it('unmeasured quality cannot replace baseline', () => {
    const result = run({ 'empty.json': JSON.stringify({ memories: [], queries: [] }) });
    expect(result.child.status).toBe(1);
    expect(result.child.stdout + result.child.stderr).toContain('NOT_MEASURED');
    expect(result.baseline).toBe('[]\n');
  });
});

it('requires a baseline unless explicitly opted out', () => {
  const result = run({ 'valid.json': JSON.stringify({
    memories: [{ id: 'a', content: 'alpha' }, { id: 'b', content: 'alpha', is_tombstoned: true }],
    queries: [{ query: 'alpha', expected_ids: ['a'], excluded_ids: ['b'] }],
  }) }, true);
  expect(result.child.status).toBe(1);
  expect(result.child.stdout + result.child.stderr).toContain('Missing baseline file');
});
it('requires negative controls at run level', () => {
  const result = run({ 'positive.json': JSON.stringify({
    memories: [{ id: 'a', content: 'alpha' }], queries: [{ query: 'alpha', expected_ids: ['a'] }],
  }) });
  expect(result.child.status).toBe(1);
  expect(result.child.stdout + result.child.stderr).toContain('No exclusion controls');
  expect(result.baseline).toBe('[]\n');
});
