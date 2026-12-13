/**
 * One-off importer: store a knowledge graph (entities with observations) as memories.
 *
 *   npx tsx scripts/migrate-memory.ts --graph <file.json>
 *
 * The graph is read from the file given on the command line — nothing is built in, and there is no default file or
 * automatic route (plan v4.1 §0.G: no user's data in the product). Shape:
 *
 *   { "entities": [ { "name": "Build setup", "entityType": "system", "observations": ["Uses pnpm", "CI on push"] } ] }
 *
 * Each entity becomes one memory through the regular storeMemory path (deduplication included), in the database
 * resolved by loadConfig() (NEUROMCP_DB_PATH or the default). Embeddings come from a local Ollama
 * (http://localhost:11434, nomic-embed-text); without it the importer stops before touching the database.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { OllamaEmbeddingProvider } from '../src/embeddings/ollama.ts';
import { openDatabase, closeDatabase } from '../src/storage/database.ts';
import { runMigrations } from '../src/storage/migrations.ts';
import { SqliteVecStore } from '../src/vectors/sqlite-vec.ts';
import { storeMemory } from '../src/tools/store.ts';
import { loadConfig } from '../src/config.ts';
import { createLogger } from '../src/observability/logger.ts';
import { createMetrics } from '../src/observability/metrics.ts';

export interface GraphEntity {
  name: string;
  entityType: string;
  observations: string[];
}

/** Validate an imported graph; throws with a precise message on anything unexpected. */
export function parseGraph(raw: string): GraphEntity[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('graph file is not valid JSON');
  }
  const entities = (data as { entities?: unknown })?.entities;
  if (!Array.isArray(entities) || entities.length === 0) throw new Error('graph needs a non-empty "entities" array');
  return entities.map((e, i) => {
    const ent = e as Partial<GraphEntity>;
    if (typeof ent?.name !== 'string' || !ent.name.trim()) throw new Error(`entities[${i}].name must be a non-empty string`);
    if (typeof ent.entityType !== 'string' || !ent.entityType.trim()) throw new Error(`entities[${i}].entityType must be a non-empty string`);
    if (!Array.isArray(ent.observations) || !ent.observations.every((o) => typeof o === 'string')) {
      throw new Error(`entities[${i}].observations must be an array of strings`);
    }
    return { name: ent.name, entityType: ent.entityType, observations: ent.observations };
  });
}

/** `--graph <file>` from argv, or null. */
export function graphArg(argv: string[]): string | null {
  const i = argv.indexOf('--graph');
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}

async function migrate(entities: GraphEntity[]): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: 'info', format: 'text' });
  const metrics = createMetrics();

  const embedder = new OllamaEmbeddingProvider('http://localhost:11434', 'nomic-embed-text');
  if (!(await embedder.isAvailable())) {
    console.error('Ollama not available');
    process.exit(1);
  }
  console.log('Embedding dimensions:', embedder.dimensions);

  const dbPath = config.dbPath;
  console.log('DB path:', dbPath);
  const db = openDatabase(dbPath);
  runMigrations(db, dbPath, logger);

  const vecStore = new SqliteVecStore(embedder.dimensions);
  vecStore.initialize(db);

  let stored = 0;
  let deduped = 0;

  for (const entity of entities) {
    // Store entity as a summary memory
    const entityContent = `[${entity.entityType}] ${entity.name}: ${entity.observations.join('. ')}`;
    const result = await storeMemory(
      {
        content: entityContent,
        category: entity.entityType,
        tags: [entity.name.toLowerCase().replace(/\s+/g, '-'), entity.entityType],
        importance: entity.entityType === 'person' ? 0.9 : entity.entityType === 'learning' ? 0.8 : 0.7,
        source: 'user',
        namespace: 'default',
      },
      { db, vecStore, embedder, config, logger, metrics }
    );

    if (result.matched) {
      deduped++;
    } else {
      stored++;
    }
    console.log(`  ${result.matched ? 'DEDUP' : 'NEW  '} [${entity.entityType}] ${entity.name} (${entity.observations.length} observations)`);
  }

  console.log(`\nMigration complete: ${stored} stored, ${deduped} deduped`);
  closeDatabase();
}

function main(): void {
  const file = graphArg(process.argv.slice(2));
  if (!file) {
    console.error('usage: tsx scripts/migrate-memory.ts --graph <file.json>   (no built-in data)');
    process.exit(2);
  }
  let entities: GraphEntity[];
  try {
    entities = parseGraph(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`invalid graph: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  migrate(entities).catch((e) => { console.error(e); process.exit(1); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
