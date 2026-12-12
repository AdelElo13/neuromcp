import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ServerDeps } from '../server.js';
import { textResult, withDegradedNotice } from './types.js';
import { storeMemory } from '../tools/store.js';
import { ensureAmbientEpisode } from '../tools/episode.js';
import { activeEpisodeForNamespace } from '../episode/active-state.js';
import { searchMemory, searchMemoryDetailed, resolveMinSimilarity, toCompact, type SearchDiagnostics } from '../tools/search.js';
import { recallAnswer } from '../tools/recall-answer.js';
import { searchVerbatim } from '../tools/verbatim.js';
import { recallMemory } from '../tools/recall.js';
import { forgetMemory } from '../tools/forget.js';
import { consolidate } from '../tools/consolidate.js';
import { memoryStats } from '../tools/stats.js';
import { exportMemories, importMemories } from '../tools/admin.js';
import { backfillEmbeddings } from '../tools/backfill.js';
import { logRetrieval } from '../tools/attribution.js';
import { embeddingStatus } from '../embeddings/runtime.js';

export function registerCoreTools(server: McpServer, deps: ServerDeps): void {
  const { db, vecStore, embedder, config, logger, metrics, reranker } = deps;

  server.registerTool('store_memory', {
    description: 'Store a new memory with semantic deduplication, contradiction detection, surprise scoring, and entity extraction. Returns the memory ID, contradictions found (resolution supersede/coexist are claim-backed and recorded as graph edges; flag is heuristic-only and reported here but never stored in the graph), surprise score, and extracted entities.',
    inputSchema: {
      content: z.string().describe('The memory content to store'),
      namespace: z.string().optional().describe('Namespace to store in (default: config default)'),
      category: z.string().optional().describe('Category label (e.g. "code", "conversation", "fact")'),
      tags: z.array(z.string()).optional().describe('Tags for filtering'),
      importance: z.number().min(0).max(1).optional().describe('Importance score 0-1 (default: 0.5)'),
      source: z.enum(['user', 'auto', 'consolidation', 'claude-code', 'hook', 'error']).optional().describe('Source of the memory'),
      source_trust: z.enum(['high', 'medium', 'low', 'unverified']).optional().describe('Trust level'),
      project_id: z.string().optional().describe('Project identifier'),
      agent_id: z.string().optional().describe('Agent identifier'),
      metadata: z.record(z.unknown()).optional().describe('Arbitrary metadata'),
      expires_at: z.string().optional().describe('ISO 8601 expiration timestamp'),
      valid_from: z.string().optional().describe('ISO 8601 timestamp when this fact becomes valid (default: now)'),
      valid_to: z.string().optional().describe('ISO 8601 timestamp when this fact stops being valid'),
      episode_id: z.string().optional().describe('Episode ID to associate this memory with (from start_episode)'),
    },
  }, async (args) => {
    // Episode resolution order (v0.21.0 — Bug #7 fix):
    //   1. explicit args.episode_id (caller passed it) → wins, no override.
    //   2. active episode marker (~/.neuromcp/active-episode.json) — set by
    //      start_episode in this process, namespace-matched, pid-alive.
    //   3. ambient episode for the namespace (auto-grouping fallback).
    // Opt-out: NEUROMCP_DISABLE_AMBIENT_EPISODE=1 disables 2 AND 3.
    let effectiveArgs = args;
    if (!args.episode_id && process.env.NEUROMCP_DISABLE_AMBIENT_EPISODE !== '1') {
      try {
        const namespace = args.namespace ?? config.defaultNamespace;
        // The marker is per user, episodes are per database: a marker naming an episode that is not in THIS database
        // (another database, a stale marker) is ignored, never referenced (phase 0.1 T1: FOREIGN KEY failure).
        const marked = activeEpisodeForNamespace(namespace);
        const activeId = marked !== null
          && db.prepare('SELECT 1 FROM episodes WHERE id = ? AND namespace = ?').get(marked, namespace) !== undefined
          ? marked : null;
        if (marked !== null && activeId === null) {
          logger.warn('store', 'active-episode marker names an episode outside this database; using the ambient episode', { episode_id: marked });
        }
        const resolvedId = activeId ?? ensureAmbientEpisode(db, namespace);
        effectiveArgs = { ...args, episode_id: resolvedId };
      } catch (err) {
        logger.warn('store', 'episode resolution failed', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    const result = await storeMemory(effectiveArgs, { db, vecStore, embedder, logger, metrics, config });
    return textResult(withDegradedNotice(embedder, result));
  });

  server.registerTool('search_memory', {
    description: 'Search memories using hybrid vector + full-text search with RRF ranking, graph boost, and cognitive priming. Supports temporal queries (valid_at) to find what was true at a specific time.',
    inputSchema: {
      query: z.string().describe('Search query text'),
      namespace: z.string().optional().describe('Namespace to search (default: config default)'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results (default: 10)'),
      category: z.string().optional().describe('Filter by category'),
      tags: z.array(z.string()).optional().describe('Filter: all tags must be present'),
      min_importance: z.number().min(0).max(1).optional().describe('Minimum importance threshold'),
      min_trust: z.enum(['high', 'medium', 'low', 'unverified']).optional().describe('Minimum trust level'),
      after: z.string().optional().describe('Only memories created after this ISO timestamp'),
      before: z.string().optional().describe('Only memories created before this ISO timestamp'),
      hybrid: z.boolean().optional().describe('Use hybrid search (default: true)'),
      valid_at: z.string().optional().describe('ISO 8601 timestamp — only return memories valid at this time (temporal query)'),
      include_superseded: z.boolean().optional().describe('Include superseded / expired (window-closed) memories. Default false — only current facts. A valid_at query overrides this.'),
      graph_boost: z.boolean().optional().describe('Boost results connected via knowledge graph (default: true)'),
      episode_id: z.string().optional().describe('Filter by episode ID — only return memories from this episode'),
      explain: z.boolean().optional().describe('Include explanation metadata: trust reason, contradictions, temporal validity, claims, confidence breakdown (default: true)'),
      compact: z.boolean().optional().describe('Return a reduced 7-field projection per result (id, content, similarity_score, category, tags, importance, created_at) instead of all 37 DB fields. Default FALSE in 0.19 for semver-safe upgrade; will default TRUE in 1.0. Pass `compact: true` to opt in now.'),
      min_similarity: z.number().min(0).max(1).optional().describe('Relevance floor: drop results whose cosine similarity is below this and that have no keyword (FTS) or knowledge-graph hit, so an irrelevant query returns fewer than `limit` results. Embedder-specific; ~0.35–0.45 for nomic-embed-text. Default: NEUROMCP_MIN_SIMILARITY, else a calibrated per-embedder default (bge-m3: 0.45), else off. Pass 0 to disable.'),
    },
  }, async (args) => {
    const { results, diagnostics } = await searchMemoryDetailed(
      { ...args, min_similarity: resolveMinSimilarity(args.min_similarity, config, embedder.name) },
      { db, vecStore, embedder, logger, metrics, config, reranker },
    );
    // Only surfaced when something happened, so the common payload is unchanged.
    const diagnosticFields = (d: SearchDiagnostics): Record<string, unknown> => ({
      ...(d.degraded.length > 0 ? { degraded: d.degraded } : {}),
      ...(d.below_threshold_dropped > 0 ? { below_threshold_dropped: d.below_threshold_dropped } : {}),
    });
    // sprint4 Codex Q2 fix: compact defaults to FALSE in 0.19 to honour
    // semver for existing users on ^0.18 ranges. Opt-in via compact:true.
    // 1.0 will flip the default to true (documented in CHANGELOG).
    const shouldCompact = args.compact === true;
    const projected = shouldCompact ? results.map(toCompact) : results;
    // v0.16.0: auto-log retrieval so future searches can learn from critic feedback.
    try {
      const { event_id } = logRetrieval(
        {
          query: args.query,
          namespace: args.namespace,
          retrieved_ids: results.map((r) => r.id),
        },
        { db, logger }
      );
      return textResult(withDegradedNotice(embedder, { results: projected, retrieval_event_id: event_id, ...diagnosticFields(diagnostics) }));
    } catch (err) {
      logger.warn('search', 'auto-log retrieval failed', { error: err instanceof Error ? err.message : String(err) });
      return textResult(withDegradedNotice(embedder, { results: projected, ...diagnosticFields(diagnostics) }));
    }
  });

  server.registerTool('recall_answer', {
    description:
      'Answer a question FROM memory: runs hybrid retrieval, then returns a synthesized, CITED extractive answer (every sentence traces to a stored memory id) PLUS an explicit gap-analysis — what memory does NOT cover and the freshness boundary (stale_since). Returns status "not_in_memory" instead of fabricating when nothing matches. Deterministic, no LLM. Prefer this over search_memory when you need a grounded answer rather than raw chunks.',
    inputSchema: {
      query: z.string().describe('The question to answer from memory'),
      namespace: z.string().optional().describe('Namespace to search (default: config default)'),
      limit: z.number().int().min(1).max(50).optional().describe('How many memories to synthesize over (default: 8)'),
      category: z.string().optional().describe('Filter by category'),
      after: z.string().optional().describe('Only memories created after this ISO timestamp'),
      before: z.string().optional().describe('Only memories created before this ISO timestamp'),
      valid_at: z.string().optional().describe('ISO 8601 timestamp — only memories valid at this time'),
      include_superseded: z.boolean().optional().describe('Include superseded / expired (window-closed) memories. Default false — only current facts. A valid_at query overrides this.'),
      max_sentences: z.number().int().min(1).max(15).optional().describe('Max sentences in the answer (default: 5)'),
    },
  }, async (args) => {
    const result = await recallAnswer(args, { db, vecStore, embedder, logger, metrics, config, reranker });
    return textResult(result);
  });

  server.registerTool('recall_memory', {
    description: 'Recall memories by ID, namespace, category, or tags without semantic search.',
    inputSchema: {
      id: z.string().optional().describe('Specific memory ID to recall'),
      namespace: z.string().optional().describe('Namespace filter'),
      category: z.string().optional().describe('Category filter'),
      tags: z.array(z.string()).optional().describe('Tags filter: all must match'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results (default: 20)'),
      include_superseded: z.boolean().optional().describe('Include superseded / expired (window-closed) memories. Default false — only current facts. Ignored for id lookups (an explicit id fetch always returns the row).'),
    },
  }, (args) => {
    const results = recallMemory(args, db, config, logger, metrics);
    return textResult(results);
  });

  server.registerTool('forget_memory', {
    description: 'Tombstone (soft-delete) memories matching the given filters. At least one filter is required.',
    inputSchema: {
      id: z.string().optional().describe('Specific memory ID to forget'),
      namespace: z.string().optional().describe('Namespace filter'),
      tags: z.array(z.string()).optional().describe('Tags filter'),
      older_than_days: z.number().int().min(1).optional().describe('Delete memories older than N days'),
      below_importance: z.number().min(0).max(1).optional().describe('Delete memories below this importance'),
      dry_run: z.boolean().optional().describe('Preview what would be deleted without actually deleting'),
    },
  }, (args) => {
    const result = forgetMemory(args, db, vecStore, config, logger, metrics);
    return textResult(result);
  });

  server.registerTool('consolidate', {
    description: 'Run consolidation: merge near-duplicates, decay stale memories, prune low-value, sweep expired, purge old tombstones. Set commit=true to apply.',
    inputSchema: {
      namespace: z.string().optional().describe('Namespace to consolidate (default: config default)'),
      similarity_threshold: z.number().min(0).max(1).optional().describe('Similarity threshold for merging'),
      decay_lambda: z.number().optional().describe('Decay rate parameter'),
      min_importance_after_decay: z.number().min(0).max(1).optional().describe('Prune threshold after decay'),
      commit: z.boolean().describe('If false, returns a dry-run plan. If true, executes the plan.'),
    },
  }, (args) => {
    const output = consolidate(args, db, vecStore, embedder, config, logger, metrics);
    return textResult(output);
  });

  server.registerTool('memory_stats', {
    description: 'Get statistics about stored memories: counts, categories, trust levels, importance, and database size.',
    inputSchema: {
      namespace: z.string().optional().describe('Namespace to get stats for (default: config default, "*" for all)'),
    },
  }, (args) => {
    const stats = memoryStats(args, db, embedder, config);
    return textResult(withDegradedNotice(embedder, {
      ...stats,
      embeddings: embeddingStatus(db, embedder),
    }));
  });

  server.registerTool('export_memories', {
    description: 'Export memories as JSONL or JSON for backup or migration.',
    inputSchema: {
      namespace: z.string().optional().describe('Namespace to export (default: config default, "*" for all)'),
      format: z.enum(['jsonl', 'json']).optional().describe('Export format (default: jsonl)'),
      include_tombstoned: z.boolean().optional().describe('Include soft-deleted memories'),
    },
  }, (args) => {
    const data = exportMemories(args, db, config);
    return textResult({ data });
  });

  server.registerTool('import_memories', {
    description: 'Import memories from JSONL or JSON data. Deduplicates by content hash.',
    inputSchema: {
      data: z.string().describe('JSONL or JSON array string of memory records'),
      namespace: z.string().optional().describe('Override namespace for all imported memories'),
      trust: z.enum(['high', 'medium', 'low', 'unverified']).optional().describe('Trust level for imported memories (default: unverified)'),
    },
  }, async (args) => {
    const result = await importMemories(args, db, vecStore, embedder, config, logger, metrics);
    return textResult(result);
  });

  server.registerTool('backfill_embeddings', {
    description: 'Recompute embeddings for all memories missing from the vector store. Also syncs FTS index.',
    inputSchema: {},
  }, async () => {
    const result = await backfillEmbeddings(db, vecStore, embedder, logger, metrics);
    // Degraded runs return {embedded: 0} — the notice says WHY, otherwise
    // this is indistinguishable from "nothing needed backfilling".
    return textResult(withDegradedNotice(embedder, result));
  });

  server.registerTool('search_all', {
    description: 'Unified search across both extracted memories and verbatim text. Returns results with source labels and per-source quotas.',
    inputSchema: {
      query: z.string().describe('Search query text'),
      namespace: z.string().optional().describe('Namespace filter'),
      limit: z.number().int().min(1).max(100).optional().describe('Max results per source (default: 5)'),
      after: z.string().optional().describe('Only entries after this ISO timestamp'),
      before: z.string().optional().describe('Only entries before this ISO timestamp'),
      episode_id: z.string().optional().describe('Filter by episode'),
    },
  }, async (args) => {
    const perSourceLimit = args.limit ?? 5;

    // Search both sources in parallel
    const [memoryResults, verbatimResults] = await Promise.all([
      searchMemory(
        { query: args.query, namespace: args.namespace, limit: perSourceLimit, after: args.after, before: args.before, episode_id: args.episode_id },
        { db, vecStore, embedder, logger, metrics, config, reranker },
      ),
      Promise.resolve(searchVerbatim(
        { query: args.query, namespace: args.namespace, limit: perSourceLimit, after: args.after, before: args.before, episode_id: args.episode_id },
        db, config, logger, metrics,
      )),
    ]);

    const labeled = {
      memories: memoryResults.map((m) => ({
        id: m.id,
        content: m.content,
        score: m.similarity_score,
        source: 'extracted' as const,
        created_at: m.created_at,
        category: m.category,
        importance: m.importance,
      })),
      verbatim: verbatimResults.map((v) => ({
        id: v.id,
        content: v.content,
        score: v.relevance_score,
        source: 'verbatim' as const,
        created_at: v.created_at,
      })),
      total: memoryResults.length + verbatimResults.length,
    };

    return textResult(labeled);
  });
}
