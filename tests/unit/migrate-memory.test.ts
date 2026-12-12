import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGraph, graphArg } from '../../scripts/migrate-memory.ts';

/** Plan v4.1 §0.G: the importer carries no built-in data and has no automatic route; input is explicit and validated. */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', '..', 'scripts', 'migrate-memory.ts');
const TSX = path.join(HERE, '..', '..', 'node_modules', '.bin', 'tsx');

describe('scripts/migrate-memory.ts', () => {
  it('contains no built-in graph data', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    expect(src).not.toMatch(/const graph = \{/);
    expect(src).not.toMatch(/\{"name":"[^"]+","entityType":"/);                    // no inline entity records
  });

  it('parseGraph validates the shape and keeps valid entities unchanged', () => {
    const ok = parseGraph(JSON.stringify({ entities: [{ name: 'Build setup', entityType: 'system', observations: ['Uses pnpm'] }] }));
    expect(ok).toEqual([{ name: 'Build setup', entityType: 'system', observations: ['Uses pnpm'] }]);
    expect(() => parseGraph('not json')).toThrow(/valid JSON/);
    expect(() => parseGraph('{}')).toThrow(/entities/);
    expect(() => parseGraph(JSON.stringify({ entities: [{ name: '', entityType: 'x', observations: [] }] }))).toThrow(/name/);
    expect(() => parseGraph(JSON.stringify({ entities: [{ name: 'a', entityType: 'x', observations: [1] }] }))).toThrow(/observations/);
    expect(graphArg(['--graph', 'g.json'])).toBe('g.json'); expect(graphArg([])).toBeNull();
  });

  it('without --graph (or with an invalid file) it refuses before opening any database', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
    try {
      const db = path.join(home, 'memory.db');
      const env = { ...process.env, HOME: home, NEUROMCP_DB_PATH: db };
      const none = spawnSync(TSX, [SCRIPT], { env, encoding: 'utf8', timeout: 60_000 });
      expect(none.status).toBe(2); expect(none.stderr).toMatch(/usage: .*--graph/);
      fs.writeFileSync(path.join(home, 'bad.json'), '{"entities": []}');
      const bad = spawnSync(TSX, [SCRIPT, '--graph', path.join(home, 'bad.json')], { env, encoding: 'utf8', timeout: 60_000 });
      expect(bad.status).toBe(2); expect(bad.stderr).toMatch(/invalid graph/);
      expect(fs.existsSync(db)).toBe(false);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
});
