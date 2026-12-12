import { expect } from 'vitest';

// Plan v4.1 §0.G: no release without a green no-personal-defaults:full.
export function assertFullGateBeforePublish(text: string, publishStep: RegExp): void {
  const gate = text.search(/run: npm run no-personal-defaults:full|npm run no-personal-defaults:full/);
  const publish = text.search(publishStep);
  expect(gate, 'full gate step present').toBeGreaterThan(-1);
  expect(publish).toBeGreaterThan(gate);
  const step = text.slice(text.lastIndexOf('- name:', gate), gate + 60);
  expect(step).toMatch(/secrets\.NEUROMCP_FORBIDDEN_TOKENS/);                               // maintainer-provided list
  expect(step).toMatch(/RUNNER_TEMP/);                                                       // materialized outside the checkout
  expect(step).not.toMatch(/continue-on-error|if:|\|\| true/);                               // never skipped, never waived
}

