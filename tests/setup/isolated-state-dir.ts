import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// Phase 0.1 T1: no test may read or write the user's live ~/.neuromcp state (the active-episode marker lives there).
// Every test file's worker gets its own state directory before any test code runs, and it is removed afterwards.
if (!process.env.NEUROMCP_STATE_DIR) {
  const dir = mkdtempSync(join(tmpdir(), 'neuromcp-test-state-'));
  process.env.NEUROMCP_STATE_DIR = dir;
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env.NEUROMCP_STATE_DIR;
  });
}
