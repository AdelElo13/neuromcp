#!/usr/bin/env node
/**
 * no-personal-defaults — plan v4.1 §0.G: nothing of one user's installation in product code, defaults, tests,
 * fixtures or prompts.
 *
 *   node scripts/no-personal-defaults.mjs portable [--root DIR]
 *     Every CI, forks included. A neutral built-in set: absolute home paths (/Users/<name>, /home/<name>) other than
 *     neutral placeholders, and the running user's own absolute home directory. Explicitly NOT the full acceptance.
 *
 *   node scripts/no-personal-defaults.mjs full [--root DIR]
 *     Maintainer/release CI and local acceptance. Portable checks plus the forbidden tokens (names, paths, ports) read
 *     from NEUROMCP_FORBIDDEN_TOKENS_FILE, which must be an absolute path OUTSIDE the scanned repository, readable and
 *     non-empty. Fails when it is missing, unreadable, empty or inside the repository. Token text is never printed:
 *     findings name file, line, column and the token's number in that file.
 *
 * Scope: every file git tracks or would track (untracked, not ignored). Binary files (a NUL byte) and tracked files
 * deleted in the work tree are skipped and counted; a symlink is scanned by its link text; any other file that cannot
 * be read fails the gate (exit 2) — never skipped silently. Product surfaces are the default. Exceptions are exact:
 * RESEARCH_DOCS (one research document per entry, with its reason) and RELEASE_ARTIFACTS (exact path AND the pinned
 * sha256 of the released bytes; other bytes are a finding). Their findings are reported but do not fail the gate.
 *
 * Exit: 0 clean, 1 product findings, 2 configuration error.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Exact exceptions only — never a prefix (Codex review of 7f3c3d9). Research documents describe one measured
// installation as a diagnosis (plan v4.1 §0.G "Feitenonderzoek ≠ product"): listed one by one.
// Empty in the public tree: research documents about one measured installation are not published.
export const RESEARCH_DOCS = new Map([]);
// Byte-identical copies of hooks as released in v0.29.5 (git show v0.29.5:templates/hooks/…): the upgrade tests need
// those exact bytes. Exempt only while their sha256 is the released one; any other bytes are a failure.
export const RELEASE_ARTIFACTS = new Map([
  ['tests/fixtures/hooks/neuromcp-auto-capture-0.29.5.js', '256cd66070c3d95cae81034f520afb45e688733a9c79071f259c9d3739f69018'],
  ['tests/fixtures/hooks/neuromcp-persist-0.29.5.cjs', '77f22721df85f0b80389f9ceb6b62f79f5dbfdb1ac1a5ba7abd1ce37bf769c41'],
]);

// Approved governance evidence is not a product default. Exempt only the exact approved bytes.
// Empty in the public tree: no frozen review document is published.
export const FROZEN_REVIEW_DOCS = new Map([]);

// Placeholder user names that are neutral in examples and docs.
export const NEUTRAL_USERS = new Set(['user', 'username', 'you', 'yourname', 'me', 'example', 'name', 'runner', 'someone', 'jane', 'john', 'x']);

const HOME_PATH_RE = /(?:^|[^A-Za-z0-9_])(\/(?:Users|home)\/([A-Za-z0-9._-]+))/g;

/** @typedef {{ file: string, line: number, col: number, kind: string, detail: string, surface: string }} Finding */

/** @param {string} root @param {string[]} args @returns {string[] | null} */
function gitList(root, args) {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '-z', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return [...new Set(out.split('\0').filter(Boolean))].sort();
  } catch {
    return null;
  }
}

/** Tracked files deleted in the work tree: intentionally gone, not product any more. @param {string} root */
export function deletedFiles(root) {
  return new Set(gitList(root, ['--deleted']) || []);
}

/** @param {string} root @returns {string[]} */
export function listFiles(root) {
  const listed = gitList(root, ['--cached', '--others', '--exclude-standard']);
  if (listed) return listed;
  /** @type {string[]} */
  const files = [];
  /** @param {string} dir */
  const walk = (dir) => {
    for (const d of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (d.name === '.git' || d.name === 'node_modules') continue;
      const rel = dir ? `${dir}/${d.name}` : d.name;
      if (d.isDirectory()) walk(rel); else if (d.isFile() || d.isSymbolicLink()) files.push(rel);
    }
  };
  walk('');
  return files.sort();
}

/** @param {string} rel @param {Buffer} buf */
export function classify(rel, buf) {
  if (RESEARCH_DOCS.has(rel)) return { surface: 'research', reason: RESEARCH_DOCS.get(rel) };
  const pinned = RELEASE_ARTIFACTS.get(rel) ?? FROZEN_REVIEW_DOCS.get(rel);
  if (pinned) {
    return createHash('sha256').update(buf).digest('hex') === pinned
      ? { surface: 'research', reason: 'verbatim approved artifact (sha256 pinned)' }
      : { surface: 'product', changedArtifact: true };
  }
  return { surface: 'product' };
}

/**
 * Bytes of a listed path: a symlink's own link text (never followed), a regular file's content. Throws when a path
 * that should be readable is not — the gate fails closed instead of skipping it.
 * @param {string} abs @returns {Buffer}
 */
function readBytes(abs) {
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return Buffer.from(fs.readlinkSync(abs));
  return fs.readFileSync(abs);
}

