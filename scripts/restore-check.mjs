#!/usr/bin/env node
/**
 * Phase 0.0 — isolated restore check (generic; no user-specific paths, names or ports).
 *
 * Proves that a neuromcp data directory (a backup made with sqlite `.backup` plus an
 * optional wiki/) can be restored into a throw-away HOME and served by a fresh daemon:
 *
 *   1. snapshot  — sha256 manifest of the source (read-only; the source is never opened by SQLite)
 *   2. restore   — copy into a temporary HOME, verify the copies against the manifest
 *   3. isolate   — refuse when any resolved path lies under the invoking user's real data dir,
 *                  or the port equals the real daemon port (daemon.json, else 3200)
 *   4. integrity — PRAGMA integrity_check on the copy
 *   5. serve     — start dist/daemon-bootstrap.js on a free port with HOME=<tmp>, verify the
 *                  listener is our own child (lsof), then /health and retrieval of N known memories
 *
 * No consolidation, no model calls besides the configured embedder for query vectors, no launchd.
 * Evidence (manifest.json, result.json, daemon.log) goes to a fresh run-<time>-<id> directory below
 * --evidence, which must be outside the repository and outside the real data dir. Nothing is written
 * there unless every isolation rule passed; files are created exclusively (never overwritten or followed).
 *
 * Usage: node scripts/restore-check.mjs --source <dir> --evidence <dir> [--known 5] [--timeout-ms 180000] [--also <path>]...
 * (--also: extra files/dirs whose hashes go into the evidence manifest, read-only, e.g. installed hooks)
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DAEMON_PORT = 3200;
const TMP_PREFIX = 'neuromcp-restore-';
// A known memory counts as retrieved only within the top MAX_RANK hits for a query built from its own text.
export const MAX_RANK = 3;
// Environment passed to the isolated daemon; everything else (including NEUROMCP_* of the caller) is dropped.
const PASS_ENV = ['OLLAMA_HOST', 'NEUROMCP_EMBEDDING_PROVIDER', 'NEUROMCP_EMBEDDING_MODEL', 'NEUROMCP_EMBEDDING_URL'];

/**
 * @typedef {{ dataDir: string, port: number, ports: number[] }} RealInstall
 * @typedef {{ home: string, dbPath: string, wikiDir: string, evidenceDir: string, port: number }} Resolved
 * @typedef {{ path: string, sha256?: string, symlink?: string, missing?: true }} ExtraEntry
 * @typedef {{ db: { sha256: string, bytes: number }, wiki: { path: string, sha256: string }[], extra?: ExtraEntry[] }} Manifest
 * @typedef {{ source: string, evidence: string, known: number, timeoutMs: number, also?: string[] }} RunArgs
 * @typedef {{ id: string, content: string, namespace: string }} KnownMemory
 * @typedef {{ id: string, status: number, rank: number | null }} KnownResult
 * @typedef {{ isolated?: boolean, hashesEqual?: boolean, integrity?: string, ownListener?: boolean, health?: unknown, knownFound?: string }} Checks
 * @typedef {{ runId: string, startedAt: string, finishedAt?: string, ok?: boolean, error?: { code: string, message: string },
 *   checks: Checks, known: KnownResult[], resolved?: Resolved & { realDataDir: string, realPorts: number[] },
 *   manifest?: { dbSha256: string, dbBytes: number, wikiFiles: number, extraEntries: number }, dbChangedByDaemon?: boolean,
 *   evidenceDir?: string, tmpRetained?: string }} RunResult
 */

export class RestoreCheckError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.code = code; }
}
/** @param {string} code @param {string} message @returns {never} */
const fail = (code, message) => { throw new RestoreCheckError(code, message); };

/** @param {string} p */
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/**
 * Canonical form of a path that may not exist yet: the nearest existing ancestor is resolved with
 * realpath (so a symlinked ancestor is followed to where it really points) and the missing tail is
 * appended. Isolation decisions use this, never the lexical path.
 * @param {string} p
 */
