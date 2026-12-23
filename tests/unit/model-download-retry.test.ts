import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadModel, MODEL_FILENAME, type DownloadDeps } from '../../src/embeddings/model-cache.js';
// @ts-expect-error — plain-ESM helper in scripts/, no type declarations shipped
import { fetchModelFile } from '../../scripts/fetch-model-file.mjs';

/**
 * The model was fetched with a single attempt: one HTTP 429 or one hanging
 * connection from the mirror and the ONNX fallback was gone. The server and
 * the install scripts each have their own copy of the download (the scripts
 * run without a build), so every case runs against both, over real HTTP.
 */
const implementations: Array<[string, (dir: string, deps: DownloadDeps) => Promise<string>]> = [
  ['server (model-cache.ts)', (dir, deps) => downloadModel(dir, deps)],
  ['scripts (fetch-model-file.mjs)', (dir, deps) => fetchModelFile(deps.url, join(dir, MODEL_FILENAME), deps)],
];

describe.each(implementations)('model download retries — %s', (_name, download) => {
  let dir: string;
  let server: Server | undefined;
  let sleeps: number[];
  let requests: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'neuromcp-retry-'));
    sleeps = [];
    requests = 0;
  });
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  /** Serve handlers in order; the last one repeats. */
  async function run(handlers: RequestListener[], deps: DownloadDeps = {}): Promise<string> {
    server = createServer((req, res) => handlers[Math.min(requests++, handlers.length - 1)]!(req, res));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return download(dir, {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/model`,
      stderr: { write: () => true },
      sleep: async (ms) => void sleeps.push(ms),
      ...deps,
    });
  }
  const ok: RequestListener = (_req, res) => void res.end('model-bytes');
  const status = (code: number, headers = {}): RequestListener => (_req, res) => void res.writeHead(code, headers).end('no');

  it('retries HTTP 429 and waits as long as Retry-After asks', async () => {
    const file = await run([status(429, { 'retry-after': '7' }), status(503), ok]);
    expect(readFileSync(file, 'utf8')).toBe('model-bytes');
    expect(requests).toBe(3);
    expect(sleeps).toEqual([7_000, 4_000]);
  });

  it('drops a connection that goes quiet halfway and tries again', async () => {
    const hang: RequestListener = (_req, res) => {
      res.writeHead(200, { 'content-length': '11' });
      res.write('mod');
    };
    const file = await run([hang, ok], { stallMs: 150 });
    expect(readFileSync(file, 'utf8')).toBe('model-bytes');
    expect(requests).toBe(2);
  });

  it('retries a connection that breaks off, without leaving a partial file', async () => {
    const cut: RequestListener = (_req, res) => {
      res.writeHead(200, { 'content-length': '11' });
      res.write('mod', () => res.destroy());
    };
    const file = await run([cut, ok]);
    expect(readFileSync(file, 'utf8')).toBe('model-bytes');
    expect(readdirSync(dir)).toEqual([MODEL_FILENAME]);
  });

  it('does not retry a 404', async () => {
    await expect(run([status(404)])).rejects.toThrow(/after 1 attempt.*404/);
    expect(sleeps).toEqual([]);
  });

  it('gives up after five attempts and names the last error', async () => {
    await expect(run([status(429)])).rejects.toThrow(/after 5 attempt.*429/);
    expect(requests).toBe(5);
    expect(existsSync(join(dir, MODEL_FILENAME))).toBe(false);
  });

  it('gives up at once when the server asks for a wait beyond the deadline', async () => {
    await expect(run([status(429, { 'retry-after': '3600' })])).rejects.toThrow(/after 1 attempt.*429/);
  });
});
