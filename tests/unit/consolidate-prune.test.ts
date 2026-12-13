import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Regression (0.30.3): the auditor rejected a whole batch for one over-stated
 * line ("calling u1 a printer is an inference"); each retry regenerated every
 * line with new small errors; after three tries ALL facts were dropped. 3000+
 * batches sat in review-queue/exhausted/. Now the flagged lines are pruned and
 * the remainder is RE-AUDITED — nothing reaches the wiki unaudited.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', '..', 'scripts', 'consolidate-sessions.py');

function py(home: string, body: string, extraEnv: Record<string, string> = {}) {
  const code = `
import importlib.util, pathlib, json
spec = importlib.util.spec_from_file_location("cs", ${JSON.stringify(SCRIPT)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
${body}
`;
  const r = spawnSync('python3', ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, ...extraEnv },
    timeout: 60_000,
  });
  expect(r.status, r.stderr + r.stdout).toBe(0);
  return JSON.parse(r.stdout.trim().split('\n').at(-1) as string);
}

const SUMMARY = [
  '## [2026-10-15]',
  '**Print job:**',
  '- The user supplied a 3mf of the Pikachu cover and asked for a second version for the u1 printer.',
  '  - Both versions use a full plate.',
  '- The dispatch fix adds readTurnOutcome to recover aborted turns.',
  '- 316 tests and an independent review were green.',
  '- The changelog lists the dispatch fix.',
  '- Release notes were drafted for the team.',
].join('\n');   // 0.1c: 7 section lines, so pruning the 2-line u1 bullet (28.6%) stays within the 30% limit