export const canonical = p => {
  let head = path.resolve(p);
  /** @type {string[]} */
  const tail = [];
  while (!fs.existsSync(head)) {
    const parent = path.dirname(head);
    if (parent === head) break;
    tail.unshift(path.basename(head));
    head = parent;
  }
  return path.join(real(head), ...tail);
};
/** @param {string} child @param {string} parent */
export const isInside = (child, parent) => {
  const rel = path.relative(canonical(parent), canonical(child));
  // Only an exact '..' component means "outside"; a child named '..evidence' is still inside.
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/** @param {unknown} v @returns {number | null} */
const asPort = v => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 65536 ? n : null; };

/**
 * The invoking user's real data dir and every port a real daemon may use: daemon.json, the caller's
 * NEUROMCP_DAEMON_PORT, the port in neuromcp's own LaunchAgent (macOS), and the documented default.
 * `port` is the most specific one (daemon.json, else env, else LaunchAgent, else default).
 * @param {string} [home] @param {Record<string, string | undefined>} [env] @param {string} [launchAgent]
 * @returns {RealInstall}
 */
export function realInstall(home = os.homedir(), env = process.env, launchAgent = path.join(home, 'Library', 'LaunchAgents', 'com.neuromcp.daemon.plist')) {
  const dataDir = path.join(home, '.neuromcp');
  /** @type {(number | null)[]} */
  const found = [];
  try { found.push(asPort(JSON.parse(fs.readFileSync(path.join(dataDir, 'daemon.json'), 'utf8')).port)); } catch { /* no daemon.json */ }
  found.push(asPort(env.NEUROMCP_DAEMON_PORT));
  if (fs.existsSync(launchAgent) && fs.existsSync('/usr/bin/plutil')) {
    const r = spawnSync('/usr/bin/plutil', ['-extract', 'EnvironmentVariables.NEUROMCP_DAEMON_PORT', 'raw', '-o', '-', launchAgent], { encoding: 'utf8', timeout: 10000 });
    if (r.status === 0) found.push(asPort(r.stdout.trim()));
  }
  const ports = [...new Set([...found.filter(p => p !== null), DEFAULT_DAEMON_PORT])];
  return { dataDir, port: ports[0], ports };
}

/**
 * Fail closed when the isolated run could touch the real installation.
 * @param {Resolved} resolved @param {RealInstall} realData
 */
export function assertIsolated(resolved, realData, repoRoot = REPO_ROOT) {
  const { home, dbPath, wikiDir, evidenceDir, port } = resolved;
  for (const [name, p] of Object.entries({ home, dbPath, wikiDir, evidenceDir })) {
    if (isInside(p, realData.dataDir)) fail('not_isolated', `${name} resolves under the real data dir`);
  }
  if (real(home) === real(os.homedir())) fail('not_isolated', 'temporary HOME is the real HOME');
  if (isInside(evidenceDir, repoRoot)) fail('not_isolated', 'evidence dir lies inside the repository');
  if (port === DEFAULT_DAEMON_PORT || realData.ports.includes(port)) fail('not_isolated', `port ${port} is a real daemon port`);
}

/** @param {string} file */
const sha256File = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** @param {string} dir @param {string} [base] @returns {string[]} */
function listFiles(dir, base = dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) fail('unsafe_source', `symlink in source: ${path.relative(base, full)}`);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
    else fail('unsafe_source', `special file in source: ${path.relative(base, full)}`);
  }
  return out;
}

/**
 * Read-only manifest of the restorable parts of a source data dir.
 * @param {string} sourceDir @returns {Manifest}
 */
export function snapshot(sourceDir) {
  // Every source root and file is checked with lstat: no symlinks, no special files, nothing followed.
  const kind = (/** @type {string} */ p) => {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    return !st ? 'missing' : st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'special';
  };
  if (kind(sourceDir) !== 'dir') fail('unsafe_source', 'source is not a real directory');
  const db = path.join(sourceDir, 'memory.db');
  const dbKind = kind(db);
  if (dbKind === 'missing') fail('no_source_db', 'source has no memory.db');
  if (dbKind !== 'file') fail('unsafe_source', `source memory.db is a ${dbKind}`);
  const wal = `${db}-wal`;
  const walKind = kind(wal);
  if (walKind !== 'missing' && walKind !== 'file') fail('unsafe_source', `source memory.db-wal is a ${walKind}`);
  if (walKind === 'file' && fs.lstatSync(wal).size > 0) fail('source_not_quiescent', 'source memory.db-wal is not empty; make a .backup first');
  const wikiDir = path.join(sourceDir, 'wiki');
  const wikiKind = kind(wikiDir);
  if (wikiKind !== 'missing' && wikiKind !== 'dir') fail('unsafe_source', `source wiki is a ${wikiKind}`);
  const wiki = wikiKind === 'dir' ? listFiles(wikiDir).filter(f => !f.startsWith(`.git${path.sep}`)).map(f => ({ path: f, sha256: sha256File(path.join(wikiDir, f)) })) : [];
  return { db: { sha256: sha256File(db), bytes: fs.lstatSync(db).size }, wiki };
}

