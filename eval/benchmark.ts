import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupTestDb, teardownTestDb, insertTestMemory } from '../tests/helpers/index.js';
import { searchMemory } from '../src/tools/search.js';
import { z } from 'zod';
import { recallAtK, reciprocalRank } from './metrics.js';
import type { TrustLevel } from '../src/types.js';

// ---------------------------------------------------------------------------
// Fixture Types
// ---------------------------------------------------------------------------

interface FixtureMemory {
  readonly id: string;
  readonly content: string;
  readonly namespace?: string;
  readonly category?: string;
  readonly tags?: readonly string[];
  readonly source_trust?: TrustLevel;
  readonly is_tombstoned?: boolean;
  readonly valid_from?: string | null;
  readonly valid_to?: string | null;
}

interface FixtureQuery {
  readonly query: string;
  readonly valid_at?: string;
  readonly namespace?: string;
  readonly min_trust?: TrustLevel | null;
  readonly expected_ids: readonly string[];
  readonly excluded_ids?: readonly string[];
  readonly description?: string;
}

interface Fixture {
  readonly memories: readonly FixtureMemory[];
  readonly queries: readonly FixtureQuery[];
}

// ---------------------------------------------------------------------------
// Metric Types
// ---------------------------------------------------------------------------

export interface QueryResult {
  readonly query: string;
  readonly expectedIds: readonly string[];
  readonly returnedIds: readonly string[];
  readonly excludedIds: readonly string[];
  readonly recall5: number | null;
  readonly recall10: number | null;
  readonly mrr: number | null;
  readonly hit: boolean | null;
  readonly exclusionViolations: readonly string[];
  readonly latencyMs: number;
}

export interface BenchmarkResult {
  readonly fixture: string;
  readonly queryResults: readonly QueryResult[];
  readonly recall5: number | null;
  readonly recall10: number | null;
  readonly mrr: number | null;
  readonly hitRate: number | null;
  readonly searchP95Ms: number | null;
  readonly exclusionPassRate: number | null;
}

// ---------------------------------------------------------------------------
// Metric Computation
// ---------------------------------------------------------------------------

const fixtureSchema = z.object({
  memories: z.array(z.object({
    id: z.string().min(1), content: z.string().min(1), namespace: z.string().optional(),
    valid_from: z.string().nullable().optional(), valid_to: z.string().nullable().optional(),
    category: z.string().optional(), tags: z.array(z.string()).optional(),
    source_trust: z.enum(['high', 'medium', 'low', 'unverified']).optional(), is_tombstoned: z.boolean().optional(),
  }).strict()),
  queries: z.array(z.object({
    query: z.string().min(1), valid_at: z.string().optional(), namespace: z.string().optional(),
    min_trust: z.enum(['high', 'medium', 'low', 'unverified']).nullable().optional(),
    expected_ids: z.array(z.string().min(1)), excluded_ids: z.array(z.string().min(1)).optional(),
    description: z.string().optional(),
  }).strict()),
}).strict();

