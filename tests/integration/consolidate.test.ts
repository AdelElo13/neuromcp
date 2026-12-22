import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setupTestDb, teardownTestDb, insertTestMemory } from '../helpers/index.js';
import type { TestContext } from '../helpers/index.js';
import { storeMemory } from '../../src/tools/store.js';
import { consolidate } from '../../src/tools/consolidate.js';

describe('consolidate', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = setupTestDb();
  });

  afterEach(() => {
    teardownTestDb(ctx);
  });

  it('dry run returns a plan with summary', () => {
    insertTestMemory(ctx, { content: 'some memory' });

    const output = consolidate(
      { commit: false },
      ctx.db,
      ctx.vecStore,
      ctx.embedder,
      ctx.config,
      ctx.logger,
      ctx.metrics,
    );

    expect(output.type).toBe('plan');
    if (output.type === 'plan') {
      expect(output.plan.operation_id).toBeDefined();
      expect(output.plan.summary).toBeDefined();
      expect(output.plan.summary.merge_count).toBeGreaterThanOrEqual(0);
      expect(output.plan.summary.decay_count).toBeGreaterThanOrEqual(0);
      expect(output.plan.summary.prune_count).toBeGreaterThanOrEqual(0);
      expect(output.plan.summary.sweep_count).toBeGreaterThanOrEqual(0);
    }
  });

  it('commit executes the plan and returns result', async () => {
    // Create an expired memory so there is something to sweep
    const pastDate = new Date(Date.now() - 86_400_000).toISOString();
    insertTestMemory(ctx, {
      content: 'expired',
      expires_at: pastDate,
    });

    const output = consolidate(
      { commit: true },
      ctx.db,
      ctx.vecStore,
      ctx.embedder,
      ctx.config,
      ctx.logger,
      ctx.metrics,
    );

    expect(output.type).toBe('result');
    if (output.type === 'result') {
      expect(output.result.operation_id).toBeDefined();
      expect(output.result.swept).toBe(1);
    }

    // Verify the memory is now tombstoned
    const row = ctx.db
      .prepare('SELECT is_deleted FROM memories WHERE content = ?')
      .get('expired') as { is_deleted: number };
    expect(row.is_deleted).toBe(1);
  });

  it('dedup merges similar memories', async () => {
    // Store two very similar memories via the real store path to get embeddings
    const deps = {
      db: ctx.db,
      vecStore: ctx.vecStore,
      embedder: ctx.embedder,
      logger: ctx.logger,
      metrics: ctx.metrics,
      config: { ...ctx.config, dedupThreshold: 0.999 }, // Very high so store doesn't dedup
    };

    await storeMemory({ content: 'the quick brown fox jumps over the lazy dog' }, deps);
    await storeMemory({ content: 'the quick brown fox jumps over the lazy cat' }, deps);

    // Use a low threshold so these get merged during consolidation
    const output = consolidate(
      { commit: true, similarity_threshold: 0.5 },
      ctx.db,
      ctx.vecStore,
      ctx.embedder,
      ctx.config,
      ctx.logger,
      ctx.metrics,
    );

    expect(output.type).toBe('result');
    if (output.type === 'result') {
      expect(output.result.merged).toBeGreaterThanOrEqual(1);
    }

    // One should be tombstoned
    const tombstoned = ctx.db
      .prepare('SELECT COUNT(*) as cnt FROM memories WHERE is_deleted = 1')
      .get() as { cnt: number };
    expect(tombstoned.cnt).toBeGreaterThanOrEqual(1);
  });

  it('decay reduces importance of old unaccessed memories', () => {
    // Insert a memory created long ago with no access
    const oldDate = new Date(Date.now() - 90 * 86_400_000).toISOString();
    insertTestMemory(ctx, {
      content: 'old memory',
      importance: 0.8,
      created_at: oldDate,
      last_accessed_at: null,
      source: 'auto',
      source_trust: 'medium',
    });

    const output = consolidate(
      { commit: true, decay_lambda: 0.05 },
      ctx.db,
      ctx.vecStore,
      ctx.embedder,
      ctx.config,
      ctx.logger,
      ctx.metrics,
    );

    expect(output.type).toBe('result');
    if (output.type === 'result') {
      expect(output.result.decayed).toBeGreaterThanOrEqual(1);
    }

    // v14: decay writes effective_importance; the user importance column is
    // never system-mutated.
    const row = ctx.db
      .prepare('SELECT importance, effective_importance FROM memories WHERE content = ?')
      .get('old memory') as { importance: number; effective_importance: number | null };
    expect(row.importance).toBe(0.8);
    expect(row.effective_importance).not.toBeNull();
    expect(row.effective_importance!).toBeLessThan(0.8);
  });

  it('logs consolidation actions', () => {
    const pastDate = new Date(Date.now() - 86_400_000).toISOString();
    insertTestMemory(ctx, { content: 'expired2', expires_at: pastDate });

    consolidate(
      { commit: true },
      ctx.db,
      ctx.vecStore,
      ctx.embedder,
      ctx.config,
      ctx.logger,
      ctx.metrics,
    );

    const logs = ctx.db
      .prepare('SELECT COUNT(*) as cnt FROM consolidation_log')
      .get() as { cnt: number };
    expect(logs.cnt).toBeGreaterThanOrEqual(1);
  });

  const commit = (options: Record<string, unknown> = {}) => consolidate(
    { commit: true, ...options }, ctx.db, ctx.vecStore, ctx.embedder, ctx.config, ctx.logger, ctx.metrics);
  const count = (sql: string) => (ctx.db.prepare(sql).get() as { c: number }).c;
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

  it('logs one decay row per run, not one per memory', () => {
    for (let i = 0; i < 5; i++) {
      insertTestMemory(ctx, { content: `old ${i}`, importance: 0.8, created_at: daysAgo(20) });
    }
    commit({ decay_lambda: 0.05 });
    const logs = ctx.db.prepare("SELECT reason FROM consolidation_log WHERE action = 'decay'").all();
    expect(logs).toEqual([{ reason: 'importance decayed for 5 memories' }]);
  });

  it('commit purges expired tombstones and old decay rows, and keeps recent ones and lineage', () => {
    insertTestMemory(ctx, { content: 'gone', is_deleted: 1, tombstoned_at: daysAgo(31) });
    insertTestMemory(ctx, { content: 'recent', is_deleted: 1, tombstoned_at: daysAgo(5) });
    const log = ctx.db.prepare(
      'INSERT INTO consolidation_log (id, operation_id, action, created_at) VALUES (?, ?, ?, ?)');
    log.run('a', 'op', 'decay', daysAgo(31));
    log.run('b', 'op', 'decay', daysAgo(5));
    log.run('c', 'op', 'merge', daysAgo(31));
    commit();
    expect(ctx.db.prepare('SELECT content FROM memories WHERE is_deleted = 1').all()).toEqual([{ content: 'recent' }]);
    expect(ctx.db.prepare("SELECT id FROM consolidation_log WHERE operation_id = 'op' ORDER BY id").all())
      .toEqual([{ id: 'b' }, { id: 'c' }]);
  });

  it('never merges wiki rows: the indexer owns them and would insert them again', () => {
    const vector = new Float32Array(ctx.embedder.dimensions).fill(1 / Math.sqrt(ctx.embedder.dimensions));
    for (const [content, source] of [['w1', 'wiki'], ['w2', 'wiki'], ['f1', 'auto'], ['f2', 'auto']] as const) {
      ctx.vecStore.upsert(insertTestMemory(ctx, { content, source }), vector);
    }
    commit();
    expect(count("SELECT COUNT(*) c FROM memories WHERE is_deleted = 0 AND source = 'wiki'")).toBe(2);
    expect(count("SELECT COUNT(*) c FROM memories WHERE is_deleted = 0 AND source = 'auto'")).toBe(1);
  });
});