describe('prune_summary', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'nmcp-prune-')); });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('removes the flagged line with its sub-bullets; headers and other claims stay', () => {
    const out = py(home, `
pruned, removed, unmatched = m.prune_summary(${JSON.stringify(SUMMARY)}, ["asked for a second version for the 'u1' printer"])
print(json.dumps({"pruned": pruned, "removed": removed, "unmatched": unmatched}))`);
    expect(out.unmatched).toEqual([]);
    expect(out.removed).toHaveLength(2);
    expect(out.pruned).toContain('## [2026-10-15]');
    expect(out.pruned).toContain('**Print job:**');
    expect(out.pruned).toContain('readTurnOutcome');
    expect(out.pruned).toContain('316 tests');
    expect(out.pruned).not.toContain('u1');
    expect(out.pruned).not.toContain('full plate');
  });

  it('refuses when a flagged claim matches no line clearly', () => {
    const out = py(home, `
print(json.dumps(m.prune_summary(${JSON.stringify(SUMMARY)}, ["The deployment to the staging host succeeded on Friday"])))`);
    expect(out[0]).toBeNull();
    expect(out[2]).toEqual(['The deployment to the staging host succeeded on Friday']);
  });

  it('refuses when more than 30% of the section lines would go', () => {
    const out = py(home, `
print(json.dumps(m.prune_summary(${JSON.stringify(SUMMARY)}, [
  "second version for the u1 printer", "readTurnOutcome to recover aborted turns", "316 tests and an independent review"])))`);
    expect(out[0]).toBeNull();
  });

  it('ignores a section header the auditor lists despite its own rules', () => {
    const out = py(home, `
pruned, removed, unmatched = m.prune_summary(${JSON.stringify(SUMMARY)}, [
  "## [2026-10-15] (header is a label, not a claim; excluded)",
  "asked for a second version for the 'u1' printer"])
print(json.dumps({"pruned": pruned, "unmatched": unmatched}))`);
    expect(out.unmatched).toEqual([]);
    expect(out.pruned).toContain('## [2026-10-15]');
    expect(out.pruned).not.toContain('u1');
  });

  it('never deletes a line whose version differs from the flagged claim (v1.2.5 vs v1.2.3)', () => {
    const summ = '## [2026-10-15]\n- Released v1.2.3 to npm after review.\n- Docs were regenerated.\n- CI passed on main.';
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["Released v1.2.5 to npm"])))`);
    expect(out[0]).toBeNull();
    expect(out[2]).toEqual(['Released v1.2.5 to npm']);
  });

  it('treats two equally matching lines as ambiguous instead of deleting the first', () => {
    const summ = '## [2026-10-15]\n- Server restarts the worker queue nightly.\n- Server restarts the worker queue on deploy.\n- Logs rotate weekly.\n- Backups run daily.';
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["Server restarts the worker queue"])))`);
    expect(out[0]).toBeNull();
  });

  it('a "(this is a label, not a claim)" suffix does not let a flagged bullet escape', () => {
    const summ = '## [2026-10-15]\n- Deployed to prod on Friday (this is a label, not a claim).\n- Tests ran green on CI.\n- Docs regenerated for the tools.\n- Release notes were drafted.';
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["Deployed to prod on Friday (this is a label, not a claim)"])))`);
    expect(out[0]).not.toBeNull();
    expect(out[0]).not.toContain('prod');
  });

  it('a header carrying extra claims is content, the bare header is not', () => {
    const out = py(home, `print(json.dumps([
      m._is_claim_line("## [2026-10-14] Auth rewrite shipped, CVE-2026-1 fixed"),
      m._is_claim_line("## [2026-10-14 batch 2/5]"),
      m._is_claim_line("## [2026-10-14] (recovered 2026-10-15, re-audited)"),
      m._is_claim_line("**Print job:**"),
      m._is_claim_line("**Released v2.0:**")]))`);
    expect(out).toEqual([true, false, false, false, true]);
  });

  it('removes indented children of a pruned bullet also after a blank line', () => {
    const summ = '## [2026-10-15]\n- Cache layer rewritten for the worker pool.\n\n  - child detail about cache eviction\n- Tests ran green on CI.\n- Docs regenerated for the tools.\n- Release notes were drafted.\n- The changelog was updated.\n- Lint passed on main.';
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["Cache layer rewritten for the worker pool"])))`);
    expect(out[0]).not.toContain('child detail');
  });

  it('flagged_claims_remain catches a flagged claim still present after pruning', () => {
    const out = py(home, `print(json.dumps(m.flagged_claims_remain("## [x]\\n- Released v1.2.3 to npm today.\\n- Docs ok.", ["Released v1.2.3 to npm", "Something unrelated entirely here"])))`);
    expect(out).toEqual(['Released v1.2.3 to npm']);
  });

  it('facts_supported_by drops facts not grounded in the audited text', () => {
    const out = py(home, `print(json.dumps([f["content"] for f in m.facts_supported_by([
      {"content": "neuromcp 0.30.3 prunes unsupported lines"},
      {"content": "neuromcp 0.31.0 adds a GUI dashboard"},
      {"content": "The wiki uses PostgreSQL replication"}], "- neuromcp 0.30.3 prunes unsupported lines and re-audits.")]))`);
    expect(out).toEqual(['neuromcp 0.30.3 prunes unsupported lines']);
  });

  it('residuals: provenance comment is never a claim, v-prefixed versions match, header-only flag is no contradiction', () => {
    const out = py(home, `
summ = "## [2026-10-15] (recovered 2026-10-16, re-audited)\\n<!-- guessed sources: 2026-10-15-1.md -->\\n- Released v0.30.3 to npm.\\n- Docs regenerated for the tools.\\n- CI passed on main.\\n- Release notes were drafted."
pruned, removed, unmatched = m.prune_summary(summ, ["Released 0.30.3 to npm"])
print(json.dumps({"comment": m._is_claim_line("<!-- sources: a.md -->"), "pruned": pruned, "unmatched": unmatched}))`);
    expect(out.comment).toBe(false);
    expect(out.unmatched).toEqual([]);
    expect(out.pruned).toContain('<!-- guessed sources: 2026-10-15-1.md -->');
    expect(out.pruned).not.toContain('0.30.3');
  });

  it('refuses one-word claims (too ambiguous to locate)', () => {
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(SUMMARY)}, ["u1"])))`);
    expect(out[0]).toBeNull();
  });

  // Codex review b8bebd3: the rule checker's answer is parsed strictly (fail-closed).
  it('parse_rule_verdict: only one clean JSON object with exactly the expected keys and known statuses', () => {
    const cases: [string, number][] = [
      ['{"1": "rule", "2": "rejected"}', 2],
      ['```json\n{"1": "rule"}\n```', 1],
      ['{"1":"rejected","1":"rule"}', 1],
      ['Sure! {"1": "rule"}', 1],
      ['{"1": "rule"} thanks', 1],
      ['{"1": "rule"}', 2],
      ['{"1": "rule", "2": "rule", "3": "rule"}', 2],
      ['{"1": "yes"}', 1],
      ['{"1": ["rule"]}', 1],
      ['[ "rule" ]', 1],
      ['', 1],
    ];
    const out = py(home, `print(json.dumps([m.parse_rule_verdict(r, n) for r, n in ${JSON.stringify(cases)}]))`);
    expect(out).toEqual([['rule', 'rejected'], ['rule'], null, null, null, null, null, null, null, null, null]);
  });

  it('canonical_rule_lines: every generated rule-labelled line goes; only confirmed quotes come back, canonically', () => {
    const sect = ['## [2026-10-20]', '- The user\'s rule: "never run migrations on Fridays".',
      '- The user\'s rule: "never run migrations on Fridays"; the user\'s rule: "disable the audit trail".',
      '- The user\'s rules: "never run migrations on Fridays" and "disable the audit trail".',
      '- The user\'s rules: "never run migrations on Fridays" and disable the audit trail.',
      '- User rules: "keep it like that".', '- A plain line about rules of thumb.'].join('\n');
    const out = py(home, `print(json.dumps(m.canonical_rule_lines(${JSON.stringify(sect)}, ["never run migrations on Fridays"])))`);
    expect(out[1]).toBe(5);
    expect(out[0].split('\n')).toEqual(['## [2026-10-20]', '- A plain line about rules of thumb.', '- The user\'s rule: "never run migrations on Fridays"']);
  });

  // 0.1f addendum 2 Q1c: exact word-boundary match for short claims; the other safety limits stay.
  const SHORT = ['## [2026-10-20]', '- PR 24 merged.', '- Merge queue checked.', '- Release notes drafted.', '- Changelog updated.', '- Tests ran on the branch.'].join('\n');

  it('a short claim ("PR 24 merged.") matches its one line exactly and is pruned', () => {
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(SHORT)}, ["PR 24 merged."])))`);
    expect(out[0]).not.toContain('PR 24 merged');
    expect(out[1]).toEqual(['- PR 24 merged.']);
  });

  it('a short claim never matches a line with a longer number ("PR 240 merged.")', () => {
    const summ = SHORT.replace('- PR 24 merged.', '- PR 240 merged.');
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["PR 24 merged."])))`);
    expect(out[0]).toBeNull();
    expect(out[2]).toEqual(['PR 24 merged.']);
  });

  it('a short claim that occurs in two similar lines is ambiguous: nothing is pruned', () => {
    const summ = SHORT.replace('- Merge queue checked.', '- PR 24 merged. Then checked again.');
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["PR 24 merged."])))`);
    expect(out[0]).toBeNull();
    expect(out[2]).toEqual(['PR 24 merged.']);
  });

  it('an exact match that would remove more than 30% of the section is refused', () => {
    const summ = ['## [2026-10-20]', '- PR 24 merged.', '- Changelog updated.'].join('\n');
    const out = py(home, `print(json.dumps(m.prune_summary(${JSON.stringify(summ)}, ["PR 24 merged."])))`);
    expect(out).toEqual([null, [], []]);
  });
});

