/** Install the packed package outside the checkout, then use the installed MCP CLI. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
let client;
const connect = async () => {
  client = new Client({ name: 'package-smoke', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(prefix, 'node_modules', 'neuromcp', 'bin', 'neuromcp.mjs')],
    cwd: prefix,
    stderr: 'inherit',
    env,
  }));
};
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 45_000 });
  assert.equal(result.isError ?? false, false, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
};

try {
  assert(npm, 'Run via npm run test:package');
  mkdirSync(home);
  mkdirSync(prefix);
  writeFileSync(npmrc, '');
  writeFileSync(npmEnv.npm_config_globalconfig, '');
  const pack = spawnSync(process.execPath, [npm, 'pack', '--json', '--pack-destination', root], {
    env: npmEnv,
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(pack.status, 0, pack.stderr || String(pack.error));
  const [{ filename }] = JSON.parse(pack.stdout);
  const tarball = join(root, filename);
  const install = spawnSync(process.execPath, [npm, 'install', '--no-audit', '--no-fund', '--save-exact', tarball], {
    cwd: prefix,
    env: npmEnv,
    stdio: 'inherit',
    timeout: 240_000,
  });
  assert.equal(install.status, 0, String(install.error ?? install.signal ?? 'npm install failed'));
  const content = 'Acme smoke: the preferred delivery color is violet.';
  await connect();
  assert.equal(client.getServerVersion()?.version, version);
  const list = await client.listTools();
  assert(list.tools.some(tool => tool.name === 'search_memory'));
  const stats = await call('memory_stats', { namespace: 'package-smoke' });
  assert.equal(stats.embeddings.status, 'ok', JSON.stringify(stats.embeddings));
  assert.equal(stats.embeddings.vector_search, 'enabled');
  const stored = await call('store_memory', { content, namespace: 'package-smoke', source: 'user' });
  assert.equal(typeof stored.id, 'string', JSON.stringify(stored));
  await client.close();
  await connect();
  const found = await call('search_memory', { query: 'preferred delivery color', namespace: 'package-smoke' });
  assert(found.results.some(row => row.id === stored.id && row.content === content), JSON.stringify(found));
  const digest = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  process.stdout.write(`npm archive ${filename} sha256 ${digest}: install, MCP start, store and recall after restart passed\n`);
} finally {
  await client?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
