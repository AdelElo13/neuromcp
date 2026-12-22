import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * neuromcp-health-check wiki freshness.
 *
 * Consolidation appends to project pages (wiki/projects/<name>.md) and never
 * rewrites wiki/index.md. The check used to measure only index.md's age, so a
 * working pipeline reported "Wiki index 32d stale — consolidation pipeline
 * likely broken" and the session started as DEGRADED. Freshness is now the
 * newest page anywhere in the wiki; index.md only has to exist.
 */
const HOOK = path.join(__dirname, '..', '..', 'templates', 'hooks', 'neuromcp-health-check.cjs');
const DAY_S = 86_400;

describe('neuromcp-health-check wiki freshness', () => {
  let home: string;
  let wiki: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'nmcp-health-wiki-'));
    wiki = path.join(home, '.neuromcp', 'wiki');
    fs.mkdirSync(path.join(wiki, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(home, '.neuromcp', 'memory.db'), '');
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  const age = (file: string, days: number) => {
    const t = Date.now() / 1000 - days * DAY_S;
    fs.utimesSync(file, t, t);
  };

  const write = (rel: string, days: number) => {
    const file = path.join(wiki, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '# page\n');
    age(file, days);
  };

  // An empty PATH keeps the `claude -p` probe out of the run.
  const run = () =>
    spawnSync(process.execPath, [HOOK], {
      input: '{"hook_event_name":"SessionStart"}',
      env: { HOME: home, PATH: '' },
      encoding: 'utf8',
      timeout: 15000,
    });

  it('is fresh when a project page was updated recently, however old index.md is', () => {
    write('index.md', 32);
    write('projects/demo.md', 0);
    const r = run();
    // Healthy runs print only the one-liner.
    expect(r.stdout).toMatch(/✅ healthy \(DB 0MB, wiki 0d, 0 queued\)/);
    expect(r.stdout).not.toMatch(/stale|not updated|pipeline likely broken|DEGRADED/);
    expect(r.status).toBe(0);
  });

  it('still fails when no page at all was updated for more than 14 days', () => {
    write('index.md', 40);
    write('projects/demo.md', 32);
    const r = run();
    expect(r.stdout).toMatch(/Wiki not updated for 32d \(newest: projects[\\/]demo\.md\) — consolidation pipeline likely broken/);
    expect(r.status).not.toBe(0);
  });

  it('ignores files in dot-directories such as the wiki git repo', () => {
    write('index.md', 20);
    write('.git/COMMIT_EDITMSG.md', 0);
    const r = run();
    expect(r.stdout).toMatch(/Wiki not updated for 20d \(newest: index\.md\)/);
  });

  it('fails when index.md is missing, even with fresh pages', () => {
    write('projects/demo.md', 0);
    const r = run();
    expect(r.stdout).toMatch(/Wiki index missing at/);
    expect(r.status).not.toBe(0);
  });

  it('counts only sessions the consolidator would still process', () => {
    write('index.md', 0);
    const sessions = path.join(home, '.neuromcp', 'raw', 'sessions');
    fs.mkdirSync(sessions, { recursive: true });
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    for (const name of ['done.md', 'open.md', 'given-up.md', 'changed.md', '2026-checkpoint.md']) {
      fs.writeFileSync(path.join(sessions, name), name);
    }
    fs.writeFileSync(path.join(home, '.neuromcp', 'consolidation-ledger.json'), JSON.stringify({
      processed: ['done.md', 'deleted-long-ago.md'],
      status: {
        'given-up.md': { state: 'incomplete', source: sha('given-up.md') },
        'changed.md': { state: 'incomplete', source: sha('older bytes') },
      },
    }));
    // open.md and changed.md; a processed log that no longer exists does not hide one of them.
    expect(run().stdout).toMatch(/2 queued\)/);
  });
});