/**
 * Read-only hashes of extra paths (e.g. installed hooks, scripts, a ledger) for the evidence manifest.
 * Directories are walked; symlinks are recorded with their target, never followed.
 * @param {string[]} paths @returns {ExtraEntry[]}
 */
export function snapshotExtra(paths) {
  /** @type {ExtraEntry[]} */
  const out = [];
  /** @param {string} p */
  const visit = p => {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!st) out.push({ path: p, missing: true });
    else if (st.isSymbolicLink()) out.push({ path: p, symlink: fs.readlinkSync(p) });
    else if (st.isDirectory()) for (const name of fs.readdirSync(p).sort()) visit(path.join(p, name));
    else if (st.isFile()) out.push({ path: p, sha256: sha256File(p) });
  };
  for (const p of paths) visit(path.resolve(p));
  return out;
}

/**
 * Compare a restored HOME against the manifest; returns a list of mismatches (empty = equal).
 * @param {Manifest} manifest @param {string} dbPath @param {string} wikiDir @returns {string[]}
 */
export function verifyRestore(manifest, dbPath, wikiDir) {
  /** @type {string[]} */
  const problems = [];
  if (sha256File(dbPath) !== manifest.db.sha256) problems.push('memory.db');
  for (const f of manifest.wiki) {
    const p = path.join(wikiDir, f.path);
    if (!fs.existsSync(p) || sha256File(p) !== f.sha256) problems.push(`wiki/${f.path}`);
  }
  return problems;
}

/** Deterministic choice of known memories: current, embedded, substantive; highest importance first. */
export const KNOWN_MEMORIES_SQL = `
  SELECT m.id, m.content, m.namespace FROM memories m
  WHERE m.is_deleted = 0 AND m.superseded_by_id IS NULL AND m.embedding_model <> 'none'
    AND length(m.content) >= 60
  ORDER BY m.importance DESC, m.id ASC LIMIT ?`;

/** @param {string} content */
export function queryFor(content) {
  return content.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const port = /** @type {import('node:net').AddressInfo} */ (srv.address()).port; srv.close(() => resolve(port)); });
  });
}

/** @param {string} url @returns {Promise<{ status: number, json: any }>} */
async function getJson(url, timeoutMs = 30000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.text();
  let json; try { json = JSON.parse(body); } catch { json = undefined; }
  return { status: res.status, json };
}

/** @param {number} port */
function listenerPids(port) {
  // Use only system paths: a user-controlled PATH must not be able to spoof this check.
  const paths = process.platform === 'linux' ? ['/usr/bin/lsof', '/usr/sbin/lsof'] : ['/usr/sbin/lsof'];
  for (const executable of paths) {
    const r = spawnSync(executable, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 });
    if (r.error && /** @type {NodeJS.ErrnoException} */ (r.error).code === 'ENOENT') continue;
    if (r.error || (r.status !== 0 && r.status !== 1)) break;
    const ids = r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
    if ((r.status === 1 && ids.length > 0) || ids.some(id => !/^[1-9]\d*$/.test(id))) break;
    return ids.map(Number);
  }
  fail('ownership_unverifiable', 'lsof unavailable or returned invalid data; cannot verify the listener is ours');
}

/**
 * Ownership before any HTTP traffic: wait until something listens on the port, then require that
 * the only listener is the spawned process itself. A foreign listener fails at once, unseen by HTTP.
 * @param {number} port @param {import('node:child_process').ChildProcess} child @param {number} deadline
 */
