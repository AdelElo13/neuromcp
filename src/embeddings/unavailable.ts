/** Thrown when no vector can be produced right now. Callers treat it as "skip the vector". */
export class EmbeddingsUnavailableError extends Error {
  readonly code = 'EMBEDDINGS_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'EmbeddingsUnavailableError';
  }
}
