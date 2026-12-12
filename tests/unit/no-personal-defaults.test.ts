import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Plan v4.1 §0.G: the portable gate (every CI) and the full gate (external forbidden-token file outside the
 * repository). Synthetic roots only; no personal token is embedded here.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const GATE = path.join(REPO, 'scripts', 'no-personal-defaults.mjs');

describe('no-personal-defaults', () => {
  let base: string; let root: string; let outside: string;
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'npd-')));
    root = path.join(base, 'repo'); outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true }); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(root, 'src', 'clean.ts'), "export const dir = process.env.HOME + '/.acme';\n// e.g. /Users/user/work or /home/x/app\n");
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));
  // HOME points at a neutral placeholder so the runner's own home never matters inside the synthetic root.
  const run = (mode: string, env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [GATE, mode, '--root', root], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/home/user', ...env } });
  const tokens = (text: string, where = outside) => { const f = path.join(where, 'tokens.txt'); fs.writeFileSync(f, text); return f; };

  it('portable: neutral placeholders pass; a personal absolute home path in product code fails and is located', () => {
    expect(run('portable').status).toBe(0);
    const personal = ['', 'Users', 'jdoe', 'projects', 'acme', 'config.json'].join('/');   // built at runtime: this file stays clean
    fs.writeFileSync(path.join(root, 'src', 'bad.ts'), `const cfg = '${personal}';\n`);
    const r = run('portable');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL src\/bad\.ts:1:\d+ home-path \/Users\/jdoe/);
  });

  it("portable: the running user's own home directory is a finding, wherever it appears", () => {
    fs.writeFileSync(path.join(root, 'src', 'own.ts'), "const p = '/opt/hosts/someone-real/cache';\n");
    const r = spawnSync(process.execPath, [GATE, 'portable', '--root', root], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/opt/hosts/someone-real' } });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/own-home/);
  });

  it('full: fails closed when the token file is missing, empty, unreadable, relative or inside the repository', () => {
    expect(run('full').status).toBe(2);                                                     // env not set
    expect(run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: path.join(outside, 'nope.txt') }).status).toBe(2);
    expect(run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: tokens('# only a comment\n\n') }).status).toBe(2);
    expect(run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: 'tokens.txt' }).status).toBe(2);
    const inside = tokens('acmecorp\n', root);
    const r = run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: inside });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/outside the repository/);
    if (process.getuid && process.getuid() !== 0) {
      const locked = tokens('acmecorp\n'); fs.chmodSync(locked, 0o000);
      expect(run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: locked }).status).toBe(2);
      fs.chmodSync(locked, 0o600);
    }
  });

  it('full: a synthetic forbidden token in product code fails without printing the token; whole-word for names', () => {
    const file = tokens('# synthetic\nZorblax\n~/.zorb-tools\n47123\n');
    expect(run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: file }).status).toBe(0);
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), "const name = 'zorblax';  // a name\nconst ok = 'zorblaxian';\nconst p = '~/.zorb-tools/x';\nconst port = 47123;\n");
    const r = run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: file });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/src\/a\.ts:1:\d+ token token #1/);
    expect(r.stdout).not.toMatch(/src\/a\.ts:2:/);                                           // not inside a longer word
    expect(r.stdout).toMatch(/src\/a\.ts:3:\d+ token token #2/);
    expect(r.stdout).toMatch(/src\/a\.ts:4:\d+ token token #3/);
    expect(r.stdout + r.stderr).not.toMatch(/zorblax|zorb-tools|47123/i);                    // never published by the gate
  });

  it('the public tree ships no research-document exceptions: a diagnosis document is product and fails', () => {
    const file = tokens('Zorblax\n');
    fs.mkdirSync(path.join(root, 'docs', 'plans'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'plans', '2026-10-19-next-level-plan.md'), 'Diagnosis of the Zorblax installation.\n');
    const r = run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: file });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL docs\/plans\/2026-10-19-next-level-plan\.md:1/);
  });

  // Codex review of 7f3c3d9: an unreadable product file must fail, not be skipped silently.
  it('an unreadable product file fails the gate (exit 2); an intentionally deleted tracked file and binaries are accounted for', () => {
    const git = (...a: string[]) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
    git('init', '-q'); git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
    const file = tokens('Zorblax\n');
    fs.writeFileSync(path.join(root, 'src', 'source.ts'), "const n = 'Zorblax';\n");
    fs.writeFileSync(path.join(root, 'src', 'gone.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'logo.bin'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'more');
    fs.rmSync(path.join(root, 'src', 'gone.ts'));                                            // deleted in the work tree: not a product file any more
    if (process.getuid && process.getuid() !== 0) {
      fs.chmodSync(path.join(root, 'src', 'source.ts'), 0o000);
      const r = run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: file });
      expect(r.status, r.stdout + r.stderr).toBe(2);
      expect(r.stderr).toMatch(/unreadable: src\/source\.ts/);
      fs.chmodSync(path.join(root, 'src', 'source.ts'), 0o644);
    }
    const ok = run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: file });
    expect(ok.status).toBe(1);                                                               // readable again: the token is found
    expect(ok.stdout).toMatch(/1 binary skipped/); expect(ok.stdout).toMatch(/1 deleted skipped/);
  });

  // Codex review of 7f3c3d9: exceptions are exact files (and, for release artifacts, exact bytes) — never prefixes.
  it('exceptions are exact: code beside a research document or with an artifact-like name is product; a changed artifact fails', () => {
    const file = tokens('Zorblax\n');
    fs.mkdirSync(path.join(root, 'docs', 'plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'tests', 'fixtures', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'plans', 'defaults.ts'), "export const name = 'Zorblax';\n");
    fs.writeFileSync(path.join(root, 'tests', 'fixtures', 'hooks', 'neuromcp-persist-0.29.5.cjs.new-product.ts'), "const n = 'Zorblax';\n");
    const r = run('full', { NEUROMCP_FORBIDDEN_TOKENS_FILE: file });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL docs\/plans\/defaults\.ts:1/);
    expect(r.stdout).toMatch(/FAIL tests\/fixtures\/hooks\/neuromcp-persist-0\.29\.5\.cjs\.new-product\.ts:1/);
  });

  it('a historical release artifact whose bytes changed is a failure (only the exact released bytes are exempt)', () => {
    const real = path.join(REPO, 'tests', 'fixtures', 'hooks', 'neuromcp-auto-capture-0.29.5.js');
    fs.mkdirSync(path.join(root, 'tests', 'fixtures', 'hooks'), { recursive: true });
    const dest = path.join(root, 'tests', 'fixtures', 'hooks', 'neuromcp-auto-capture-0.29.5.js');
    fs.copyFileSync(real, dest);
    expect(run('portable').status).toBe(0);                                                  // exact released bytes: exempt
    fs.appendFileSync(dest, '// edited\n');
    const r = run('portable');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL tests\/fixtures\/hooks\/neuromcp-auto-capture-0\.29\.5\.js:0:0 historical-artifact-changed/);
  });

  it('the public tree ships no frozen review documents: such a file is product and fails on a home path', () => {
    fs.writeFileSync(path.join(root, 'GATE-AMENDMENT-1.md'), `Cap for ${'/Users'}/${'zorblax-root'}.\n`);   // built at run time: not a literal home path in this file
    const r = run('portable');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL GATE-AMENDMENT-1\.md:1/);
  });

  it('this repository passes the portable gate (representative product surfaces: code, defaults, tests, fixtures, prompts)', () => {
    const r = spawnSync(process.execPath, [GATE, 'portable', '--root', REPO], { encoding: 'utf8' });
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toMatch(/0 product finding/);
  });
});
