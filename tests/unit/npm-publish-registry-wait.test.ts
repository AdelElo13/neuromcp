import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The registry check after `npm publish` in npm-publish.yml.
 *
 * npm needs minutes before a new version is visible (1.0.0: ~2 min, 1.0.1:
 * ~4 min). The old check gave up after ~2 min of retries, so both successful
 * publishes were marked as failed runs. The check now polls until a deadline
 * (default 15 min). These tests run the exact block from the workflow in bash
 * against a fake `npm` with a short deadline.
 */
const workflow = readWorkflow();
const block = extractBlock(workflow);

function readWorkflow(): string {
  return fs.readFileSync(
    fileURLToPath(new URL('../../.github/workflows/npm-publish.yml', import.meta.url)),
    'utf8',
  );
}

function extractBlock(text: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.includes('# --- registry verification ---'));
  const end = lines.findIndex((l) => l.includes('# --- end registry verification ---'));
  if (start < 0 || end < start) throw new Error('registry verification block not found');
  // The block plus the `exit 1` that follows it, without the YAML indentation.
  return lines
    .slice(start, end + 2)
    .map((l) => l.replace(/^ {10}/, ''))
    .join('\n');
}

const VERSION = '9.9.9';
const GOOD = 'sha512-good';

describe('npm-publish registry verification', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nmcp-npm-wait-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Fake npm: invisible for the first `hiddenCalls` integrity lookups, then `integrity`. */
  const run = (hiddenCalls: number, integrity: string, deadline: number) => {
    const counter = path.join(dir, 'calls');
    fs.writeFileSync(counter, '0');
    fs.writeFileSync(
      path.join(dir, 'npm'),
      [
        '#!/usr/bin/env bash',
        `if [[ "$*" == *dist.integrity* ]]; then`,
        `  n=$(( $(cat "${counter}") + 1 )); echo "$n" > "${counter}"`,
        `  (( n > ${hiddenCalls} )) && echo "${integrity}"`,
        '  exit 0',
        'fi',
        `n=$(cat "${counter}")`,
        `(( n > ${hiddenCalls} )) && echo "${VERSION}"`,
        'exit 0',
      ].join('\n'),
    );
    fs.chmodSync(path.join(dir, 'npm'), 0o755);
    const script = `set -e\nversion=${VERSION}\nexpected=${GOOD}\nDIST_TAG=latest\n${block}\n`;
    return spawnSync('bash', ['-c', script], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        NPM_VERIFY_DEADLINE_SECONDS: String(deadline),
        NPM_VERIFY_INTERVAL_SECONDS: '0',
      },
      encoding: 'utf8',
      timeout: 20000,
    });
  };

  it('keeps waiting while the registry has not caught up, then succeeds', () => {
    const r = run(25, GOOD, 10);
    expect(r.stdout).toMatch(/Registry integrity and tag verified for neuromcp@9\.9\.9/);
    expect(r.status).toBe(0);
    expect(Number(fs.readFileSync(path.join(dir, 'calls'), 'utf8'))).toBe(26);
  });

  it('fails at once when the registry holds different bytes', () => {
    const r = run(0, 'sha512-other', 10);
    expect(r.stderr).toMatch(/does not match the tested archive/);
    expect(r.status).toBe(1);
    expect(Number(fs.readFileSync(path.join(dir, 'calls'), 'utf8'))).toBe(1);
  });

  it('fails after the deadline when the version never appears', () => {
    const r = run(1_000_000, GOOD, 1);
    expect(r.stderr).toMatch(/not verified within 1s/);
    expect(r.status).toBe(1);
  });

  it('defaults to a 15 minute deadline and a job timeout above it', () => {
    expect(block).toContain('NPM_VERIFY_DEADLINE_SECONDS:-900');
    const publishJob = workflow.slice(workflow.indexOf('\n  publish:'));
    const minutes = Number(/timeout-minutes:\s*(\d+)/.exec(publishJob)?.[1]);
    expect(minutes * 60).toBeGreaterThan(900);
  });
});
