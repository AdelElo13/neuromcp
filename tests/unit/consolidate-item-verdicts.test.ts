import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

/**
 * Regression (2026-12-22): auditor answers were rejected as "invalid item verdicts"
 * on every attempt, so their sessions stayed queued for up to 42 runs. (1) In a
 * follow-up without open obligations the prompt asked for an "obligations"
 * object the parser then refused. (2) The models were shown injected
 * <system-reminder> text (whole CLAUDE.md files) of older logs; the auditor then
 * named that NOT-WORK text as missing, which can never be satisfied.
 */
const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'consolidate-sessions.py');

function py(body: string, input: unknown = {}) {
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("cs", ${JSON.stringify(SCRIPT)})
m = importlib.util.module_from_spec(spec); sys.modules["cs"] = m; spec.loader.exec_module(m)
arg = json.load(sys.stdin)
${body}`;
  const r = spawnSync('python3', ['-c', code], { input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim().split('\n').at(-1) as string);
}

const verdict = { id: 1, supported: true, speaker_ok: true, atomic: true, duplicate_of: null, status_claim: 'none', form: 'claim' };

function parse(answer: Record<string, unknown>, obligations: string[] = []) {
  return py(`
r = m.parse_item_verdicts(json.dumps(arg["answer"]), [{"n": 1}], {}, need_complete=True, window_ids={"F1"},
                          notwork_ids={"F7"}, infeasible_ids=set(), obligation_ids=arg["obligations"], accepted_keys={"A1"})
print(json.dumps({"complete": r[1]["complete"] if r else None, "omitted": r[1]["omitted"] if r else None,
                  "why": None if r else m.LAST_INVALID_VERDICT[0]}))`,
    { answer: { items: [verdict], complete: true, omitted: [], ...answer }, obligations });
}

describe('consolidate-sessions.py parse_item_verdicts', () => {
  it.each([[{}], [[]]])('accepts empty obligations (%j) when nothing was open', (obligations) => {
    expect(parse({ obligations })).toEqual({ complete: true, omitted: [], why: null });
  });

  it('keeps real omissions, and keeps the answer incomplete', () => {
    const omitted = [{ fragments: ['F7'], what: 'hook text' }, { fragments: ['F1'], what: 'roof repair' }];
    expect(parse({ complete: false, omitted }))
      .toEqual({ complete: false, omitted: [{ fragments: ['F1'], what: 'roof repair' }], why: null });
  });

  it.each([
    ['obligations that were never asked for', { obligations: { 'O-1': { status: 'open' } } }, [], 'unknown or missing top-level key'],
    ['a list where obligations are open', { obligations: [] }, ['O-1'], 'obligation ids do not match'],
    ['no answer for an open obligation', { obligations: {} }, ['O-1'], 'obligation ids do not match'],
    ['incomplete without a reason', { complete: false }, [], 'incomplete without naming what is missing'],
    ['incomplete naming only NOT-WORK text', { complete: false, omitted: [{ fragments: ['F7'], what: 'x' }] }, [], 'incomplete without naming what is missing'],
    ['an unknown fragment', { complete: false, omitted: [{ fragments: ['F9'], what: 'x' }] }, [], 'omission names an unknown fragment'],
  ])('still refuses %s and says why', (_name, answer, obligations, why) => {
    expect(parse(answer, obligations)).toMatchObject({ complete: null, why });
  });

  it.each([[[], false], [[{ id: 'O-1', what: 'roof', fids: ['F1'] }], true]])(
    'asks for obligations only when some are open (%j)', (obligations, asked) => {
      const prompt = py(`
seen = []
def fake(cmd, **kw):
    seen.append(cmd[-1]); raise FileNotFoundError()
m.budgeted_run = fake
m.audit_items([], [], [], [], {}, {"accepted": [], "obligations": arg})
print(json.dumps(seen[0]))`, obligations) as string;
      expect(prompt.split('\n').at(-1)?.includes('"obligations"')).toBe(asked);
      expect(prompt).toContain('While any obligation is open, "complete" is false.');
    });

  it('shows the models only a marker for injected text, also when a chunk boundary splits it', () => {
    const block = `<system-reminder> CLAUDE.md says ${'x'.repeat(300)} </system-reminder>`;
    const log = `User messages:\n- ${block} maak de caf\u00e9sticker groter\n- ${block}\n[ASSISTANT]: the tag <system-reminder> a </system-reminder> stays\n`;
    const out = py(`
data = arg.encode()
c = m.make_chunks(m.Path("2026-12-22-000000.md"), data, [(0, 120), (120, len(data))])
print(json.dumps([m.fragment_view(f) for f in m.window_fragments(c)]))`, log) as string[];
    expect(out.join('\n')).not.toContain('CLAUDE.md');
    expect(out).toContain('[injected system text omitted] maak de caf\u00e9sticker groter');
    expect(out).toContain('- [injected system text omitted]');
    expect(out.at(-1)).toContain('<system-reminder> a </system-reminder> stays');
  });
});
