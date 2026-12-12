import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
// @ts-expect-error — plain .mjs script without type declarations
import * as rc from '../../scripts/restore-check.mjs';

/**
 * Phase 0.0 restore check, exercised on an invented fixture installation (no user data):
 * a fresh daemon on an empty HOME stores five fictional memories, the source is made
 * quiescent, and restore-check must restore it into its own temporary HOME, prove isolation,
 * equal hashes, integrity, its own listener, /health and retrieval of all five.
 * Requires a build (`npm run build`).
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BOOTSTRAP = path.join(REPO_ROOT, 'dist', 'daemon-bootstrap.js');
const FIXTURE_MEMORIES = [
  'acme-api decision: the billing service retries webhook deliveries with exponential backoff capped at fifteen minutes.',
  'orbit pipeline note: nightly ingestion of telescope frames runs after the calibration job and writes parquet shards.',
  'acme-api pitfall: the staging database refuses connections when the pool exceeds forty sockets during load tests.',
  'monorepo convention: packages/ui and packages/core are versioned together and released from the main branch only.',
  'orbit decision: star catalogue lookups use a local cache keyed by sky region instead of the remote archive service.',
];

/** Ollama look-alike with a deterministic, text-dependent vector (distinct texts => distinct vectors, no dedup). */
function startFakeOllama(): Promise<{ server: Server; url: string }> {
  const vector = (text: string): number[] => {
    const out: number[] = [];
    for (let i = 0; out.length < 768; i++) {
      for (const byte of createHash('sha256').update(`${i}:${text}`).digest()) if (out.length < 768) out.push(byte / 255 - 0.5);
    }
    return out;
  };
  return new Promise((resolve) => {
    const server = createHttpServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'nomic-embed-text:latest' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/embed') {
        let raw = '';
        req.on('data', (c: Buffer) => { raw += c.toString(); });
        req.on('end', () => {
          const body = JSON.parse(raw) as { input: string | string[] };
          const inputs = Array.isArray(body.input) ? body.input : [body.input];
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ embeddings: inputs.map(vector) }));
        });
        return;
      }
      res.writeHead(404); res.end();
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

const freePort = (): Promise<number> => new Promise((resolve) => {
  const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); });
});

