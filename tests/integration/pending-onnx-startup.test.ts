import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { openDatabase } from '../../src/storage/database.js';
import { applySchema } from '../../src/storage/schema.js';
import { SqliteVecStore } from '../../src/vectors/sqlite-vec.js';
import { createLogger } from '../../src/observability/logger.js';
import { createMetrics } from '../../src/observability/metrics.js';
import { loadConfig } from '../../src/config.js';
import { storeMemory } from '../../src/tools/store.js';
import { backfillEmbeddings } from '../../src/tools/backfill.js';
import { PendingOnnxProvider } from '../../src/embeddings/pending-onnx.js';
import { embeddingStatus, resolveEmbeddingRuntime } from '../../src/embeddings/runtime.js';
import type { EmbeddingProvider } from '../../src/embeddings/types.js';

/**
 * A server without the model file used to download it before answering its
 * client: a slow mirror hit the client's connect timeout and HTTP 429 on a
 * fresh database ended the process.
 */
const logger = createLogger({ level: 'error', format: 'text' });
const vector = new Float32Array(384).fill(1 / Math.sqrt(384));
const model: EmbeddingProvider = {
  name: 'bge-small-en-v1.5',
  dimensions: 384,
  maxTokens: 512,
  embed: async () => vector,
  embedBatch: async (texts) => texts.map(() => vector),
  isAvailable: async () => true,
};

describe('start without the ONNX model file', () => {
  let dir: string;
  let db: Database.Database;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'neuromcp-pending-'));
    db = openDatabase(join(dir, 'memory.db'));
    applySchema(db);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('passes the background download on for a server, and not in strict mode', async () => {
    const config = loadConfig();
    const seen: unknown[] = [];
    const create = async (_c: unknown, _l: unknown, options?: unknown) => {
      seen.push(options);
      return model;
    };
    await resolveEmbeddingRuntime(db, config, logger, { create, env: {}, deferModelDownload: true });
    await resolveEmbeddingRuntime(db, config, logger, { create, env: {} });
    await resolveEmbeddingRuntime(db, config, logger, {
      create, env: { NEUROMCP_STRICT_EMBEDDINGS: '1' }, deferModelDownload: true,
    });
    expect(seen).toEqual([
      { deferModelDownload: true }, { deferModelDownload: false }, { deferModelDownload: false },
    ]);
  });

  it('stores without a vector while downloading, and fills it in when the model is ready', async () => {
    let finish!: (path: string) => void;
    const embedder = new PendingOnnxProvider(logger, {
      fetchModel: () => new Promise((r) => { finish = r; }),
      open: () => model,
      graceMs: 0,
    });
    const vecStore = new SqliteVecStore(384);
    vecStore.initialize(db);
    const metrics = createMetrics();
    const config = { ...loadConfig(), entityExtractionMode: 'regex' as const };

    expect(embeddingStatus(db, embedder)).toMatchObject({ status: 'degraded', vector_search: 'disabled' });
    await storeMemory({ content: 'stored before the model arrived' }, { db, vecStore, embedder, logger, metrics, config });
    expect(embeddingStatus(db, embedder)).toMatchObject({ memories_without_embedding: 1 });

    finish('/model');
    await embedder.whenReady();
    expect(await backfillEmbeddings(db, vecStore, embedder, logger, metrics)).toMatchObject({ embedded: 1, errors: 0 });
    expect(embeddingStatus(db, embedder)).toMatchObject({
      status: 'ok', vector_search: 'enabled', memories_without_embedding: 0, message: null,
    });
  });

  it('keeps trying after a failed round', async () => {
    const fetchModel = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValue('/model');
    const embedder = new PendingOnnxProvider(logger, { fetchModel, open: () => model, retryMs: 5, graceMs: 0 });
    await embedder.whenReady();
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(await embedder.embed('x')).toBe(vector);
  });

  it('lets a call right after the start wait briefly for the model', async () => {
    const embedder = new PendingOnnxProvider(logger, {
      fetchModel: () => new Promise((r) => setTimeout(() => r('/model'), 30)),
      open: () => model,
    });
    expect(await embedder.embed('x')).toBe(vector);
  });
});
