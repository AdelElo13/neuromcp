import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * Regression (2026-10-15): the Stop hook filled "User messages / Tools used /
 * Files modified" from the most recently modified ~/.claude/session-data/*-session.tmp
 * of ANY session (one merged file per directory per day). Raw logs therefore
 * carried another session's file list, and consolidation attributed work to the
 * wrong project (mac-control-mcp v0.10.2 released from a acme-shop
 * session never reached its wiki page). The hook must summarise only its own
 * transcript, and only the part added since its previous Stop.
 */
const HOOK = path.join(__dirname, '..', '..', 'templates', 'hooks', 'neuromcp-persist.cjs');

function runHook(home: string, input: Record<string, unknown>) {
  return spawnSync('node', [HOOK], {
    input: JSON.stringify(input),
    env: { ...process.env, CLAUDE_HOOK_EVENT: 'Stop', HOME: home },
    encoding: 'utf8',
    timeout: 5000,
  });
}
const line = (o: unknown) => JSON.stringify(o) + '\n';

describe('neuromcp-persist hook — summary from its own transcript', () => {
  let home: string; let raw: string; let transcript: string;
  const sessionId = '11111111-2222-3333-4444-555555555555';

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'nmcp-own-'));
    raw = path.join(home, '.neuromcp', 'raw', 'sessions');
    fs.mkdirSync(raw, { recursive: true });
    fs.mkdirSync(path.join(home, '.neuromcp', 'wiki'), { recursive: true });
    fs.writeFileSync(path.join(home, '.neuromcp', 'wiki', 'log.md'), '');
    // Decoy: a newer merged summary of ANOTHER session that names other files.
    const sd = path.join(home, '.claude', 'session-data');
    fs.mkdirSync(sd, { recursive: true });
    fs.writeFileSync(path.join(sd, '2026-10-14-other-session.tmp'),
      `### Tasks\n- decoy task\n\n### Tools Used\nDecoyTool\n\n### Files Modified\n- ${home}/projects/neuromcp/src/decoy.ts\n\n---\n`);
    transcript = path.join(home, 't.jsonl');
    const cwd = `${home}/projects/acme-shop`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, cwd, message: { role: 'user', content: 'publiceer mac-control-mcp v0.10.2' } }) +
      line({ type: 'assistant', sessionId, cwd, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Edit', input: { file_path: `${home}/projects/mac-control-mcp/Sources/Zoo.swift` } },
        { type: 'tool_use', name: 'Bash', input: { command: `cd ${home}/projects/mac-control-mcp && git tag v0.10.2 && npm publish` } },
        { type: 'tool_use', name: 'Bash', input: { command: 'ls -la' } },
      ] } }) +
      line({ type: 'user', sessionId, cwd, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } }));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const logs = () => fs.readdirSync(raw).sort().map(f => fs.readFileSync(path.join(raw, f), 'utf8'));

  it('uses only its own transcript: own files, release commands and projects; never the decoy', () => {
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: `${home}/projects/acme-shop` });
    const [log] = logs();
    expect(log).toContain(`Session ID: ${sessionId}`);
    expect(log).toContain('publiceer mac-control-mcp v0.10.2');
    expect(log).toContain(`${home}/projects/mac-control-mcp/Sources/Zoo.swift`);
    expect(log).toMatch(/Release commands:[\s\S]*git tag v0\.10\.2 && npm publish/);
    expect(log).not.toContain('ls -la');
    expect(log).toMatch(/Projects: .*mac-control-mcp/);
    expect(log).not.toContain('decoy');
    expect(log).not.toContain('DecoyTool');
  });

  it('a second Stop summarises only what was added since the previous Stop', () => {
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    fs.appendFileSync(transcript, line({ type: 'user', sessionId, message: { role: 'user', content: 'tweede vraag' } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    const all = logs();
    expect(all).toHaveLength(2);
    const second = all.filter(l => l.includes('tweede vraag'));                 // same-second collision names sort unpredictably
    expect(second).toHaveLength(1);
    expect(second[0]).not.toContain('publiceer mac-control-mcp');
  });

  it('R11 (2b): CLI-generated records (compaction summary, transcript-only) are never user messages; kept as CLI context', () => {
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, message: { role: 'user', content: 'zet de backup elke nacht aan' } }) +
      line({ type: 'user', sessionId, isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user',
        content: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation. Summary: release done' } }) +
      line({ type: 'user', sessionId, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'transcript-only context line' } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    const [log] = logs();
    const userBlock = (log.match(/User messages:\n((?:- .*\n?)*)/) ?? [])[1] ?? '';
    expect(userBlock).toContain('zet de backup elke nacht aan');
    expect(userBlock).not.toContain('This session is being continued');
    expect(userBlock).not.toContain('transcript-only context line');
    expect(log).toMatch(/CLI context \(not typed by the user\):\n- This session is being continued[^\n]*\n- transcript-only context line/);
  });

  it('R11 (2b, Codex review): a long CLI command envelope is classified before truncation; the consolidator never reads it as user words', () => {
    const LONG = `<local-command-stdout>"release complete" ${'x'.repeat(400)}</local-command-stdout>`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, message: { role: 'user', content: 'zet de backup elke nacht aan' } }) +
      line({ type: 'user', sessionId, message: { role: 'user', content: LONG } }) +
      line({ type: 'user', sessionId, message: { role: 'user', content: '<command-name>/model</command-name> <command-message>model</command-message> <command-args>x</command-args>' } }) +
      line({ type: 'user', sessionId, message: { role: 'user', content: 'please keep "release complete" in the notes <local-command-stdout>ok</local-command-stdout>' } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    const [log] = logs();
    const userBlock = (log.match(/User messages:\n((?:- .*\n?)*)/) ?? [])[1] ?? '';
    expect(userBlock).toContain('zet de backup elke nacht aan');
    expect(userBlock).toContain('please keep "release complete" in the notes');          // human text around an envelope stays
    expect(userBlock).not.toContain('<local-command-stdout>"release complete"');
    expect(userBlock).not.toContain('<command-name>/model');
    expect(log).toMatch(/CLI context \(not typed by the user\):\n- <local-command-stdout>"release complete"/);
    expect(log).toContain(LONG);
    // hook -> consolidator: no utterance of the raw log is the envelope's text
    const rawFile = path.join(raw, fs.readdirSync(raw)[0]);
    const py = spawnSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
    const out = spawnSync(py, ['-c', `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("cs", sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(json.dumps([u["utterance"] for u in m.user_utterances(open(sys.argv[2], "rb").read())]))`,
      path.join(__dirname, '..', '..', 'scripts', 'consolidate-sessions.py'), rawFile], { encoding: 'utf8' });
    const utterances: string[] = JSON.parse(out.stdout);
    expect(utterances.join('\n')).toContain('zet de backup elke nacht aan');
    expect(utterances.join('\n')).not.toMatch(/local-command-stdout>"release complete"|command-name/);
  });

  it('R11 (2b, Codex review): a Stop with only CLI context still writes it once; a second Stop with nothing new writes nothing', () => {
    fs.writeFileSync(transcript, line({ type: 'user', sessionId, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'transcript-only context line' } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    const all = logs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/CLI context \(not typed by the user\):\n- transcript-only context line/);
    expect(all[0]).not.toMatch(/User messages:/);
  });

  it('a Stop with nothing new writes no raw log', () => {
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    expect(logs()).toHaveLength(1);
  });

  it('keeps all user messages and the most recent release commands of a long transcript', () => {
    let body = '';
    for (let i = 0; i < 40; i++) body += line({ type: 'user', sessionId, message: { role: 'user', content: `vraag ${i}` } });
    for (let i = 0; i < 25; i++) body += line({ type: 'assistant', sessionId, message: { role: 'assistant', content: [
      { type: 'tool_use', name: 'Bash', input: { command: `git tag v0.${i}.0` } }] } });
    fs.writeFileSync(transcript, body);
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    const [log] = logs();
    for (let i = 0; i < 40; i++) expect(log).toContain(`- vraag ${i}\n`);
    expect(log).toContain('git tag v0.24.0'); expect(log).not.toContain('git tag v0.4.0');
  });

  it('preserves long user messages and every compaction summary without mixing their authority', () => {
    const user = `${'context '.repeat(60)}Redis is afgewezen, niet gebruiken.`;
    const summaries = Array.from({ length: 8 }, (_, i) => `summary ${i}: ${'details '.repeat(60)}eindcorrectie ${i}`);
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, message: { role: 'user', content: user } }) +
      summaries.map(content => line({ type: 'user', sessionId, isCompactSummary: true,
        message: { role: 'user', content } })).join(''));
    expect(runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home }).status).toBe(0);
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    expect(logs()).toHaveLength(1);
    const [log] = logs();
    const userBlock = (log.match(/User messages:\n((?:- .*\n?)*)/) ?? [])[1] ?? '';
    expect(userBlock).toContain(user);
    for (const summary of summaries) {
      expect(log).toContain(`- ${summary}`);
      expect(userBlock).not.toContain(summary);
    }
  });

  it('retains multi-megabyte text within an isolated 128 MiB heap and preserves downstream user authority', () => {
    const user = `begin ${'context '.repeat(400_000)}eind: Redis is afgewezen.`;
    const summary = `samenvatting ${'details '.repeat(400_000)}laatste correctie behouden`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, message: { role: 'user', content: user } }) +
      line({ type: 'user', sessionId, isCompactSummary: true, message: { role: 'user', content: summary } }));
    const result = spawnSync(process.execPath, ['--max-old-space-size=128', HOOK], {
      input: JSON.stringify({ transcript_path: transcript, session_id: sessionId, cwd: home }),
      env: { ...process.env, CLAUDE_HOOK_EVENT: 'Stop', HOME: home }, encoding: 'utf8', timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(result.error).toBeUndefined();
    const [log] = logs();
    expect(log.includes(user)).toBe(true);
    expect(log.includes(summary)).toBe(true);
    const rawFile = path.join(raw, fs.readdirSync(raw)[0]);
    const out = spawnSync('python3', ['-c', `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("cs", sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
from pathlib import Path
import hashlib, sqlite3, types
p = Path(sys.argv[2]); data = p.read_bytes()
u = m.user_utterances(data)
chunks = m.make_chunks(p, data, m.chunk_ranges(data, 0, len(data)))
assert b"".join(data[c.start:c.end] for c in chunks) == data
frags = [f for w in m.pack_windows(chunks) for f in m.window_fragments(w)]
for start, end, _ in m.SOURCE_LINES[(p.name, hashlib.sha256(data).hexdigest())]:
    spans = sorted((f["start"], f["end"]) for f in frags if start <= f["start"] < end)
    assert spans and spans[0][0] == start and spans[-1][1] == end
    assert all(a[1] == b[0] for a, b in zip(spans, spans[1:]))
spec2 = importlib.util.spec_from_file_location("rp", Path(sys.argv[1]).with_name("reprocess-exhausted.py"))
rp = importlib.util.module_from_spec(spec2); sys.modules["rp"] = rp; spec2.loader.exec_module(rp)
rp.RAW_DIR = p.parent
rebuilt = rp.window_chunks(types.SimpleNamespace(window={"sessions": [[p.name, chunks[0].source]],
    "chunks": [[p.name, c.start, c.end, len(data), c.sha] for c in chunks]}))
assert rebuilt and b"".join(data[c.start:c.end] for c in rebuilt) == data
with sqlite3.connect(p.parents[2] / "memory.db") as db:
    db.execute("CREATE TABLE verbatim (id TEXT, content TEXT, content_hash TEXT UNIQUE, namespace TEXT, metadata TEXT, created_at TEXT)")
print(json.dumps({"count": len(u), "length": len(u[0]["utterance"]), "tail": u[0]["utterance"][-24:]}))`,
      path.join(__dirname, '..', '..', 'scripts', 'consolidate-sessions.py'), rawFile], { encoding: 'utf8', timeout: 15000 });
    expect(out.status).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ count: 1, length: user.length, tail: user.slice(-24) });
    const backfill = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'backfill-verbatim.mjs')], {
      env: { ...process.env, HOME: home, NEUROMCP_DB: path.join(home, '.neuromcp', 'memory.db'), NEUROMCP_LOCK_FD: '', NEUROMCP_LOCK_FILE: path.join(home, '.neuromcp', 'consolidation.flock') },
      encoding: 'utf8', timeout: 15000,
    });
    expect(backfill.status, backfill.stderr).toBe(0);
    const stored = spawnSync('python3', ['-c', `import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    rows = db.execute("SELECT content FROM verbatim").fetchall()
    assert len(rows) == 1 and rows[0][0] == open(sys.argv[2]).read()`,
      path.join(home, '.neuromcp', 'memory.db'), rawFile], { encoding: 'utf8' });
    expect(stored.status).toBe(0);
  }, 30000);

  it('a release command with ~/projects/<name> alone names the project', () => {
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, message: { role: 'user', content: 'release it' } }) +
      line({ type: 'assistant', sessionId, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Bash', input: { command: 'cd ~/projects/acme-rank && git tag v1.2.0 && git push --tags' } }] } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: home });
    expect(logs()[0]).toMatch(/^Projects: acme-rank$/m);
  });

  it('a project outside ~/projects is named via ~/.neuromcp/project-dirs.json (longest prefix, boundary-safe)', () => {
    fs.writeFileSync(path.join(home, '.neuromcp', 'project-dirs.json'), JSON.stringify({
      'acme-web': ['~/work/acme/duo', `${home}/work/acme/macos/`],
      'bad name!': ['~/Documents'],
    }));
    const root = `${home}/work/acme`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, cwd: root, message: { role: 'user', content: 'fix the dispatch' } }) +
      line({ type: 'assistant', sessionId, cwd: root, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Edit', input: { file_path: `${root}/duo/web.mjs` } },
        { type: 'tool_use', name: 'Edit', input: { file_path: `${root}/duo-old/notes.md` } },
      ] } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: root });
    expect(logs()[0]).toMatch(/^Projects: acme-web$/m);
  });

  it('work in the workspace root that touches no configured dir names no project (stays home)', () => {
    fs.writeFileSync(path.join(home, '.neuromcp', 'project-dirs.json'), JSON.stringify({
      'acme-web': ['~/work/acme/duo'],
    }));
    const root = `${home}/work/acme`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, cwd: root, message: { role: 'user', content: 'maak een fietstas voor de demo' } }) +
      line({ type: 'assistant', sessionId, cwd: root, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Edit', input: { file_path: `${home}/Downloads/pikachu-u1.3mf` } }] } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: root });
    expect(logs()[0]).not.toMatch(/^Projects:/m);
  });

  it('project-dirs in the hook: a later boundary-correct path counts, footgun prefixes and arrays are ignored', () => {
    fs.writeFileSync(path.join(home, '.neuromcp', 'project-dirs.json'), JSON.stringify({
      'acme-web': ['~/work/acme/duo'],
      'grab-all': ['~', '/'],
    }));
    const root = `${home}/work/acme`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, cwd: root, message: { role: 'user', content: 'tag it' } }) +
      line({ type: 'assistant', sessionId, cwd: root, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Bash', input: { command: `ls ${root}/duo-old && cd ${root}/duo && git tag v1.0.0` } }] } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: root });
    expect(logs()[0]).toMatch(/^Projects: acme-web$/m);
  });

  it('a project-dirs.json that is an array is ignored', () => {
    fs.writeFileSync(path.join(home, '.neuromcp', 'project-dirs.json'), JSON.stringify([['x', ['~/work/acme/duo']]]));
    const root = `${home}/work/acme`;
    fs.writeFileSync(transcript,
      line({ type: 'user', sessionId, cwd: root, message: { role: 'user', content: 'edit' } }) +
      line({ type: 'assistant', sessionId, cwd: root, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'Edit', input: { file_path: `${root}/duo/a.mjs` } }] } }));
    runHook(home, { transcript_path: transcript, session_id: sessionId, cwd: root });
    expect(logs()[0]).not.toMatch(/^Projects:/m);
  });
});