async function waitOwnListener(port, child, deadline) {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail('daemon_exited', `isolated daemon exited with ${child.exitCode}`);
    const pids = listenerPids(port);
    if (pids.length > 0) {
      if (pids.length !== 1 || pids[0] !== child.pid) fail('not_our_listener', `listener pids ${pids.join(',')} != daemon ${child.pid}`);
      return;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  fail('daemon_timeout', 'isolated daemon did not bind its port in time');
}

/**
 * /health of the verified own listener, until ready; the per-run nonce must match.
 * @param {string} base @param {import('node:child_process').ChildProcess} child @param {number} deadline @param {string} nonce
 * @returns {Promise<any>}
 */
async function waitHealthy(base, child, deadline, nonce) {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail('daemon_exited', `isolated daemon exited with ${child.exitCode}`);
    try {
      const h = await getJson(`${base}/health`, 5000);
      if (h.status === 200 && h.json?.status === 'ok') {
        if (h.json.nonce !== nonce) fail('not_our_listener', 'health nonce does not match this run');
        return h.json;
      }
    } catch (error) { if (/** @type {{ code?: string }} */ (error).code === 'not_our_listener') throw error; /* booting */ }
    await new Promise(r => setTimeout(r, 1000));
  }
  fail('daemon_timeout', 'isolated daemon did not become healthy in time');
}

/**
 * Signal a whole process group. Returns 'gone' when the group no longer exists, 'sent' on success and
 * 'failed' on any other error (e.g. EPERM): an uncertain outcome that callers must treat as "still alive".
 * @param {number} pgid @param {NodeJS.Signals | 0} sig @returns {'sent' | 'gone' | 'failed'}
 */
export function signalGroup(pgid, sig) {
  try { process.kill(-pgid, sig); return 'sent'; }
  catch (error) { return /** @type {{ code?: string }} */ (error).code === 'ESRCH' ? 'gone' : 'failed'; }
}

/**
 * Stop the daemon's whole process group. Returns true only when the leader's exit was observed AND
 * the group is confirmed gone (no surviving descendants); on timeout or uncertain signalling, false.
 * @param {import('node:child_process').ChildProcess} proc
 * @param {(pgid: number, sig: NodeJS.Signals | 0) => 'sent' | 'gone' | 'failed'} [signal]
 * @returns {Promise<boolean>}
 */
export async function stopDaemon(proc, signal = signalGroup) {
  const pgid = proc.pid;
  if (pgid === undefined) return proc.exitCode !== null || proc.signalCode !== null;
  const leaderDone = () => proc.exitCode !== null || proc.signalCode !== null;
  /** @param {number} ms */
  const leaderExited = ms => new Promise(r => {
    if (leaderDone()) { r(true); return; }
    const t = setTimeout(() => r(false), ms);
    proc.once('exit', () => { clearTimeout(t); r(true); });
  });
  /** @param {number} ms */
  const groupGone = async ms => {
    const until = Date.now() + ms;
    for (;;) {
      const probe = signal(pgid, 0);
      if (probe === 'gone') return true;
      if (probe === 'failed' || Date.now() >= until) return false;
      await new Promise(r => setTimeout(r, 100));
    }
  };
  if (!leaderDone()) {
    if (signal(pgid, 'SIGTERM') === 'failed') return false;
    await leaderExited(10000);
  }
  // Leader gone or not: kill whatever is left of the group, then require confirmation.
  if (signal(pgid, 'SIGKILL') === 'failed') return false;
  const exited = await leaderExited(5000);
  return exited && (await groupGone(5000));
}

/**
 * Evidence lives in a fresh per-run directory below --evidence; every file is created exclusively,
 * so an existing file or symlink is never overwritten or followed.
 * @param {string} parent @param {string} runId @returns {string}
 */
