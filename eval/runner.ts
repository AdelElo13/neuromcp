#!/usr/bin/env tsx
/**
 * Eval runner — runs all fixtures, generates reports, detects regressions.
 *
 * Usage:
 *   npx tsx eval/runner.ts                    # run all, compare to baseline
 *   npx tsx eval/runner.ts --update-baseline  # run all, save as new baseline
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { runBenchmark, type BenchmarkResult } from './benchmark.js';
import { summarizeLatencyRuns } from './latency.js';
import { generateReport, type Report } from './report.js';

const optionPath = (flag: string, fallback: string): string => {
  const i = process.argv.indexOf(flag);
  if (i < 0) return fallback;
  const value = process.argv[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
  return resolve(value);
};
const FIXTURES_DIR = optionPath('--fixtures', resolve(import.meta.dirname, 'fixtures'));
const BASELINE_PATH = optionPath('--baseline', resolve(import.meta.dirname, 'baseline.json'));
const REGRESSION_TOLERANCE = 0.05; // 5% drop = regression

interface BaselineEntry {
  fixture: string;
  recall5: number;
  recall10: number;
  mrr: number;
  hitRate: number;
  searchP95Ms: number;
}

interface RegressionWarning {
  fixture: string;
  metric: string;
  baseline: number;
  current: number;
  delta: number;
}

async function main(): Promise<void> {
  const updateBaseline = process.argv.includes('--update-baseline');

  // Discover fixtures
  const fixtureFiles = readdirSync(FIXTURES_DIR)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => resolve(FIXTURES_DIR, f));

  if (fixtureFiles.length === 0) {
    console.log('No fixtures found in', FIXTURES_DIR);
    process.exit(1);
  }

  console.log(`\n=== neuromcp Eval Runner ===`);
  console.log(`Fixtures: ${fixtureFiles.length}\n`);

  // Run all benchmarks
  const results: BenchmarkResult[] = [];
  const reports: Report[] = [];
  const errors: string[] = [];

  for (const fixturePath of fixtureFiles) {
    const name = basename(fixturePath, '.json');
    process.stdout.write(`  ${name}... `);

    try {
      const runs: BenchmarkResult[] = [];
      for (let i = 0; i < 30; i++) runs.push(await runBenchmark(fixturePath));
      const first = runs[0]!;
      const timing = summarizeLatencyRuns(runs.map(r => r.searchP95Ms ?? Number.NaN));
      process.stdout.write(`latency runs=${timing.n} p50=${timing.p50}ms p95=${timing.p95}ms ${timing.status} `);
      const result = { ...first, searchP95Ms: timing.p95 };
      if (timing.status !== 'PASS') errors.push(`Latency evidence: ${name}/${timing.status}`);
      if (runs.some(r => !generateReport(r).passed)) errors.push(`Repeated fixture failed: ${name}`);
      const report = generateReport(result);
      results.push(result);
      reports.push(report);
      console.log(report.passed ? 'PASS' : 'FAIL');
    } catch (err: unknown) {
      errors.push(name);
      console.log('ERROR:', err instanceof Error ? err.message : String(err));
    }
  }

  // Print reports
  console.log('\n' + '─'.repeat(60));
  for (const report of reports) {
    console.log('\n' + report.markdown);
  }

  if (!results.some(r => r.queryResults.some(q => q.excludedIds.length))) errors.push('No exclusion controls');
  if (!updateBaseline && !process.argv.includes('--no-baseline') && !existsSync(BASELINE_PATH)) errors.push('Missing baseline file');

  // Regression detection
  const regressions: RegressionWarning[] = [];

  if (existsSync(BASELINE_PATH) && !updateBaseline && !process.argv.includes('--no-baseline')) {
    const baseline: BaselineEntry[] = JSON.parse(readFileSync(BASELINE_PATH, 'utf-8'));
    const baselineMap = new Map(baseline.map(b => [b.fixture, b]));

    for (const result of results) {
      const base = baselineMap.get(result.fixture);
      if (!base) {
        errors.push(`Missing baseline: ${result.fixture}`);
        continue;
      }

      const checks: Array<{ metric: string; baseline: number; current: number | null; higherIsBetter: boolean }> = [
        { metric: 'recall5', baseline: base.recall5, current: result.recall5, higherIsBetter: true },
        { metric: 'recall10', baseline: base.recall10, current: result.recall10, higherIsBetter: true },
        { metric: 'mrr', baseline: base.mrr, current: result.mrr, higherIsBetter: true },
        { metric: 'hitRate', baseline: base.hitRate, current: result.hitRate, higherIsBetter: true },
        // Absolute 100ms latency target is enforced by report; millisecond ratios are noise.
      ];

      for (const check of checks) {
        if (check.current === null || !Number.isFinite(check.current) || !Number.isFinite(check.baseline)) {
          errors.push(`Unmeasured regression: ${result.fixture}/${check.metric}`);
          continue;
        }
        const delta = check.higherIsBetter
          ? (check.baseline - check.current) / Math.max(check.baseline, 0.001)
          : (check.current - check.baseline) / Math.max(check.baseline, 0.001);

        if (delta > REGRESSION_TOLERANCE) {
          regressions.push({
            fixture: result.fixture,
            metric: check.metric,
            baseline: check.baseline,
            current: check.current,
            delta,
          });
        }
      }
    }

    for (const base of baseline) {
      if (!results.some(r => r.fixture === base.fixture)) errors.push(`Missing fixture: ${base.fixture}`);
    }
    if (regressions.length > 0) {
      console.log('\n⚠️  REGRESSIONS DETECTED:');
      for (const r of regressions) {
        console.log(`  ${basename(r.fixture)}: ${r.metric} dropped ${(r.delta * 100).toFixed(1)}% (${r.baseline.toFixed(3)} → ${r.current.toFixed(3)})`);
      }
    } else {
      console.log('\n✓ No regressions detected');
    }
  }

  const allPassed = reports.length === fixtureFiles.length && errors.length === 0 && reports.every(r => r.passed);

  // Failed or incomplete evidence must never replace the baseline.
  if (updateBaseline && allPassed) {
    const newBaseline: BaselineEntry[] = results.map(r => ({
      fixture: r.fixture,
      recall5: r.recall5!,
      recall10: r.recall10!,
      mrr: r.mrr!,
      hitRate: r.hitRate!,
      searchP95Ms: r.searchP95Ms!,
    }));
    writeFileSync(BASELINE_PATH, JSON.stringify(newBaseline, null, 2));
    console.log(`\n✓ Baseline updated: ${BASELINE_PATH}`);
  }

  // Summary

  const hasRegressions = regressions.length > 0;
  for (const error of errors) process.stderr.write(`${error}\n`);
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Results: ${reports.filter(r => r.passed).length}/${fixtureFiles.length} passed; ${errors.length} error(s)`);

  if (!allPassed || hasRegressions) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
