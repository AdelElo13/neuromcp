/** Legacy fixture latency only, not the 1.0 product performance protocol. */
export function summarizeLatencyRuns(values: readonly number[]): { status: 'PASS' | 'FAIL' | 'HOLD' | 'INVALID'; n: number; p50: number | null; p95: number | null } {
  const n = values.length;
  if (values.some(v => !Number.isFinite(v) || v < 0)) return { status: 'INVALID', n, p50: null, p95: null };
  if (!n) return { status: 'HOLD', n, p50: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  const p50 = sorted[Math.ceil(n * .5) - 1]!;
  const p95 = sorted[Math.ceil(n * .95) - 1]!;
  return { status: n < 30 ? 'HOLD' : p95 <= 100 ? 'PASS' : 'FAIL', n, p50, p95 };
}