async function waitHealthy(base: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${base}/health`); if (r.ok) return; } catch { /* booting */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('fixture daemon not healthy');
}

/** Build an invented source installation: <root>/.neuromcp/{memory.db, wiki/}. */
async function buildFixtureSource(root: string, ollamaUrl: string): Promise<string> {
  const dataDir = path.join(root, '.neuromcp');
  fs.mkdirSync(path.join(dataDir, 'wiki', 'projects'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'wiki', 'index.md'), '# Fixture wiki\n- [acme-api](projects/acme-api.md)\n');
  fs.writeFileSync(path.join(dataDir, 'wiki', 'projects', 'acme-api.md'), '# acme-api\nInvented fixture project.\n');
  const port = await freePort();
  const child = spawn(process.execPath, [BOOTSTRAP], {
    env: { HOME: root, PATH: process.env.PATH ?? '/usr/bin:/bin', NEUROMCP_DB_PATH: path.join(dataDir, 'memory.db'), NEUROMCP_WIKI_DIR: path.join(dataDir, 'wiki'),
      NEUROMCP_DAEMON_PORT: String(port), NEUROMCP_EMBEDDING_PROVIDER: 'ollama', OLLAMA_HOST: ollamaUrl, NEUROMCP_AUTO_CONSOLIDATE: 'false', NEUROMCP_ENTITY_EXTRACTION: 'false', NEUROMCP_LOG_LEVEL: 'warn' },
    stdio: 'ignore',
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    await waitHealthy(base);
    // Known memories (high importance, so restore-check picks exactly these) plus distractors, so that
    // "retrieved in the top 3" is a real test and not just "the index returns everything".
    const distractors = Array.from({ length: 25 }, (_, i) => `distractor ${i}: ${['kiwi', 'granite', 'violin', 'harbour', 'quartz'][i % 5]} notes about unrelated topic number ${i * 7} for padding the index.`);
    for (const [content, importance] of [...FIXTURE_MEMORIES.map((c) => [c, 0.9] as const), ...distractors.map((c) => [c, 0.2] as const)]) {
      const r = await fetch(`${base}/api/store`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, importance }) });
      expect(r.status).toBe(200);
    }
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  const db = new Database(path.join(dataDir, 'memory.db'));
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  return dataDir;
}

describe('restore-check core (pure)', () => {
  const realData = { dataDir: path.join(os.tmpdir(), 'fake-real-home', '.neuromcp'), port: 41234, ports: [41234, 41235, 3200] };
  const ok = { home: path.join(os.tmpdir(), 'x-home'), dbPath: path.join(os.tmpdir(), 'x-home/.neuromcp/memory.db'), wikiDir: path.join(os.tmpdir(), 'x-home/.neuromcp/wiki'), evidenceDir: path.join(os.tmpdir(), 'x-evidence'), port: 45678 };

  it('accepts a fully isolated configuration', () => {
    expect(() => rc.assertIsolated(ok, realData)).not.toThrow();
  });
  it.each([
    ['db under the real data dir', { dbPath: path.join(realData.dataDir, 'memory.db') }],
    ['wiki under the real data dir', { wikiDir: path.join(realData.dataDir, 'wiki') }],
    ['home equal to the real HOME', { home: os.homedir() }],
    ['evidence inside the repository', { evidenceDir: path.join(REPO_ROOT, 'evidence-x') }],
    ['the real daemon port', { port: realData.port }],
    ['another real daemon port (env or LaunchAgent)', { port: 41235 }],
    ['the default daemon port', { port: rc.DEFAULT_DAEMON_PORT }],
  ])('refuses %s', (_name, patch) => {
    expect(() => rc.assertIsolated({ ...ok, ...patch }, realData)).toThrow(expect.objectContaining({ code: 'not_isolated' }));
  });

  it('isInside treats names beginning with two dots as children and only a real ".." component as outside', () => {
    const base = path.join(os.tmpdir(), 'rc-inside-base');
    expect(rc.isInside(path.join(base, '..evidence'), base)).toBe(true);
    expect(rc.isInside(path.join(base, '..evidence', 'nested', 'deeper'), base)).toBe(true);
    expect(rc.isInside(path.join(base, '...'), base)).toBe(true);
    expect(rc.isInside(path.join(base, '..', 'outside'), base)).toBe(false);
    expect(rc.isInside(path.dirname(base), base)).toBe(false);
    expect(rc.isInside(base, base)).toBe(true);
  });

  it('realInstall collects daemon.json, env and LaunchAgent ports and always includes the default', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-home-'));
    const agent = path.join(home, 'agent.plist');
    try {
      expect(rc.realInstall(home, {}, agent)).toEqual({ dataDir: path.join(home, '.neuromcp'), port: rc.DEFAULT_DAEMON_PORT, ports: [rc.DEFAULT_DAEMON_PORT] });
      fs.mkdirSync(path.join(home, '.neuromcp'));
      fs.writeFileSync(path.join(home, '.neuromcp', 'daemon.json'), JSON.stringify({ port: 40404 }));
      expect(rc.realInstall(home, { NEUROMCP_DAEMON_PORT: '40505' }, agent).ports).toEqual([40404, 40505, rc.DEFAULT_DAEMON_PORT]);
      if (fs.existsSync('/usr/bin/plutil')) {
        fs.writeFileSync(agent, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>EnvironmentVariables</key><dict><key>NEUROMCP_DAEMON_PORT</key><string>40606</string></dict></dict></plist>');
        expect(rc.realInstall(home, {}, agent).ports).toEqual([40404, 40606, rc.DEFAULT_DAEMON_PORT]);
      }
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  it('snapshotExtra hashes files, records symlinks without following them and marks missing paths', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-extra-'));
    try {
      fs.writeFileSync(path.join(dir, 'hook.cjs'), 'x');
      fs.symlinkSync('/etc/hosts', path.join(dir, 'link'));
      expect(rc.snapshotExtra([dir, path.join(dir, 'nope')])).toEqual([
        { path: path.join(path.resolve(dir), 'hook.cjs'), sha256: createHash('sha256').update('x').digest('hex') },
        { path: path.join(path.resolve(dir), 'link'), symlink: '/etc/hosts' },
        { path: path.join(path.resolve(dir), 'nope'), missing: true },
      ]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('snapshot refuses a non-quiescent source and symlinks; verifyRestore detects a changed byte', () => {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-src-'));
    try {
      expect(() => rc.snapshot(src)).toThrow(expect.objectContaining({ code: 'no_source_db' }));
      fs.writeFileSync(path.join(src, 'memory.db'), 'db-bytes');
      fs.mkdirSync(path.join(src, 'wiki'));
      fs.writeFileSync(path.join(src, 'wiki', 'a.md'), 'a');
      const manifest = rc.snapshot(src);
      expect(manifest.wiki).toEqual([{ path: 'a.md', sha256: createHash('sha256').update('a').digest('hex') }]);
      expect(rc.verifyRestore(manifest, path.join(src, 'memory.db'), path.join(src, 'wiki'))).toEqual([]);
      fs.writeFileSync(path.join(src, 'memory.db'), 'db-bytes changed');
      expect(rc.verifyRestore(manifest, path.join(src, 'memory.db'), path.join(src, 'wiki'))).toEqual(['memory.db']);
      fs.writeFileSync(path.join(src, 'memory.db'), 'db-bytes');
      fs.writeFileSync(path.join(src, 'wiki', 'a.md'), 'b');
      expect(rc.verifyRestore(manifest, path.join(src, 'memory.db'), path.join(src, 'wiki'))).toEqual(['wiki/a.md']);
      fs.symlinkSync('/etc/hosts', path.join(src, 'wiki', 'link.md'));
      expect(() => rc.snapshot(src)).toThrow(expect.objectContaining({ code: 'unsafe_source' }));
      fs.unlinkSync(path.join(src, 'wiki', 'link.md'));
      fs.writeFileSync(path.join(src, 'memory.db-wal'), 'pending');
      expect(() => rc.snapshot(src)).toThrow(expect.objectContaining({ code: 'source_not_quiescent' }));
      fs.unlinkSync(path.join(src, 'memory.db-wal'));
      // A symlinked memory.db and a symlinked wiki root are refused, not followed.
      fs.renameSync(path.join(src, 'memory.db'), path.join(src, 'real.db'));
      fs.symlinkSync(path.join(src, 'real.db'), path.join(src, 'memory.db'));
      expect(() => rc.snapshot(src)).toThrow(expect.objectContaining({ code: 'unsafe_source' }));
      fs.unlinkSync(path.join(src, 'memory.db'));
      fs.renameSync(path.join(src, 'real.db'), path.join(src, 'memory.db'));
      fs.renameSync(path.join(src, 'wiki'), path.join(src, 'real-wiki'));
      fs.symlinkSync(path.join(src, 'real-wiki'), path.join(src, 'wiki'));
      expect(() => rc.snapshot(src)).toThrow(expect.objectContaining({ code: 'unsafe_source' }));
    } finally { fs.rmSync(src, { recursive: true, force: true }); }
  });
});

describe.skipIf(!fs.existsSync(BOOTSTRAP))('restore-check end to end on an invented installation', () => {
  let ollama: { server: Server; url: string };
  let root: string;
  let evidence: string;
  const saved = { OLLAMA_HOST: process.env.OLLAMA_HOST, NEUROMCP_EMBEDDING_PROVIDER: process.env.NEUROMCP_EMBEDDING_PROVIDER };

  beforeAll(async () => {
    ollama = await startFakeOllama();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-fixture-'));
    evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-evidence-'));
    process.env.OLLAMA_HOST = ollama.url;
    process.env.NEUROMCP_EMBEDDING_PROVIDER = 'ollama';
  }, 180_000);

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise<void>((r) => ollama.server.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(evidence, { recursive: true, force: true });
  });

  it('restores, isolates, verifies hashes and integrity, owns its listener and retrieves all five known memories', async () => {
    const source = await buildFixtureSource(root, ollama.url);
    const sourceHashBefore = createHash('sha256').update(fs.readFileSync(path.join(source, 'memory.db'))).digest('hex');
    const result = await rc.run({ source, evidence, known: 5, timeoutMs: 180_000 }, { daemonEntry: BOOTSTRAP });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.checks).toMatchObject({ isolated: true, hashesEqual: true, integrity: 'ok', ownListener: true, knownFound: '5/5' });
    expect(result.checks.health).toMatchObject({ status: 'ok', nonceMatched: true });
    expect(result.manifest.wikiFiles).toBe(2);
    // The source is never modified, and the run's temporary HOME is gone.
    expect(createHash('sha256').update(fs.readFileSync(path.join(source, 'memory.db'))).digest('hex')).toBe(sourceHashBefore);
    expect(fs.existsSync(result.resolved.home)).toBe(false);
    expect(path.dirname(result.evidenceDir)).toBe(fs.realpathSync(evidence));
    expect(JSON.parse(fs.readFileSync(path.join(result.evidenceDir, 'result.json'), 'utf8')).ok).toBe(true);
    expect(result.known.every((k: { rank: number | null }) => k.rank !== null && k.rank <= rc.MAX_RANK)).toBe(true);
  }, 400_000);

  it('a foreign listener on the port fails closed and receives zero requests', async () => {
    // A stand-in "daemon" whose grandchild (own process group) owns the port, answers /health ok
    // and counts every request it receives; its pid is recorded so the test can reap it.
    const fake = path.join(root, 'fake-daemon.mjs');
    const counter = path.join(root, 'foreign-requests.txt');
    const pidFile = path.join(root, 'foreign.pid');
    fs.writeFileSync(counter, '0');
    fs.writeFileSync(fake, [
      "import { spawn } from 'node:child_process';",
      "const port = process.env.NEUROMCP_DAEMON_PORT;",
      `const g = spawn(process.execPath, ['-e', \`let n=0;require('http').createServer((q,s)=>{n++;require('fs').writeFileSync(${JSON.stringify(counter)},String(n));s.end(JSON.stringify({status:'ok'}))}).listen(\${port},'127.0.0.1');setTimeout(()=>process.exit(0),60000)\`], { stdio: 'ignore', detached: true });`,
      `(await import('node:fs')).writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); g.unref();`,
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-evidence-neg-'));
    try {
      const result = await rc.run({ source: path.join(root, '.neuromcp'), evidence: ev, known: 5, timeoutMs: 60_000 }, { daemonEntry: fake });
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('not_our_listener');
      expect(result.known).toEqual([]);
      expect(fs.readFileSync(counter, 'utf8')).toBe('0');
    } finally {
      try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* already gone */ }
      fs.rmSync(ev, { recursive: true, force: true });
    }
  }, 120_000);

  it('an own listener that does not echo this run\'s health nonce is refused before any search', async () => {
    // The spawned process itself listens (so the lsof check passes) but answers /health without the nonce.
    const fake = path.join(root, 'nonce-less-daemon.mjs');
    const counter = path.join(root, 'nonce-less-requests.txt');
    fs.writeFileSync(fake, [
      "import http from 'node:http'; import fs from 'node:fs';",
      `let n = 0; http.createServer((q, s) => { n++; fs.writeFileSync(${JSON.stringify(counter)}, q.url + ' ' + n); s.end(JSON.stringify({ status: 'ok', nonce: '00'.repeat(16) })); })`,
      "  .listen(Number(process.env.NEUROMCP_DAEMON_PORT), '127.0.0.1');",
    ].join('\n'));
    const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-evidence-nonce-'));
    try {
      const result = await rc.run({ source: path.join(root, '.neuromcp'), evidence: ev, known: 5, timeoutMs: 60_000 }, { daemonEntry: fake });
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('not_our_listener');
      expect(result.known).toEqual([]);
      expect(fs.readFileSync(counter, 'utf8')).toBe('/health 1');
    } finally { fs.rmSync(ev, { recursive: true, force: true }); }
  }, 120_000);

  it('evidence named "..evidence" inside the protected data dir is refused with no writes', async () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-dotdot-home-'));
    const protectedDir = path.join(fakeHome, '.neuromcp');
    fs.mkdirSync(protectedDir);
    try {
      for (const evidence of [path.join(protectedDir, '..evidence'), path.join(protectedDir, '..evidence', 'nested')]) {
        const result = await rc.run({ source: path.join(root, '.neuromcp'), evidence, known: 5, timeoutMs: 60_000 },
          { daemonEntry: BOOTSTRAP, realData: { dataDir: protectedDir, port: 1, ports: [1, rc.DEFAULT_DAEMON_PORT] } });
        expect(result.error.code).toBe('not_isolated');
        expect(fs.readdirSync(protectedDir)).toEqual([]);
      }
    } finally { fs.rmSync(fakeHome, { recursive: true, force: true }); }
  }, 120_000);

  it('a missing evidence destination beneath a symlink into the protected data dir is refused with no writes', async () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-protected-home-'));
    const protectedDir = path.join(fakeHome, '.neuromcp');
    fs.mkdirSync(protectedDir);
    const link = path.join(os.tmpdir(), `rc-ancestor-link-${process.pid}`);
    fs.symlinkSync(protectedDir, link);
    try {
      expect(rc.canonical(path.join(link, 'missing', 'sub'))).toBe(path.join(fs.realpathSync(protectedDir), 'missing', 'sub'));
      const result = await rc.run({ source: path.join(root, '.neuromcp'), evidence: path.join(link, 'missing', 'sub'), known: 5, timeoutMs: 60_000 },
        { daemonEntry: BOOTSTRAP, realData: { dataDir: protectedDir, port: 1, ports: [1, rc.DEFAULT_DAEMON_PORT] } });
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('not_isolated');
      expect(fs.readdirSync(protectedDir)).toEqual([]);
    } finally { fs.unlinkSync(link); fs.rmSync(fakeHome, { recursive: true, force: true }); }
  }, 120_000);

  it('cleanup confirms the whole process group is gone; uncertain signalling retains the temporary HOME', async () => {
    // Leader exits quickly, leaving a SIGTERM-resistant descendant in the same process group.
    const fake = path.join(root, 'orphaning-daemon.mjs');
    const pidFile = path.join(root, 'descendant.pid');
    fs.writeFileSync(fake, [
      "import { spawn } from 'node:child_process'; import fs from 'node:fs';",
      "const d = spawn(process.execPath, ['-e', \"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)\"], { stdio: 'ignore' });",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(d.pid));`,
      'setTimeout(() => process.exit(0), 300);',
    ].join('\n'));
    const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-evidence-group-'));
    /** Reap the descendant and any retained temporary HOME, also when an assertion fails midway. */
    const retained: string[] = [];
    const reapAll = (): void => {
      try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* gone or no pid file */ }
      for (const dir of retained) if (path.basename(dir).startsWith('neuromcp-restore-')) fs.rmSync(dir, { recursive: true, force: true });
    };
    const runFake = async (signal?: () => 'sent' | 'failed') => {
      const r = await rc.run({ source: path.join(root, '.neuromcp'), evidence: ev, known: 5, timeoutMs: 30_000 }, signal ? { daemonEntry: fake, signal } : { daemonEntry: fake });
      if (r.resolved) retained.push(r.resolved.home);
      return r;
    };
    try {
      const ok = await runFake();
      expect(ok.error.code).toBe('daemon_exited');
      expect(ok.tmpRetained).toBeUndefined();
      expect(fs.existsSync(ok.resolved.home)).toBe(false);
      expect(alive(Number(fs.readFileSync(pidFile, 'utf8')))).toBe(false);

      // Signalling that fails: uncertain, so the temporary HOME is retained.
      fs.unlinkSync(pidFile);
      const uncertain = await runFake(() => 'failed');
      expect(uncertain.ok).toBe(false);
      expect(uncertain.tmpRetained).toBe(uncertain.resolved.home);
      expect(fs.existsSync(uncertain.tmpRetained)).toBe(true);
      reapAll();

      // Signals that report success but leave the group alive: the probe must still see survivors.
      fs.unlinkSync(pidFile);
      const survivors = await runFake(() => 'sent');
      expect(survivors.tmpRetained).toBe(survivors.resolved.home);
      expect(alive(Number(fs.readFileSync(pidFile, 'utf8')))).toBe(true);
    } finally {
      reapAll();
      fs.rmSync(ev, { recursive: true, force: true });
    }
  }, 120_000);

  it('a rejected evidence destination receives no writes; a symlinked evidence path is refused untouched', async () => {
    const inRepo = path.join(REPO_ROOT, `rc-evidence-must-not-exist-${process.pid}`);
    const r1 = await rc.run({ source: path.join(root, '.neuromcp'), evidence: inRepo, known: 5, timeoutMs: 60_000 }, { daemonEntry: BOOTSTRAP });
    expect(r1.ok).toBe(false);
    expect(r1.error.code).toBe('not_isolated');
    expect(fs.existsSync(inRepo)).toBe(false);

    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-link-target-'));
    const link = path.join(os.tmpdir(), `rc-evidence-link-${process.pid}`);
    fs.symlinkSync(target, link);
    try {
      const r2 = await rc.run({ source: path.join(root, '.neuromcp'), evidence: link, known: 5, timeoutMs: 60_000 }, { daemonEntry: BOOTSTRAP });
      expect(r2.ok).toBe(false);
      expect(r2.error.code).toBe('unsafe_evidence');
      expect(fs.readdirSync(target)).toEqual([]);
    } finally { fs.unlinkSync(link); fs.rmSync(target, { recursive: true, force: true }); }
  }, 120_000);
});