function validateFixture(raw: unknown): Fixture {
  const parsed = fixtureSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid fixture: ${parsed.error.message}`);
  const fixture = parsed.data;
  const ids = new Set(fixture.memories.map(m => m.id));
  if (ids.size !== fixture.memories.length) throw new Error('Invalid fixture: duplicate memory ID');
  for (const query of fixture.queries) {
    const expected = query.expected_ids;
    const excluded = query.excluded_ids ?? [];
    if (!expected.length && !excluded.length) throw new Error('Invalid fixture: query has no assertions');
    if (new Set(expected).size !== expected.length || new Set(excluded).size !== excluded.length ||
        [...expected, ...excluded].some(id => !ids.has(id)) || expected.some(id => excluded.includes(id))) {
      throw new Error('Invalid fixture: duplicate, unknown or contradictory gold ID');
    }
  }
  return fixture;
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

// ---------------------------------------------------------------------------
// Benchmark Runner
// ---------------------------------------------------------------------------

export async function runBenchmark(fixturePath: string): Promise<BenchmarkResult> {
  const raw = readFileSync(fixturePath, 'utf-8');
  const fixture = validateFixture(JSON.parse(raw));

  // Set up a fresh database
  const ctx = setupTestDb();

  try {
    // Seed memories — insert directly and upsert embeddings
    for (const mem of fixture.memories) {
      const id = insertTestMemory(ctx, {
        id: mem.id,
        content: mem.content,
        namespace: mem.namespace ?? 'default',
        category: mem.category ?? 'general',
        tags: mem.tags ? [...mem.tags] : [],
        source_trust: mem.source_trust ?? 'medium',
        is_deleted: mem.is_tombstoned ? 1 : 0,
        valid_from: mem.valid_from ?? null, valid_to: mem.valid_to ?? null,
        tombstoned_at: mem.is_tombstoned ? new Date().toISOString() : null,
      });

      // Generate embedding and insert into vec store
      const embedding = await ctx.embedder.embed(mem.content);
      ctx.vecStore.upsert(id, embedding);

      // Sync to FTS
      const row = ctx.db
        .prepare('SELECT rowid FROM memories WHERE id = ?')
        .get(id) as { rowid: number };

      const tags = JSON.stringify(mem.tags ?? []);
      const category = mem.category ?? 'general';
      ctx.db
        .prepare(
          'INSERT INTO memories_fts (rowid, content, summary, tags, category) VALUES (?, ?, NULL, ?, ?)',
        )
        .run(row.rowid, mem.content, tags, category);
    }

    // Run queries
    const queryResults: QueryResult[] = [];

    for (const q of fixture.queries) {
      const start = performance.now();
      const results = await searchMemory(
        {
          query: q.query,
          valid_at: q.valid_at,
          namespace: q.namespace,
          limit: 10,
          min_trust: q.min_trust === null ? undefined : q.min_trust,
        },
        {
          db: ctx.db,
          vecStore: ctx.vecStore,
          embedder: ctx.embedder,
          logger: ctx.logger,
          metrics: ctx.metrics,
          config: ctx.config,
        },
      );
      const latencyMs = performance.now() - start;

      const returnedIds = results.map((r) => r.id);
      const excludedIds = q.excluded_ids ?? [];
      const exclusionViolations = excludedIds.filter((id) => returnedIds.includes(id));

      queryResults.push({
        query: q.query,
        expectedIds: [...q.expected_ids],
        returnedIds,
        excludedIds: [...excludedIds],
        recall5: q.expected_ids.length ? recallAtK(returnedIds, new Set(q.expected_ids), 5) : null,
        recall10: q.expected_ids.length ? recallAtK(returnedIds, new Set(q.expected_ids), 10) : null,
        mrr: q.expected_ids.length ? reciprocalRank(returnedIds, new Set(q.expected_ids)) : null,
        hit: q.expected_ids.length ? q.expected_ids.some((id) => returnedIds.includes(id)) : null,
        exclusionViolations,
        latencyMs,
      });
    }

    // Aggregate metrics
    const queriesWithExpected = queryResults.filter((q) => q.expectedIds.length > 0);
    const allQueries = queriesWithExpected;

    const avgRecall5 =
      queriesWithExpected.length > 0
        ? queriesWithExpected.reduce((s, q) => s + q.recall5!, 0) / queriesWithExpected.length
        : null;
    const avgRecall10 =
      queriesWithExpected.length > 0
        ? queriesWithExpected.reduce((s, q) => s + q.recall10!, 0) / queriesWithExpected.length
        : null;
    const avgMrr =
      queriesWithExpected.length > 0
        ? queriesWithExpected.reduce((s, q) => s + q.mrr!, 0) / queriesWithExpected.length
        : null;
    const hitRate =
      allQueries.length > 0
        ? allQueries.filter((q) => q.hit).length / allQueries.length
        : null;

    const latencies = queryResults.map((q) => q.latencyMs);
    const searchP95Ms = percentile(latencies, 95);

    const totalExclusions = queryResults.reduce((s, q) => s + q.excludedIds.length, 0);
    const violations = queryResults.reduce((s, q) => s + q.exclusionViolations.length, 0);
    const exclusionPassRate = totalExclusions > 0 ? 1 - violations / totalExclusions : null;

    return {
      // Repo-relative key (plan v4.1 §0.G): an absolute path tied the baseline to one machine.
      // fileURLToPath, not import.meta.dirname: CI also runs on Node 18, which lacks the latter.
      fixture: relative(dirname(fileURLToPath(import.meta.url)), resolve(fixturePath)),
      queryResults,
      recall5: avgRecall5,
      recall10: avgRecall10,
      mrr: avgMrr,
      hitRate,
      searchP95Ms,
      exclusionPassRate,
    };
  } finally {
    teardownTestDb(ctx);
  }
}
