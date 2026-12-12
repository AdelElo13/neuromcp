import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBenchmark } from '../../eval/benchmark.js';
import { generateReport } from '../../eval/report.js';
const dirs: string[] = [];
function fixture(data: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'eval-evidence-'));
  dirs.push(dir);
  const path = join(dir, 'fixture.json');
  writeFileSync(path, JSON.stringify(data));
  return path;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true }); });
describe('benchmark evidence, not vacuous success', () => {
  it('empty fixture has no measured quality or latency and cannot pass', async () => {
    const result = await runBenchmark(fixture({ memories: [], queries: [] }));
    expect(result.recall5).toBeNull();
    expect(result.hitRate).toBeNull();
    expect(result.searchP95Ms).toBeNull();
    expect(result.exclusionPassRate).toBeNull();
    expect(generateReport(result).passed).toBe(false);
    expect(generateReport(result).markdown).toContain('NOT_MEASURED');
  });
  it('exclusion-only query is not a successful positive retrieval', async () => {
    const result = await runBenchmark(fixture({
      memories: [{ id: 'gone', content: 'retired item', is_tombstoned: true }],
      queries: [{ query: 'retired item', expected_ids: [], excluded_ids: ['gone'] }],
    }));
    expect(result.recall5).toBeNull();
    expect(result.mrr).toBeNull();
    expect(result.hitRate).toBeNull();
    expect(result.queryResults[0]?.hit).toBeNull();
    expect(result.exclusionPassRate).toBe(1);
    expect(generateReport(result).passed).toBe(false);
  });
  it('rejects duplicate and unknown gold IDs before evaluation', async () => {
    for (const expected_ids of [['a', 'a'], ['unknown']]) {
      await expect(runBenchmark(fixture({
        memories: [{ id: 'a', content: 'alpha' }],
        queries: [{ query: 'alpha', expected_ids }],
      }))).rejects.toThrow(/fixture/i);
    }
  });
});

it('uses validity windows in actual search', async () => {
  const result = await runBenchmark(fixture({
    memories: [{ id: 'old', content: 'alpha project', valid_from: '2020-01-01', valid_to: '2021-01-01' },
      { id: 'new', content: 'alpha project', valid_from: '2021-01-01' }],
    queries: [{ query: 'alpha project', valid_at: '2020-06-01', expected_ids: ['old'], excluded_ids: ['new'] }],
  }));
  expect(result.queryResults[0]?.returnedIds).toEqual(['old']);
});
it('rejects queries without positive or negative assertions', async () => {
  await expect(runBenchmark(fixture({ memories: [], queries: [{ query: 'alpha', expected_ids: [] }] })))
    .rejects.toThrow(/fixture/i);
});
it('marks exclusions N/A locally without inventing success', async () => {
  const result = await runBenchmark(fixture({ memories: [{ id: 'a', content: 'alpha' }],
    queries: [{ query: 'alpha', expected_ids: ['a'] }] }));
  expect(result.exclusionPassRate).toBeNull();
  expect(generateReport(result).markdown).toContain('N/A');
  expect(generateReport(result).passed).toBe(true);
});
