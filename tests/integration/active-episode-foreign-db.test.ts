import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { setupTestDb, teardownTestDb, type TestContext } from '../helpers/index.js';
import { createServer } from '../../src/server.js';
import { readActive, setActiveStateDir, writeActive } from '../../src/episode/active-state.js';

/**
 * T1 (phase 0.1 R5-7): an active-episode marker is a per-user file, but episodes live per database. A marker whose
 * episode does not exist in THIS database (another database, another test, a stale live marker) must never make
 * store_memory reference it - that failed with a FOREIGN KEY error instead of the JSON payload.
 */
describe('store_memory with an active-episode marker from another database', () => {
  let ctx: TestContext;
  let client: Client;
  let stateDir: string;

  beforeEach(async () => {
    ctx = setupTestDb();
    stateDir = mkdtempSync(join(tmpdir(), 'neuromcp-foreign-marker-'));
    setActiveStateDir(stateDir);
    const server = createServer({ db: ctx.db, vecStore: ctx.vecStore, embedder: ctx.embedder, config: ctx.config,
      logger: ctx.logger, metrics: ctx.metrics });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'foreign-marker-test', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
    setActiveStateDir(null);
    rmSync(stateDir, { recursive: true, force: true });
    teardownTestDb(ctx);
  });

  it('a live marker naming an episode of another database falls back to the ambient episode; the store succeeds', async () => {
    writeActive({ episode_id: 'f0reign0episode0id00000000000000', started_at: new Date().toISOString(), pid: process.pid,
      namespace: ctx.config.defaultNamespace });
    const res = await client.callTool({ name: 'store_memory', arguments: { content: 'stores never fail on a foreign marker' } });
    const text = (res as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? '';
    const payload = JSON.parse(text) as { id?: string };
    expect(payload.id).toBeTruthy();
    const row = ctx.db.prepare('SELECT episode_id FROM memories WHERE id = ?').get(payload.id) as { episode_id: string | null };
    expect(row.episode_id).not.toBe('f0reign0episode0id00000000000000');
    expect(row.episode_id).toBeTruthy();
    // the foreign marker stays intact for its own database (only this store ignores it)
    expect(readActive()?.episode_id).toBe('f0reign0episode0id00000000000000');
  });

  it('an explicit episode_id keeps its existing behaviour (no silent fallback)', async () => {
    const res = await client.callTool({ name: 'store_memory', arguments: { content: 'explicit episode', episode_id: 'f0reign0episode0id00000000000000' } });
    const text = (res as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? '';
    expect(text).toMatch(/FOREIGN KEY/);
  });

  it('no test reads the live marker: the per-worker state dir is set and is not the home directory', () => {
    expect(process.env.NEUROMCP_STATE_DIR).toBeTruthy();
    expect(process.env.NEUROMCP_STATE_DIR).not.toBe(join(homedir(), '.neuromcp'));
  });
});
