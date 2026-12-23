/** Install the packed package outside the checkout, then use the installed MCP CLI. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = mkdtempSync(join(tmpdir(), 'neuromcp-package-'));
const home = join(root, 'home');
const prefix = join(root, 'install');
const model = join(root, 'model');
const npmrc = join(root, 'npmrc');
const npm = process.env.npm_execpath;
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const env = {
  HOME: home,
  USERPROFILE: home,
  PATH: process.env.PATH ?? '',
  NEUROMCP_MODEL_DIR: model,
  NEUROMCP_EMBEDDING_PROVIDER: 'onnx',
  NEUROMCP_HTTP_ENABLED: 'false',
  NEUROMCP_AUTO_CONSOLIDATE: 'false',
  NEUROMCP_CLAUDE_CODE_INTEGRATION: 'disabled',
};
const npmEnv = {
  ...process.env,
  ...env,
  npm_config_userconfig: npmrc,
  npm_config_globalconfig: join(root, 'global-npmrc'),
  npm_config_cache: join(root, 'npm-cache'),
};
const connect = async () => {
  const client = new Client({ name: 'package-smoke', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(prefix, 'node_modules', 'neuromcp', 'bin', 'neuromcp.mjs')],
    cwd: prefix,
    stderr: 'inherit',
    env,
  });
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    await transport.close();
    throw error;
  }
};
/** @param {Client} client @param {string} name @param {Record<string, unknown>} args @returns {Promise<unknown>} */
const call = async (client, name, args) => {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 45_000 });
  assert.equal(result.isError ?? false, false, JSON.stringify(result));
  const value = z.object({ content: z.array(z.object({ text: z.string() })).nonempty() }).parse(result);
  return JSON.parse(value.content[0].text);
};

try {
  assert(npm, 'Run via npm run test:package');
  mkdirSync(home);
  mkdirSync(prefix);
  writeFileSync(npmrc, '');
  writeFileSync(npmEnv.npm_config_globalconfig, '');
  const exactArchive = process.env.NEUROMCP_SMOKE_ARCHIVE;
  let tarball;
  if (exactArchive) {
    tarball = resolve(exactArchive);
  } else {
    assert(!process.env.NEUROMCP_SMOKE_SHA256, 'A release hash must have an explicit archive');
    const pack = spawnSync(process.execPath, [npm, 'pack', '--json', '--pack-destination', root], {
      env: npmEnv,
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(pack.status, 0, pack.stderr || String(pack.error));
    const [{ filename }] = JSON.parse(pack.stdout);
    tarball = join(root, filename);
  }
  const digest = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  if (exactArchive) {
    assert.match(process.env.NEUROMCP_SMOKE_SHA256 ?? '', /^[0-9a-f]{64}$/);
    assert.equal(digest, process.env.NEUROMCP_SMOKE_SHA256, 'Archive differs from release package');
  }
  const install = spawnSync(process.execPath, [npm, 'install', '--no-audit', '--no-fund', '--save-exact', tarball], {
    cwd: prefix,
    env: npmEnv,
    stdio: 'inherit',
    timeout: 240_000,
  });
  assert.equal(install.status, 0, String(install.error ?? install.signal ?? 'npm install failed'));
  const cursorDir = join(home, '.cursor');
  const config = join(cursorDir, 'mcp.json');
  const original = JSON.stringify({ mcpServers: { fixture: { command: 'untouched' } } });
  mkdirSync(cursorDir);
  writeFileSync(config, original);
  const initPath = join(prefix, 'node_modules', 'neuromcp', 'bin', 'init.mjs');
  for (const flags of [['--dry-run'], []]) {
    const init = spawnSync(process.execPath, [initPath, '--client', 'cursor', ...flags], {
      cwd: prefix, env: npmEnv, encoding: 'utf8', timeout: 45_000,
    });
    assert.equal(init.status, 0, init.stderr || String(init.error));
    if (flags.length) assert.equal(readFileSync(config, 'utf8'), original);
  }
  const configured = JSON.parse(readFileSync(config, 'utf8'));
  assert.equal(configured.mcpServers.fixture.command, 'untouched');
  assert(configured.mcpServers.neuromcp.args[0].endsWith('neuromcp.mjs'));
  const content = 'Acme smoke: the preferred delivery color is violet.';
  const first = await connect();
  let storedId;
  try {
    assert.equal(first.getServerVersion()?.version, version);
    const list = await first.listTools();
    assert(list.tools.some(tool => tool.name === 'search_memory'));
    const stats = z.object({ embeddings: z.object({ status: z.literal('ok'), vector_search: z.literal('enabled') }) });
    // The server starts before the model is there; vectors must work once it is.
    const deadline = Date.now() + 6 * 60_000;
    let current = await call(first, 'memory_stats', { namespace: 'package-smoke' });
    while (!stats.safeParse(current).success && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 2_000));
      current = await call(first, 'memory_stats', { namespace: 'package-smoke' });
    }
    stats.parse(current);
    const stored = await call(first, 'store_memory', { content, namespace: 'package-smoke', source: 'user' });
    storedId = z.object({ id: z.string().min(1) }).parse(stored).id;
  } finally { await first.close(); }
  const second = await connect();
  try {
    const found = await call(second, 'search_memory', { query: 'preferred delivery color', namespace: 'package-smoke' });
    const parsed = z.object({ results: z.array(z.object({ id: z.string(), content: z.string() })) }).parse(found);
    assert(parsed.results.some(row => row.id === storedId && row.content === content), JSON.stringify(found));
  } finally { await second.close(); }
  process.stdout.write(`npm archive ${basename(tarball)} sha256 ${digest}: install, setup, MCP start, store and recall after restart passed\n`);
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
