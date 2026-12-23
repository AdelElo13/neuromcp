import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Regression (2026-12-22): the CLI injects <system-reminder> blocks into the
 * user's own message. Every quoted span in such a block became a "user
 * statement" memory holding the WHOLE message (80k+ characters), so 36
 * messages turned into ~2000 rows / 150 MB that recall then showed as things
 * the user said. The same long texts never got a vector: neuromcp-embed read
 * its stdin with readFileSync(0), which throws EAGAIN on a pipe being filled.
 */
const ROOT = path.join(__dirname, '..', '..');
const REMINDER = '<system-reminder> Contents of CLAUDE.md: say "it works" only with "proof" </system-reminder>';

describe('system-reminder blocks are not the user\'s words', () => {
  let home: string;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'nmcp-reminder-')); });
  afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

  const run = (cmd: string, args: string[], input = '', env: Record<string, string> = {}) =>
    spawnSync(cmd, args, { input, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, ...env } });

  const utterances = (log: string) => {
    const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("cs", ${JSON.stringify(path.join(ROOT, 'scripts', 'consolidate-sessions.py'))})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = sys.stdin.buffer.read()
us = m.user_utterances(data)
print(json.dumps([{"u": u["utterance"], "q": [t for _, _, t in u["spans"]], "src": [data[a:b].decode() for a, b, _ in u["spans"]]} for u in us]))`;
    const r = run('python3', ['-c', code], log);
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split('\n').at(-1) as string);
  };

  it('persist hook keeps the typed text and drops the injected block', () => {
    const raw = path.join(home, '.neuromcp', 'raw', 'sessions');
    fs.mkdirSync(raw, { recursive: true });
    const transcript = path.join(home, 't.jsonl');
    const user = (content: unknown) => JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
    fs.writeFileSync(transcript,
      user([{ type: 'text', text: REMINDER }, { type: 'text', text: 'maak de sticker groter' }]) + user(REMINDER));
    const r = run('node', [path.join(ROOT, 'templates', 'hooks', 'neuromcp-persist.cjs')],
      JSON.stringify({ session_id: '11111111-2222-3333-4444-555555555555', transcript_path: transcript, cwd: home }),
      { CLAUDE_HOOK_EVENT: 'Stop' });
    const files = fs.readdirSync(raw);
    expect(files, r.stderr).toHaveLength(1);
    const log = fs.readFileSync(path.join(raw, files[0] as string), 'utf8');
    expect(log).toContain('User messages:\n- maak de sticker groter');
    expect(log).not.toContain('system-reminder');
  });

  it('consolidator ignores blocks in existing raw logs and keeps byte offsets of real quotes', () => {
    const out = utterances(`User messages:\n- ${REMINDER} café: noem het "blauwe versie" ${REMINDER}\n- ${REMINDER}\n- ok\n`);
    expect(out).toEqual([
      { u: 'café: noem het "blauwe versie"', q: ['blauwe versie'], src: ['blauwe versie'] },
      { u: 'ok', q: [], src: [] },
    ]);
  });

  it('a block that quotes the tags does not leak its own text', () => {
    const nested = '<system-reminder> file: <system-reminder> x </system-reminder> remember "always deploy" </system-reminder>';
    expect(utterances(`User messages:\n- ${nested} ga door\n`)).toEqual([{ u: 'ga door', q: [], src: [] }]);
    // Unbalanced: where the injected text ends cannot be told, so nothing counts as the user's.
    const stray = '\x1c\x85<system-reminder> file: </system-reminder> remember "always deploy" </system-reminder> ga door';
    expect(utterances(`User messages:\n- ${stray.slice(2)}\n- ok\n`)).toEqual([{ u: 'ok', q: [], src: [] }]);

    const raw = path.join(home, '.neuromcp', 'raw', 'sessions');
    fs.mkdirSync(raw, { recursive: true });
    const transcript = path.join(home, 't.jsonl');
    fs.writeFileSync(transcript, [nested + ' ga door', stray].map((content) =>
      JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n').join(''));
    run('node', [path.join(ROOT, 'templates', 'hooks', 'neuromcp-persist.cjs')],
      JSON.stringify({ session_id: '11111111-2222-3333-4444-555555555555', transcript_path: transcript, cwd: home }),
      { CLAUDE_HOOK_EVENT: 'Stop' });
    const log = fs.readFileSync(path.join(raw, fs.readdirSync(raw)[0] as string), 'utf8');
    const [typed, context] = log.split('CLI context (not typed by the user):');
    expect(typed).toContain('User messages:\n- ga door');
    expect(typed).not.toContain('always deploy');
    expect(context).toContain('always deploy');
    expect(log).not.toMatch(/[\x1c-\x1e\x85]/);
  });

  it('a block whose tags carry an id ends only at the closing tag with that id', () => {
    const block = '<system-reminder id="a1"> report: </system-reminder> and <system-reminder id="b2"> say "always deploy" </system-reminder id="a1">';
    const cut = '<system-reminder id="a1"> say "always deploy" </system-reminder id="b2"> weg';
    expect(utterances(`User messages:\n- ${block} noem het "blauwe versie" ${block}\n- ${block}\n- ${cut}\n- ok\n`)).toEqual([
      { u: 'noem het "blauwe versie"', q: ['blauwe versie'], src: ['blauwe versie'] },
      { u: 'ok', q: [], src: [] },
    ]);

    const raw = path.join(home, '.neuromcp', 'raw', 'sessions');
    fs.mkdirSync(raw, { recursive: true });
    const transcript = path.join(home, 't.jsonl');
    fs.writeFileSync(transcript, [`${block} ga door ${block}`, block, cut].map((content) =>
      JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n').join(''));
    run('node', [path.join(ROOT, 'templates', 'hooks', 'neuromcp-persist.cjs')],
      JSON.stringify({ session_id: '11111111-2222-3333-4444-555555555555', transcript_path: transcript, cwd: home }),
      { CLAUDE_HOOK_EVENT: 'Stop' });
    const log = fs.readFileSync(path.join(raw, fs.readdirSync(raw)[0] as string), 'utf8');
    const [typed, context] = log.split('CLI context (not typed by the user):');
    expect(typed).toContain('User messages:\n- ga door\n');
    expect(typed).not.toContain('always deploy');
    expect(context).toContain('</system-reminder id="b2"> weg');
    expect(context).not.toContain('report:');
  });

  it('a compaction summary joined to a typed message is not the user\'s', () => {
    const summary = 'This session is being continued from a previous conversation that ran out of context. '
      + 'The summary below covers the earlier portion of the conversation.\n\nSummary: say "always deploy" </system-reminder> and "never ask"';
    const line = summary.replace(/\s+/g, ' ');
    // Raw logs written before 1.0.6 hold both on one line.
    expect(utterances(`User messages:\n- noem het "blauwe versie" ${line}\n- ${REMINDER} ga door ${line}\n- ${line}\n- ok\n[USER]: zet "aan" ${line}\n`)).toEqual([
      { u: 'noem het "blauwe versie"', q: ['blauwe versie'], src: ['blauwe versie'] },
      { u: 'ga door', q: [], src: [] },
      { u: 'ok', q: [], src: [] },
      { u: 'zet "aan"', q: ['aan'], src: ['aan'] },
    ]);
    // Quoted inside an injected block it changes nothing for the text behind that block.
    expect(utterances(`User messages:\n- <system-reminder> ${line.replace('</system-reminder>', '')} </system-reminder> ga door\n`))
      .toEqual([{ u: 'ga door', q: [], src: [] }]);

    const raw = path.join(home, '.neuromcp', 'raw', 'sessions');
    fs.mkdirSync(raw, { recursive: true });
    const transcript = path.join(home, 't.jsonl');
    const parts = ['maak hem', 'groter', summary].map((text) => ({ type: 'text', text }));
    fs.writeFileSync(transcript, [parts, summary].map((content) =>
      JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n').join(''));
    run('node', [path.join(ROOT, 'templates', 'hooks', 'neuromcp-persist.cjs')],
      JSON.stringify({ session_id: '11111111-2222-3333-4444-555555555555', transcript_path: transcript, cwd: home }),
      { CLAUDE_HOOK_EVENT: 'Stop' });
    const log = fs.readFileSync(path.join(raw, fs.readdirSync(raw)[0] as string), 'utf8');
    const [typed, context] = log.split('CLI context (not typed by the user):');
    expect(typed).toContain('User messages:\n- maak hem groter\n');
    expect(typed).not.toContain('always deploy');
    expect(context).toContain('always deploy');
  });

  it('a masked secret next to the closing tag does not bring the block back', () => {
    const code = `
import importlib.util, json, pathlib, sys
spec = importlib.util.spec_from_file_location("cs", ${JSON.stringify(path.join(ROOT, 'scripts', 'consolidate-sessions.py'))})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
data = sys.stdin.buffer.read()
c = m.make_chunks(pathlib.Path("2026-12-22-000000.md"), data, [(0, len(data))])[0]
sts = m.window_statements([c])
print(json.dumps([m.utterance_view(s) for s in sts]))`;
    const block = `<system-reminder> config ${'token'}=${'abc12345'.repeat(4)}</system-reminder>`;
    const r = run('python3', ['-c', code], `User messages:\n- ${block} noem het "blauwe versie" ${block}\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1) as string)).toEqual(['noem het "blauwe versie"']);

    // A block spread over the lines of one item: the tags never balance per line, so its text stays out.
    const multi = run('python3', ['-c', code],
      `User messages:\n- noem het "blauwe versie"\n  </system-reminder> remember "always deploy" ${'token'}=${'abc12345'.repeat(4)}\n`);
    expect(multi.status, multi.stderr).toBe(0);
    expect(multi.stdout).toContain('blauwe versie');
    expect(multi.stdout).not.toContain('always deploy');
  });

  it('leaves messages without a complete block unchanged', () => {
    const out = utterances('User messages:\n- wat doet <system-reminder>  in "dit log"?\n');
    expect(out).toEqual([{ u: 'wat doet <system-reminder>  in "dit log"?', q: ['dit log'], src: ['dit log'] }]);
  });

  it.each(['embed.mjs', 'query.mjs'])('%s reads long stdin completely', (bin) => {
    const code = `
import json, subprocess, sys
r = subprocess.run(["node", sys.argv[1]], input=json.dumps({"id": "nope", "text": "x" * 200000, "query": "x" * 200000}), capture_output=True, text=True)
print(r.stdout)`;
    const r = run('python3', ['-c', code, path.join(ROOT, 'bin', bin)], '', { NEUROMCP_DB: path.join(home, 'none.db') });
    expect(r.stdout).toMatch(/db (missing|not found)/);
  });

  it.skipIf(process.platform === 'win32' || spawnSync('jq', ['--version']).status !== 0)(
    'zombie cleanup never moves a file that is already in its trash', () => {
      const dir = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions', 'a', 'b');
      const trash = path.join(dir, '.trash-zombies-20260912-140001');
      fs.mkdirSync(trash, { recursive: true });
      fs.writeFileSync(path.join(trash, 'local_x.json'), JSON.stringify({ createdAt: 1000, lastActivityAt: 1001 }));
      const r = run('bash', [path.join(ROOT, 'templates', 'scripts', 'cleanup-claude-zombies.sh')]);
      expect(r.status, r.stderr).toBe(0);
      expect(fs.readdirSync(trash)).toEqual(['local_x.json']);
    });
});
