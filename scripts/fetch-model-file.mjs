/**
 * Download one file with retries, for the scripts that run without a build
 * (postinstall, neuromcp-download-model). The server has the same rules in
 * src/embeddings/model-cache.ts; tests/unit/model-download-retry.test.ts runs
 * one set of cases against both, so they cannot drift apart.
 */
import { createWriteStream, existsSync, renameSync, unlinkSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const RETRY_STATUS = new Set([408, 425, 429]);
const LOCAL_ERRORS = new Set(['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EISDIR', 'EDQUOT']);

/**
 * @param {string} url
 * @param {string} target
 * @param {{ fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<unknown>, stderr?: { write: (s: string) => unknown },
 *           timeoutMs?: number, stallMs?: number, attempts?: number, baseDelayMs?: number }} [options]
 * @returns {Promise<string>}
 */
export async function fetchModelFile(url, target, options = {}) {
  const {
    fetchImpl = fetch,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    stderr = process.stderr,
    timeoutMs = 300_000,
    stallMs = 30_000,
    attempts = 5,
    baseDelayMs = 2_000,
  } = options;
  const deadline = Date.now() + timeoutMs;
  const tmp = `${target}.part-${process.pid}`;

  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    // Re-armed on every chunk: a connection that goes quiet is dropped, a slow one is not.
    const arm = () => {
      clearTimeout(timer);
      const left = Math.max(1, deadline - Date.now());
      timer = setTimeout(
        () => controller.abort(new Error(left <= stallMs ? 'download aborted: deadline reached' : 'download aborted: connection stalled')),
        Math.min(stallMs, left),
      );
    };
    let retryable = true;
    let retryAfterMs = 0;
    try {
      arm();
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok || response.body === null) {
        retryable = response.ok || RETRY_STATUS.has(response.status) || response.status >= 500;
        retryAfterMs = parseRetryAfter(response.headers?.get('retry-after') ?? null);
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${response.status}`);
      }
      const expected = response.headers?.get('content-encoding') ? NaN : Number(response.headers?.get('content-length') ?? NaN);
      let received = 0;
      await pipeline(
        Readable.fromWeb(/** @type {import('node:stream/web').ReadableStream} */ (response.body)),
        async function* (/** @type {AsyncIterable<Uint8Array>} */ source) {
          for await (const chunk of source) {
            received += chunk.length;
            arm();
            yield chunk;
          }
        },
        createWriteStream(tmp),
        { signal: controller.signal },
      );
      if (Number.isFinite(expected) && received !== expected) {
        throw new Error(`incomplete download: ${received} of ${expected} bytes`);
      }
      renameSync(tmp, target);
      return target;
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        /* never written */
      }
      // Another neuromcp process may have finished the same download first.
      if (existsSync(target)) return target;
      const cause = controller.signal.aborted ? controller.signal.reason : err;
      const message = cause instanceof Error ? cause.message : String(cause);
      const code = /** @type {{ code?: string }} */ (cause ?? {}).code ?? '';
      const delay = Math.max(baseDelayMs * 2 ** (attempt - 1), retryAfterMs);
      const giveUp = !retryable || LOCAL_ERRORS.has(code) || attempt >= attempts || Date.now() + delay >= deadline;
      if (giveUp) throw new Error(`model download failed after ${attempt} attempt(s): ${message}`, { cause: err });
      stderr.write(`[neuromcp] Model download attempt ${attempt} failed (${message}); retrying in ${Math.ceil(delay / 1000)}s.\n`);
      clearTimeout(timer);
      await sleep(delay);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Retry-After is either seconds or an HTTP date.
 * @param {string | null} value
 */
function parseRetryAfter(value) {
  if (value === null || value.trim() === '') return 0;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}