function createEvidenceDir(parent, runId) {
  const st = fs.lstatSync(parent, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isDirectory())) fail('unsafe_evidence', 'evidence path is not a real directory');
  // Work on the canonical destination (already isolation-checked by the caller): create each missing
  // component one at a time, never recursively through something that could be swapped for a link.
  const target = canonical(parent);
  /** @type {string[]} */
  const missing = [];
  let head = target;
  while (!fs.existsSync(head)) { missing.unshift(path.basename(head)); head = path.dirname(head); }
  for (const name of missing) {
    head = path.join(head, name);
    fs.mkdirSync(head, { mode: 0o700 });
    const created = fs.lstatSync(head);
    if (created.isSymbolicLink() || !created.isDirectory()) fail('unsafe_evidence', 'evidence component is not a real directory');
  }
  const dir = path.join(target, `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId.slice(0, 8)}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  if (real(dir) !== dir) fail('unsafe_evidence', 'evidence run directory does not resolve to itself');
  return dir;
}

/** @param {string} dir @param {string} name @param {string} content */
const writeEvidence = (dir, name, content) => {
  const fd = fs.openSync(path.join(dir, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeSync(fd, content); } finally { fs.closeSync(fd); }
};

/** @param {string[]} argv @returns {RunArgs} */
function parseArgs(argv) {
  /** @type {Partial<RunArgs> & { known: number, timeoutMs: number }} */
  const args = { known: 5, timeoutMs: 180000 };
  for (let i = 0; i < argv.length; i += 2) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (v === undefined) fail('usage', `missing value for ${k}`);
    if (k === '--source') args.source = path.resolve(v);
    else if (k === '--evidence') args.evidence = path.resolve(v);
    else if (k === '--known') args.known = Number(v);
    else if (k === '--also') args.also = [...(args.also ?? []), v];
    else if (k === '--timeout-ms') args.timeoutMs = Number(v);
    else fail('usage', `unknown argument ${k}`);
  }
  if (!args.source || !args.evidence) fail('usage', 'usage: restore-check.mjs --source <dir> --evidence <dir> [--known 5]');
  if (!Number.isInteger(args.known) || args.known < 1 || args.known > 50) fail('usage', '--known must be 1..50');
  return /** @type {RunArgs} */ (args);
}

/** @param {string} dir */
function removeOwnTmp(dir) {
  // Only ever removes the mkdtemp directory this run created.
  if (path.dirname(real(dir)) === real(os.tmpdir()) && path.basename(dir).startsWith(TMP_PREFIX)) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * @param {RunArgs} args
 * @param {{ realData?: RealInstall, daemonEntry?: string, signal?: typeof signalGroup }} [deps]
 * @returns {Promise<RunResult>}
 */
export async function run({ source, evidence, known, timeoutMs, also = [] }, { realData = realInstall(), daemonEntry = path.join(REPO_ROOT, 'dist', 'daemon-bootstrap.js'), signal = signalGroup } = {}) {
  /** @type {RunResult} */
  const result = { runId: randomUUID(), startedAt: new Date().toISOString(), checks: {}, known: [] };
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
  const dataDir = path.join(tmpHome, '.neuromcp');
  const dbPath = path.join(dataDir, 'memory.db');
  const wikiDir = path.join(dataDir, 'wiki');
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let child;
  /** @type {string | undefined} */
  let evidenceDir;
  try {
    const port = await freePort();
    const resolved = { home: tmpHome, dbPath, wikiDir, evidenceDir: evidence, port };
    result.resolved = { ...resolved, realDataDir: realData.dataDir, realPorts: realData.ports };
    assertIsolated(resolved, realData);
    if (isInside(source, tmpHome)) fail('not_isolated', 'source lies inside the temporary HOME');
    result.checks.isolated = true;
    // Only now, after every isolation rule passed, is anything written to the evidence location.
    evidenceDir = createEvidenceDir(evidence, result.runId);
    result.evidenceDir = evidenceDir;

    const manifest = { ...snapshot(source), extra: snapshotExtra(also) };
    writeEvidence(evidenceDir, 'manifest.json', JSON.stringify(manifest, null, 1));
    result.manifest = { dbSha256: manifest.db.sha256, dbBytes: manifest.db.bytes, wikiFiles: manifest.wiki.length, extraEntries: manifest.extra.length };

    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(source, 'memory.db'), dbPath);
    for (const f of manifest.wiki) {
      fs.mkdirSync(path.dirname(path.join(wikiDir, f.path)), { recursive: true });
      fs.copyFileSync(path.join(source, 'wiki', f.path), path.join(wikiDir, f.path));
    }
    const mismatches = verifyRestore(manifest, dbPath, wikiDir);
    if (mismatches.length) fail('hash_mismatch', `restored copy differs: ${mismatches.slice(0, 5).join(', ')}`);
    result.checks.hashesEqual = true;

    const { default: Database } = await import('better-sqlite3');
    const db = new Database(dbPath);
    /** @type {KnownMemory[]} */
    let picks;
    try {
      const integrity = db.prepare('PRAGMA integrity_check').pluck().all();
      if (integrity.length !== 1 || integrity[0] !== 'ok') fail('integrity', `integrity_check: ${integrity.slice(0, 3).join('; ')}`);
      picks = /** @type {KnownMemory[]} */ (db.prepare(KNOWN_MEMORIES_SQL).all(known));
    } finally { db.close(); }
    result.checks.integrity = 'ok';
    if (picks.length < known) fail('too_few_memories', `only ${picks.length} eligible memories in the source`);

    /** @type {Record<string, string>} */
    const env = { HOME: tmpHome, PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', NEUROMCP_DB_PATH: dbPath, NEUROMCP_WIKI_DIR: wikiDir,
      NEUROMCP_DAEMON_PORT: String(port), NEUROMCP_DAEMON_HOST: '127.0.0.1', NEUROMCP_AUTO_CONSOLIDATE: 'false', NEUROMCP_ENTITY_EXTRACTION: 'false', NEUROMCP_LOG_LEVEL: 'warn' };
    for (const k of PASS_ENV) { const v = process.env[k]; if (v !== undefined) env[k] = v; }
    const nonce = randomBytes(16).toString('hex');
    env.NEUROMCP_HEALTH_NONCE = nonce;
    const log = fs.openSync(path.join(evidenceDir, 'daemon.log'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    child = spawn(process.execPath, [daemonEntry], { cwd: tmpHome, env, stdio: ['ignore', log, log], detached: true });
    fs.closeSync(log);
    const deadline = Date.now() + timeoutMs;
    await waitOwnListener(port, child, deadline);
    result.checks.ownListener = true;
    const base = `http://127.0.0.1:${port}`;
    const health = await waitHealthy(base, child, deadline, nonce);
    result.checks.health = { status: health.status, version: health.version, nonceMatched: true };

    for (const m of picks) {
      const q = new URLSearchParams({ q: queryFor(m.content), namespace: m.namespace, limit: '10' });
      const r = await getJson(`${base}/api/search?${q}`, 60000);
      const ids = Array.isArray(r.json?.results) ? r.json.results.map((/** @type {{ id: string }} */ x) => x.id) : [];
      result.known.push({ id: m.id, status: r.status, rank: ids.indexOf(m.id) + 1 || null });
    }
    const found = result.known.filter(k => k.rank !== null && k.rank <= MAX_RANK).length;
    result.checks.knownFound = `${found}/${picks.length}`;
    if (found !== picks.length) fail('known_not_found', `only ${found}/${picks.length} known memories in the top ${MAX_RANK}`);
    result.ok = true;
  } catch (error) {
    const e = /** @type {{ code?: string, message?: string }} */ (error);
    result.ok = false;
    result.error = { code: e.code ?? 'internal', message: e.message ?? String(error) };
  } finally {
    const stopped = child ? await stopDaemon(child, signal) : true;
    if (fs.existsSync(dbPath) && result.manifest) result.dbChangedByDaemon = sha256File(dbPath) !== result.manifest.dbSha256;
    if (stopped) removeOwnTmp(tmpHome);
    else { result.tmpRetained = tmpHome; if (result.ok) { result.ok = false; result.error = { code: 'daemon_not_stopped', message: 'daemon exit not observed; temporary HOME retained' }; } }
    result.finishedAt = new Date().toISOString();
    if (evidenceDir) writeEvidence(evidenceDir, 'result.json', JSON.stringify(result, null, 1));
  }
  return result;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try {
    const result = await run(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify({ ok: result.ok, checks: result.checks, error: result.error }, null, 1)}\n`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    const e = /** @type {{ code?: string, message?: string }} */ (error);
    process.stderr.write(`restore-check: ${e.code ?? 'internal'}: ${e.message ?? String(error)}\n`);
    process.exitCode = 2;
  }
}
