/**
 * pending-onnx.ts — the ONNX provider for a server whose model file is not
 * there yet.
 *
 * The server used to wait for the ~33 MB download before answering its client.
 * A slow mirror ran into the client's connect timeout, and a refused download
 * (HTTP 429) on a fresh database ended the process. This provider lets the
 * server start at once: the download runs in the background and keeps being
 * retried, and until it is done the server reports itself as degraded
 * (full-text search only, new memories stored without a vector).
 */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../observability/logger.js';
import type { EmbeddingProvider } from './types.js';
import { downloadsDisabled, ensureModel, findModel } from './model-cache.js';
import { OnnxEmbeddingProvider } from './onnx.js';
import { EmbeddingsUnavailableError } from './unavailable.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

export interface PendingOnnxDeps {
  readonly fetchModel?: () => Promise<string | null>;
  readonly open?: (modelPath: string) => EmbeddingProvider;
  /** Pause after a failed round; doubles up to one hour (default 1 min). */
  readonly retryMs?: number;
  /** Calls made this soon after the start wait for the model (default 20 s). */
  readonly graceMs?: number;
}

export class PendingOnnxProvider implements EmbeddingProvider {
  readonly name = 'bge-small-en-v1.5';
  readonly dimensions = 384;
  readonly maxTokens = 512;
  reason = 'the ONNX model is still being downloaded; vector search switches on by itself when it is ready.';

  private inner: EmbeddingProvider | null = null;
  private readonly ready: Promise<EmbeddingProvider>;
  private readonly graceEnds: number;

  constructor(
    private readonly logger: Logger,
    private readonly deps: PendingOnnxDeps = {},
  ) {
    this.graceEnds = Date.now() + (deps.graceMs ?? 20_000);
    this.ready = this.load();
  }

  /** True when only the model file is missing and downloading it is allowed. */
  static needed(): boolean {
    return findModel(THIS_DIR) === null && !downloadsDisabled();
  }

  /** Read by isDegradedProvider(): degraded until the model has loaded. */
  get degraded(): boolean {
    return this.inner === null;
  }

  async whenReady(): Promise<void> {
    await this.ready;
  }

  async isAvailable(): Promise<boolean> {
    return this.inner !== null;
  }

  async embed(text: string): Promise<Float32Array> {
    return (await this.provider()).embed(text);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return (await this.provider()).embedBatch(texts);
  }

  private async provider(): Promise<EmbeddingProvider> {
    if (this.inner !== null) return this.inner;
    const wait = this.graceEnds - Date.now();
    if (wait > 0) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((r) => {
        timer = setTimeout(() => r(null), wait);
      });
      const provider = await Promise.race([this.ready, late]);
      clearTimeout(timer);
      if (provider !== null) return provider;
    }
    throw new EmbeddingsUnavailableError(this.reason);
  }

  private async load(): Promise<EmbeddingProvider> {
    const {
      fetchModel = () => ensureModel(THIS_DIR),
      open = (modelPath: string) => new OnnxEmbeddingProvider(modelPath),
      retryMs = 60_000,
    } = this.deps;
    for (let round = 0; ; round++) {
      let failure = 'the ONNX model could not be downloaded';
      try {
        const modelPath = await fetchModel();
        if (modelPath !== null) {
          const provider = open(modelPath);
          if (await provider.isAvailable()) {
            this.inner = provider;
            this.logger.info('embeddings', 'ONNX model ready — vector search enabled');
            return provider;
          }
          failure = `the ONNX model at ${modelPath} could not be loaded`;
        }
      } catch (err) {
        failure = `${failure} (${err instanceof Error ? err.message : String(err)})`;
      }
      const delay = Math.min(retryMs * 2 ** round, 3_600_000);
      this.reason = `${failure}; the next attempt is in ${Math.ceil(delay / 60_000)} min.`;
      this.logger.warn('embeddings', 'ONNX model not available yet', { reason: this.reason });
      // unref: waiting for the next round must not keep a finished process alive.
      await new Promise<void>((r) => setTimeout(r, delay).unref());
    }
  }
}
