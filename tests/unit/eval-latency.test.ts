import { describe, it, expect } from 'vitest';
import { summarizeLatencyRuns } from '../../eval/latency.js';
describe('pre-registered legacy latency', () => {
  it('requires 30 repeated run measurements', () => {
    expect(summarizeLatencyRuns(Array(29).fill(1)).status).toBe('HOLD');
  });
  it('reports nearest rank p50 and p95 and enforces absolute 100ms', () => {
    const result = summarizeLatencyRuns(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(result).toEqual({ status: 'PASS', n: 30, p50: 15, p95: 29 });
    expect(summarizeLatencyRuns(Array(30).fill(101)).status).toBe('FAIL');
    expect(summarizeLatencyRuns(Array(30).fill(100)).status).toBe('PASS');
  });
  it('never removes invalid timing observations', () => {
    expect(summarizeLatencyRuns([...Array(30).fill(1), NaN]).status).toBe('INVALID');
  });
});