/** @param {string | undefined} file @param {string} root @returns {string[]} */
export function loadTokens(file, root) {
  if (!file) throw new ConfigError('NEUROMCP_FORBIDDEN_TOKENS_FILE is not set');
  if (!path.isAbsolute(file)) throw new ConfigError('NEUROMCP_FORBIDDEN_TOKENS_FILE must be an absolute path');
  let real;
  try { real = fs.realpathSync(file); } catch { throw new ConfigError('NEUROMCP_FORBIDDEN_TOKENS_FILE does not exist'); }
  const realRoot = fs.realpathSync(root);
  if (real === realRoot || real.startsWith(realRoot + path.sep)) {
    throw new ConfigError('NEUROMCP_FORBIDDEN_TOKENS_FILE must live outside the repository');
  }
  let text;
  try { text = fs.readFileSync(real, 'utf8'); } catch { throw new ConfigError('NEUROMCP_FORBIDDEN_TOKENS_FILE is not readable'); }
  const tokens = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!tokens.length) throw new ConfigError('NEUROMCP_FORBIDDEN_TOKENS_FILE is empty');
  return tokens;
}

export class ConfigError extends Error {}

/** @param {string} token */
function tokenMatcher(token) {
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Word-like tokens match as whole words (so a short name never matches inside another word); others literally.
  return /^[A-Za-z0-9_-]+$/.test(token) ? new RegExp(`(?<![A-Za-z0-9_])${esc}(?![A-Za-z0-9_])`, 'gi') : new RegExp(esc, 'gi');
}

/** @type {{ deleted: number, binary: number, unreadable: string[] }} */
export const stats = { deleted: 0, binary: 0, unreadable: [] };

/**
 * @param {string} root
 * @param {{ tokens?: string[] | null, home?: string }} [opts]
 * @returns {Finding[]}
 */
export function scan(root, { tokens = null, home = os.homedir() } = {}) {
  /** @type {Finding[]} */
  const findings = [];
  const matchers = (tokens || []).map(tokenMatcher);
  const homeReal = home && home.length > 1 && !NEUTRAL_USERS.has(path.basename(home)) ? home : null;
  const gone = deletedFiles(root);
  stats.deleted = 0; stats.binary = 0; stats.unreadable = [];
  for (const rel of listFiles(root)) {
    if (gone.has(rel)) { stats.deleted += 1; continue; }
    /** @type {Buffer} */
    let buf;
    try { buf = readBytes(path.join(root, rel)); } catch { stats.unreadable.push(rel); continue; }
    if (buf.includes(0)) { stats.binary += 1; continue; }
    const { surface, changedArtifact } = classify(rel, buf);
    if (changedArtifact) findings.push({ file: rel, line: 0, col: 0, kind: 'historical-artifact-changed', detail: '(bytes differ from the pinned release)', surface });
    const text = buf.toString('utf8');
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(HOME_PATH_RE)) {
        if (!NEUTRAL_USERS.has(m[2].toLowerCase())) {
          findings.push({ file: rel, line: i + 1, col: m.index + m[0].indexOf(m[1]) + 1, kind: 'home-path', detail: m[1], surface });
        }
      }
      if (homeReal) {
        let at = line.indexOf(homeReal);
        while (at >= 0) {
          const end = at + homeReal.length;
          if (!/[A-Za-z0-9_]/.test(line[end] || '')) {
            findings.push({ file: rel, line: i + 1, col: at + 1, kind: 'own-home', detail: '(this machine\'s home directory)', surface });
          }
          at = line.indexOf(homeReal, end);
        }
      }
      matchers.forEach((rx, t) => {
        rx.lastIndex = 0;
        for (const m of line.matchAll(rx)) findings.push({ file: rel, line: i + 1, col: m.index + 1, kind: 'token', detail: `token #${t + 1}`, surface });
      });
    });
  }
  return findings;
}

/** @param {string[]} argv */
function main(argv) {
  const mode = argv[0];
  const rootArg = argv.indexOf('--root');
  const root = path.resolve(rootArg >= 0 ? argv[rootArg + 1] : process.cwd());
  if (mode !== 'portable' && mode !== 'full') {
    console.error('usage: no-personal-defaults.mjs portable|full [--root DIR]');
    return 2;
  }
  /** @type {string[] | null} */
  let tokens = null;
  if (mode === 'full') {
    try { tokens = loadTokens(process.env.NEUROMCP_FORBIDDEN_TOKENS_FILE, root); } catch (e) {
      if (e instanceof ConfigError) { console.error(`no-personal-defaults:full — ${e.message}`); return 2; }
      throw e;
    }
  }
  const findings = scan(root, { tokens });
  if (stats.unreadable.length) {
    for (const rel of stats.unreadable) console.error(`no-personal-defaults:${mode} — unreadable: ${rel}`);
    console.error(`no-personal-defaults:${mode} — ${stats.unreadable.length} product file(s) could not be read; failing closed`);
    return 2;
  }
  const product = findings.filter((f) => f.surface === 'product');
  const research = findings.filter((f) => f.surface === 'research');
  // Portable findings may show the neutral path; token findings never show the token text.
  /** @param {Finding} f */
  const show = (f) => `${f.file}:${f.line}:${f.col} ${f.kind} ${f.detail}`;
  for (const f of product) console.log(`FAIL ${show(f)}`);
  if (research.length) {
    const files = [...new Set(research.map((f) => f.file))];
    console.log(`research/historical documents (reported, not product): ${research.length} finding(s) in ${files.length} file(s): ${files.join(', ')}`);
  }
  console.log(`no-personal-defaults:${mode} — ${listFiles(root).length} files listed (${stats.binary} binary skipped, ` +
    `${stats.deleted} deleted skipped), ${product.length} product finding(s)` + (tokens ? `, ${tokens.length} external token(s)` : ''));
  return product.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('no-personal-defaults.mjs')) {
  process.exit(main(process.argv.slice(2)));
}