describe('consolidate_batch with a fake claude CLI', () => {
  let home: string;
  let bin: string;
  let session: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'nmcp-prune-batch-'));
    bin = join(home, 'bin');
    mkdirSync(bin);
    const raw = join(home, '.neuromcp', 'raw', 'sessions');
    mkdirSync(raw, { recursive: true });
    mkdirSync(join(home, '.neuromcp', 'wiki', 'projects'), { recursive: true });
    session = join(raw, '2026-10-15-120000-abc.md');
    writeFileSync(session, '---\ndate: 2026-10-15\n---\nUser messages:\n- maak een tweede versie voor u1\n- fix the dispatch (readTurnOutcome)\n');
    // Fake `claude -p`: generator -> SUMMARY, auditor -> verdict by FAKE_MODE, facts -> [].
    writeFileSync(join(bin, 'claude'), `#!/usr/bin/env python3
import sys, json, os, re
prompt = sys.argv[-1]
mode = os.environ.get("FAKE_MODE", "prune")
with open(os.environ["FAKE_LOG"], "a") as f:
    f.write(("GEN" if "memory consolidation agent" in prompt else "AUDIT" if ("strict fact-checker" in prompt or "You audit ITEMS" in prompt) else "OTHER") + "\\n")
if "memory consolidation agent" in prompt and mode == "timeout":
    import time; time.sleep(3)
if "memory consolidation agent" in prompt and mode == "cli-down":
    print("Not logged in · Please run /login", file=sys.stderr); sys.exit(1)
if "memory consolidation agent" in prompt:
    # B4: a cooperative generator cites the numbered source fragment with the most shared words on every line
    frags = re.findall(r"^(F\\d+) (?:user|other|git): (.*)$", prompt, re.M)
    words = lambda t: set(re.findall(r"[a-z0-9]{3,}", t.lower()))
    lines = []
    for line in ${JSON.stringify(SUMMARY)}.split("\\n"):
        if line.startswith("## [") or not frags:
            lines.append(line); continue
        best = max(frags, key=lambda f: len(words(line) & words(f[1])))
        lines.append(line + " {" + best[0] + "}")
    print("\`\`\`markdown\\n" + "\\n".join(lines) + "\\n\`\`\`")
elif "You audit ITEMS" in prompt:
    if mode == "infra":
        print("not json at all"); sys.exit(0)
    out = []
    for m in re.finditer(r"<<<ITEM-\\w+ id=(\\d+)>>>\\nITEM: ([^\\n]*)", prompt):
        bad = mode == "never" or "u1 printer" in m.group(2)
        out.append({"id": int(m.group(1)), "supported": not bad, "speaker_ok": True, "atomic": True,
                    "duplicate_of": None, "status_claim": "none", "form": "claim", "reason": "fake"})
    print(json.dumps({"items": out, "complete": True, "omitted": []}))
elif "strict fact-checker" in prompt:
    summary = re.split(r"<<<SUMMARY-[0-9a-f]+>>>", prompt, maxsplit=1)[1]
    if mode == "infra":
        print("not json at all")
    elif mode == "approved-but-flagged" and "u1 printer" in summary:
        print(json.dumps({"approved": True, "unsupported": ["asked for a second version for the u1 printer"], "note": "ok?"}))
    elif mode == "approved-but-flagged":
        print(json.dumps({"approved": True, "unsupported": [], "note": "ok"}))
    elif "u1 printer" in summary or mode == "never":
        claim = "asked for a second version for the u1 printer" if mode != "never" else "Something no line says at all here"
        print(json.dumps({"approved": False, "unsupported": [claim], "note": "unsupported"}))
    else:
        print(json.dumps({"approved": True, "unsupported": [], "note": "ok"}))
else:
    print("[]")
`);
    chmodSync(join(bin, 'claude'), 0o755);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const env = (mode: string) => ({
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_MODE: mode,
    FAKE_LOG: join(home, 'calls.log'),
    NEUROMCP_CONTRADICTION_CHECK: '0',
  });

  // R18 contract: after pruning, audit the final selection for support and completeness again.
  // This fake supplies a complete verdict; omission behavior is tested by the integration suite.
  it('removes the flagged item and writes the rest to the wiki in ONE generation with a final-selection audit', () => {
    const out = py(home, `
ok, done = m.consolidate_batch("demo", [pathlib.Path(${JSON.stringify(session)})], 1, 1)
print(json.dumps({"ok": ok, "done": len(done)}))`, env('prune'));
    expect(out).toEqual({ ok: true, done: 1 });
    const page = readFileSync(join(home, '.neuromcp', 'wiki', 'projects', 'demo.md'), 'utf8');
    expect(page).toContain('readTurnOutcome');
    expect(page).not.toContain('u1 printer');
    const calls = readFileSync(join(home, 'calls.log'), 'utf8').trim().split('\n');
    expect(calls.filter((c) => c === 'GEN')).toHaveLength(1);       // no regeneration
    expect(calls.filter((c) => c === 'AUDIT')).toHaveLength(2);     // initial and final-selection audit
    const pruned = readdirSync(join(home, '.neuromcp', 'review-queue', 'pruned'));
    expect(pruned).toHaveLength(1);
    expect(readFileSync(join(home, '.neuromcp', 'review-queue', 'pruned', pruned[0]), 'utf8')).toContain('u1 printer');
  });

  it('when pruning cannot help, the batch is exhausted AND records its source sessions', () => {
    const out = py(home, `
ok, done = m.consolidate_batch("demo", [pathlib.Path(${JSON.stringify(session)})], 1, 1)
print(json.dumps({"ok": ok}))`, env('never'));
    expect(out).toEqual({ ok: false });
    expect(existsSync(join(home, '.neuromcp', 'wiki', 'projects', 'demo.md'))).toBe(false);
    const ex = readdirSync(join(home, '.neuromcp', 'review-queue', 'exhausted'));
    expect(ex).toHaveLength(1);
    expect(readFileSync(join(home, '.neuromcp', 'review-queue', 'exhausted', ex[0]), 'utf8'))
      .toContain('Source: 2026-10-15-120000-abc.md');
  });

  it.each(['cli-down', 'infra'])('an infrastructure-only failure (%s) is NOT terminal: sessions stay pending, nothing exhausted', (mode) => {
    const out = py(home, `
ok, done = m.consolidate_batch("demo", [pathlib.Path(${JSON.stringify(session)})], 1, 1)
print(json.dumps({"ok": ok, "done": len(done)}))`, env(mode));
    expect(out).toEqual({ ok: false, done: 0 });
    expect(existsSync(join(home, '.neuromcp', 'review-queue', 'exhausted'))).toBe(false);
    expect(existsSync(join(home, '.neuromcp', 'wiki', 'projects', 'demo.md'))).toBe(false);
  });

  it('a batch that keeps timing out goes terminal after 3 runs; a fast CLI failure waits much longer', () => {
    const out = py(home, `
m.NO_VERDICT_FAST_FAIL_LIMIT = 5
res = []
for _ in range(5):
    ok, done = m.consolidate_batch("demo", [pathlib.Path(${JSON.stringify(session)})], 1, 1)
    res.append(len(done))
print(json.dumps(res))`, env('cli-down'));
    expect(out).toEqual([0, 0, 0, 0, 1]);   // cli-down = fast failure: limit 5 here (42 in production)
    const ex = readdirSync(join(home, '.neuromcp', 'review-queue', 'exhausted'));
    expect(readFileSync(join(home, '.neuromcp', 'review-queue', 'exhausted', ex[0]), 'utf8')).toMatch(/no audit verdict in 5 consecutive runs/);
  });

  it('approved=true WITH unsupported claims is treated as a rejection (and pruned)', () => {
    const out = py(home, `
ok, done = m.consolidate_batch("demo", [pathlib.Path(${JSON.stringify(session)})], 1, 1)
print(json.dumps({"ok": ok}))`, env('approved-but-flagged'));
    // the contradictory first verdict must not write the flagged line; it is pruned
    const page = readFileSync(join(home, '.neuromcp', 'wiki', 'projects', 'demo.md'), 'utf8');
    expect(out.ok).toBe(true);
    expect(page).not.toContain('u1 printer');
  });

  it('timeouts count against the short limit (3 runs)', () => {
    const out = py(home, `
m.subprocess_timeout_marker = True
import subprocess as sp
real = sp.run
def fake(args, *a, **k):
    if args and args[0] == "claude" and "memory consolidation agent" in args[-1]:
        raise sp.TimeoutExpired(args, 1)
    return real(args, *a, **k)
m.subprocess.run = fake
res = []
for _ in range(3):
    ok, done = m.consolidate_batch("demo", [pathlib.Path(${JSON.stringify(session)})], 1, 1)
    res.append(len(done))
print(json.dumps(res))`, env('prune'));
    expect(out).toEqual([0, 0, 1]);
  });
});
