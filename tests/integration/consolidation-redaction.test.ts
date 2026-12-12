import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.resolve('scripts/consolidate-sessions.py');
const secret = 'sk-' + 'syntheticfixture'.repeat(3);
const bearer = 'SyntheticBearerCredential123';
const password = 'SyntheticPassword123';

function probe(code: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nmcp-redaction-'));
  try {
    const result = spawnSync('python3', ['-c', `import importlib.util, json, sys, sqlite3, hashlib, types
from pathlib import Path
spec = importlib.util.spec_from_file_location('cs', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m._embed_fact = lambda *args: None
secret, bearer, password = sys.argv[2:5]
text = 'Keep the rejection. ' + secret + ' Bearer ' + bearer + ' password=' + password + ' Redis remains rejected.'
${code}`, script, secret, bearer, password], {
      env: { HOME: home, PATH: process.env.PATH, LANG: 'C.UTF-8' }, encoding: 'utf8', timeout: 10000,
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

it('masks source credentials across chunk boundaries without changing source bytes or coordinates', () => {
  const result = probe(`p = Path.home() / 'session.md'
data = ('User messages:\\n- café 雪 ' + text + '\\nCLI context (not typed by the user):\\n- ' + text + '\\n').encode()
p.write_bytes(data)
cut = data.index(secret.encode()) + 9
chunks = m.make_chunks(p, data, [(0, cut), (cut, len(data))])
frags = m.window_fragments(chunks)
before = json.dumps(frags, sort_keys=True)
out = m.fragments_block(chunks, frags)
print(json.dumps({'out': out, 'raw': p.read_bytes() == data, 'unchanged': before == json.dumps(frags, sort_keys=True), 'tail': secret[9:]}))`);
  expect(result.raw).toBe(true);
  expect(result.unchanged).toBe(true);
  expect(result.out).not.toContain(result.tail);
  for (const token of [secret, bearer, password]) expect(result.out).not.toContain(token);
  expect(result.out).toContain('[REDACTED]');
  expect(result.out).toContain('Redis remains rejected.');
});

it('redacts statement rendering and stored content/metadata while retaining source identity and replay idempotency', () => {
  const result = probe(`m.MEMORY_DB.parent.mkdir(parents=True, exist_ok=True)
with sqlite3.connect(m.MEMORY_DB) as db:
 db.executescript("CREATE TABLE memories (id TEXT PRIMARY KEY, content_hash TEXT, content TEXT, namespace TEXT, category TEXT, source TEXT, source_trust TEXT, project_id TEXT, tags TEXT, importance REAL, metadata TEXT); CREATE VIRTUAL TABLE memories_fts USING fts5(content, summary, tags, category);")
st = {'text': text, 'utterance': text, 'session': '2026-01-01-test.md', 'source_sha256': hashlib.sha256(text.encode()).hexdigest(), 'start': 0, 'end': len(text.encode())}
original = dict(st)
wiki = m.append_statements('## Test\\n', [st]) + '\\n'.join(m.render_user_utterance_lines([text], st['session']))
first = m.persist_statements([st], 'test'); second = m.persist_statements([st], 'test')
with sqlite3.connect(m.MEMORY_DB) as db: rows = db.execute('SELECT content_hash, content, metadata FROM memories').fetchall()
print(json.dumps({'wiki': wiki, 'rows': rows, 'unchanged': st == original, 'identity': m._statement_identity(st), 'counts': [first, second]}))`);
  expect(result.unchanged).toBe(true);
  expect(result.counts).toEqual([1, 0]);
  expect(result.rows[0][0]).toBe(result.identity);
  for (const token of [secret, bearer, password]) expect(JSON.stringify(result)).not.toContain(token);
  expect(result.wiki).toContain('redacted');
  expect(result.wiki).not.toContain('(verbatim)');
});

it('redacts the final outbound prompt but leaves a nonsecret prompt byte-identical', () => {
  const result = probe(`seen = []
m.check_call_budget = lambda **kwargs: None
m.subprocess.run = lambda cmd, **kwargs: seen.append(cmd) or types.SimpleNamespace(returncode=0, stdout='ok', stderr='')
m.budgeted_run(['claude', '-p', text])
m.budgeted_run(['claude', '-p', 'Redis remains rejected.'])
print(json.dumps(seen))`);
  for (const token of [secret, bearer, password]) expect(result[0].at(-1)).not.toContain(token);
  expect(result[1].at(-1)).toBe('Redis remains rejected.');
});

it('leaves ordinary prose, paths, hashes and tools intact and redaction is idempotent', () => {
  const result = probe(`ordinary = ['the basic structure stays', 'token budget is 30 calls', 'Negotiate between Codex and Claude',
 'password field blijft leeg', 'de cookie: banner weg', str(Path.home() / 'project/.local/workspace/result.md'),
 'Tools used: mcp__Blender__execute_blender_code, Bash', 'a' * 64]
print(json.dumps({'original': ordinary, 'masked': [m.outbound_redact(s) for s in ordinary],
 'once': m.outbound_redact(text), 'twice': m.outbound_redact(m.outbound_redact(text))}))`);
  expect(result.masked).toEqual(result.original);
  expect(result.twice).toBe(result.once);
});

it('a masked rule still binds to its real source event and can be rendered without losing its rejection', () => {
  const result = probe(`p = Path.home() / '2026-01-01-test.md'
utterance = 'gebruik nooit password=' + password + ' in logs'
data = ('[USER]: ' + utterance + '\\n').encode(); p.write_bytes(data)
window = m.make_chunks(p, data, [(0, len(data))]); frags = m.window_fragments(window)
quote = m.outbound_redact(utterance)
facts = [{'candidate': 0, 'content': quote, 'source_session': p.name, 'subject': 'logging rule',
 'user_rule': {'status': 'rule', 'quote': quote}}]
m.verify_user_rules = lambda rules, acks: (['rule'] * len(rules), [])
quarantine = []
kept, checks = m.resolve_user_rules(facts, window, quarantine)
items, removed, _ = m.structure_items([{'text': '- "' + quote + '"', 'refs': [frags[0]['id']]}], frags, window)
print(json.dumps({'kept': kept, 'checks': checks, 'removed': removed,
 'wiki': m.render_user_utterance_lines(items[0]['user_utterances'], p.name),
 'raw_intact': p.read_bytes() == data, 'expected_source': window[0].source}))`);
  expect(result.raw_intact).toBe(true);
  expect(result.removed).toEqual([]);
  expect(result.kept).toHaveLength(1);
  expect(result.checks[0]).toMatchObject({ outcome: 'rule', event: { source_sha256: result.expected_source } });
  expect(result.wiki.join('\n')).toContain('gebruik nooit password=[REDACTED] in logs');
  expect(JSON.stringify(result.kept)).not.toContain(password);
});

it('the auditor masks split credentials in item, completeness and system fragments', () => {
  const result = probe(`p = Path.home() / 'audit.md'
data = ('[ASSISTANT]: Redis rejected ' + secret + '\\n<task-notification><task-id>' + secret + '</task-id></task-notification>\\n').encode(); p.write_bytes(data)
cut = data.index(secret.encode()) + 9
cut2 = data.rindex(secret.encode()) + 9
window = m.make_chunks(p, data, [(0, cut), (cut, cut2), (cut2, len(data))]); frags = m.window_fragments(window)
seen = []
m.check_call_budget = lambda **kwargs: None
m.subprocess.run = lambda cmd, **kwargs: seen.append(cmd[-1]) or types.SimpleNamespace(returncode=0, stdout='{}', stderr='')
m.audit_items([{'n': 1, 'text': 'Redis rejected', 'refs': [f['id'] for f in frags]}], frags, [], window_frags=frags)
print(json.dumps({'prompt': seen[0], 'tail': secret[9:], 'head': secret[:9], 'system': any(f['speaker'] == 'system' for f in frags)}))`);
  expect(result.prompt).not.toContain(result.tail);
  expect(result.prompt).not.toContain(result.head);
  expect(result.prompt).toContain('Redis rejected');
  expect(result.system).toBe(true);
});

it('ambiguous masked quotes cannot select the first source event or become active rules', () => {
  const result = probe(`p = Path.home() / 'ambiguous.md'
data = b'[USER]: never use password=AlphaSecret123\\n[USER]: never use password=BetaSecret456\\n'; p.write_bytes(data)
window = m.make_chunks(p, data, [(0, len(data))]); quote = 'never use password=[REDACTED]'
m.verify_user_rules = lambda rules, acks: (['rule'] * len(rules), [])
q = []
kept, checks = m.resolve_user_rules([{'candidate': 0, 'content': quote, 'user_rule': {'status': 'rule', 'quote': quote}}], window, q)
print(json.dumps({'kept': kept, 'checks': checks, 'quarantine': q, 'source': m._utterance_source(window, quote)}))`);
  expect(result.kept).toEqual([]);
  expect(result.source.slice(1)).toEqual([null, null, null]);
  expect(result.quarantine).toHaveLength(1);
  expect(result.checks[0].outcome).toBe('no_rule_ambiguous_redaction');
});

it('long masked statements describe redacted storage and never claim full verbatim storage', () => {
  const result = probe(`u = text + ' context' * 80
print(json.dumps({'a': m._statement_wiki_line({'text': u, 'utterance': u, 'session': 'long.md'}), 'b': m.render_user_utterance_lines([u], 'long.md')}))`);
  expect(result.a).toContain('redacted');
  expect(result.b[0]).toContain('redacted');
});

it('real extracted credential quotes remain masked in statement metadata', () => {
  const result = probe(`m.MEMORY_DB.parent.mkdir(parents=True, exist_ok=True)
with sqlite3.connect(m.MEMORY_DB) as db:
 db.executescript("CREATE TABLE memories (id TEXT PRIMARY KEY, content_hash TEXT, content TEXT, namespace TEXT, category TEXT, source TEXT, source_trust TEXT, project_id TEXT, tags TEXT, importance REAL, metadata TEXT); CREATE VIRTUAL TABLE memories_fts USING fts5(content, summary, tags, category);")
p = Path.home() / 'quoted.md'; data = ('[USER]: never log password="' + password + '"\\n').encode(); p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); statements = m.window_statements(w)
m.persist_statements(statements, 'test')
with sqlite3.connect(m.MEMORY_DB) as db: rows = db.execute('SELECT content, metadata FROM memories').fetchall()
print(json.dumps({'count': len(statements), 'rows': rows}))`);
  expect(result.count).toBe(1);
  expect(JSON.stringify(result.rows)).not.toContain(password);
});

it('does not erase ordinary colon phrases or numeric token counts', () => {
  const result = probe(`values = ['token: 30 calls', 'secret: the plan is simple', 'token=12345678', 'password=ordinaryword']
print(json.dumps({'before': values, 'after': [m.outbound_redact(v) for v in values]}))`);
  expect(result.after).toEqual(result.before);
});

it('uses the full source context for an utterance inside a PEM credential', () => {
  const result = probe(`p = Path.home() / 'pem.md'
data = b'-----BEGIN PRIVATE KEY-----\\n[USER]: SyntheticKeyMaterial123\\n-----END PRIVATE KEY-----\\n'; p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); frags = m.window_fragments(w)
rec = m._utterance_record(next(f for f in frags if f['speaker'] == 'user'))
print(json.dumps({'line': m._statement_wiki_line(rec), 'expected': m.source_view(data, rec['start'], rec['end'])}))`);
  expect(result.line).not.toContain('SyntheticKeyMaterial123');
  expect(result.line).toContain(result.expected);
  expect(result.line).toContain('(redacted)');
});

it('repair intent item maps describe the same redacted line as their page', () => {
  const result = probe(`u = 'never log password=' + password
rec = {'text': u, 'utterance': u, 'session': 'repair.md', 'source_sha256': 'abc', 'start': 0, 'end': len(u)}
m.has_new_content = lambda *a: False
m.repair_verbatim_omissions = lambda *a: ({'obligations': {}}, [rec], [{'obligation_id': 'o1'}])
seen = []
m.write_intent = lambda key, record: seen.append(record)
m.apply_intent = lambda *a: None
m.crash_point = lambda *a: None
m.repair_obligation_revision('test', m.WIKI_DIR / 'projects/test.md', [], [], 'key', 'base', 1,
 {'prior_chunks': [], 'obligations': [{'id': 'o1'}], 'given_up_now': [], 'invalidated': []}, [], [])
print(json.dumps({'section': seen[0]['section'], 'items': seen[0]['item_map']}))`);
  expect(result.items[0].rendered).toContain('(redacted)');
  expect(result.section).toContain(result.items[0].rendered);
  expect(JSON.stringify(result)).not.toContain(password);
});

it('caches multi-megabyte source spans while preserving each fragment and raw coordinate', () => {
  const result = probe(`data = (('plain context ' * 20 + '\\n') * 12000 + secret).encode()
m._source_secret_spans.cache_clear()
end = 0; safe = []
for a, b in m.chunk_ranges(data, 0, len(data), 6000):
 assert a == end
 safe.append(m.source_view(data, a, b)); end = b
info = m._source_secret_spans.cache_info()
print(json.dumps({'complete': end == len(data), 'misses': info.misses, 'hits': info.hits,
 'leak': secret in ''.join(safe), 'retained': ''.join(safe).startswith('plain context ')}))`);
  expect(result).toMatchObject({ complete: true, misses: 1, leak: false, retained: true });
  expect(result.hits).toBeGreaterThan(500);
});

it('keeps parser-normalized nonsecret multiline statements byte-identical', () => {
  const result = probe(`p = Path.home() / 'spacing.md'
data = b'User messages:\\n- Keep "Redis" rejected.\\n\\n  Do not reopen.\\n'; p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); st = m.window_statements(w)[0]
print(json.dumps({'raw': st['utterance'], 'view': m.utterance_view(st)}))`);
  expect(result.view).toBe(result.raw);
});

it('preserves legacy acknowledgement content and identity without adding quotes', () => {
  const result = probe(`m.MEMORY_DB.parent.mkdir(parents=True, exist_ok=True)
with sqlite3.connect(m.MEMORY_DB) as db:
 db.executescript("CREATE TABLE memories (id TEXT PRIMARY KEY, content_hash TEXT, content TEXT, namespace TEXT, category TEXT, source TEXT, source_trust TEXT, project_id TEXT, tags TEXT, importance REAL, metadata TEXT, is_deleted INTEGER DEFAULT 0); CREATE VIRTUAL TABLE memories_fts USING fts5(content, summary, tags, category);")
rec = {'quote': 'ok', 'session': 'ack.md', 'source_sha256': 'source', 'acknowledges_candidates': []}
record = {'ack_statements': [rec]}
first = m.persist_ack_statements(record); second = m.persist_ack_statements(record)
with sqlite3.connect(m.MEMORY_DB) as db: rows = db.execute('SELECT content_hash, content, metadata FROM memories').fetchall()
print(json.dumps({'counts': [first, second], 'rows': rows, 'legacy': hashlib.sha256(b'ack|ack.md|source|ok').hexdigest()}))`);
  expect(result.counts).toEqual([1, 0]);
  expect(result.rows[0][0]).toBe(result.legacy);
  expect(result.rows[0][1]).toBe('ok');
  expect(JSON.parse(result.rows[0][2]).redacted).toBeUndefined();
});

it('preserves two distinct raw events despite identical masked content, including replay without source cache', () => {
  const result = probe(`m.MEMORY_DB.parent.mkdir(parents=True, exist_ok=True)
with sqlite3.connect(m.MEMORY_DB) as db:
 db.executescript("CREATE TABLE memories (id TEXT PRIMARY KEY, content_hash TEXT, content TEXT, namespace TEXT, category TEXT, source TEXT, source_trust TEXT, project_id TEXT, tags TEXT, importance REAL, metadata TEXT); CREATE VIRTUAL TABLE memories_fts USING fts5(content, summary, tags, category);")
p = Path.home() / 'two.md'; data = b'[USER]: never log password="AlphaSecret123"\\n[USER]: never log password="BetaSecret456"\\n'; p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); statements = m.window_statements(w)
expected = [hashlib.sha256(('statement|two.md|' + hashlib.sha256(data).hexdigest() + '|' + str(s['start']) + '|' + str(s['end'])).encode()).hexdigest() for s in statements]
m.SOURCE_BYTES.clear(); m.USER_UTTERANCES.clear()
first = m.persist_statements(statements, 'test'); second = m.persist_statements(statements, 'test')
with sqlite3.connect(m.MEMORY_DB) as db: rows = db.execute('SELECT content_hash, content, metadata FROM memories ORDER BY content_hash').fetchall()
print(json.dumps({'counts': [first, second], 'rows': rows, 'expected': sorted(expected)}))`);
  expect(result.counts).toEqual([2, 0]);
  expect(result.rows.map((r: string[]) => r[0])).toEqual(result.expected);
  expect(result.rows[0][1]).toBe(result.rows[1][1]);
  expect(JSON.stringify(result.rows)).not.toMatch(/AlphaSecret123|BetaSecret456/);
});

it('context-masked statement lines deduplicate and canonical ownership uses the same view', () => {
  const result = probe(`p = Path.home() / 'context.md'
data = b'-----BEGIN PRIVATE KEY-----\\n[USER]: "SyntheticKeyMaterial123"\\n-----END PRIVATE KEY-----\\n'; p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); st = m.window_statements(w)[0]
section = m.append_statements('## Test\\n', [st]); twice = m.append_statements(section, [st])
rule = '''- The user's rule: "[REDACTED]"'''
events = m.code_line_events({'statements': [st], 'section': rule})
print(json.dumps({'section': section, 'twice': twice, 'ownership': bool(events.get(rule))}))`);
  expect(result.twice).toBe(result.section);
  expect(result.ownership).toBe(true);
});

it('redacts multiline credentials in git-history fragments before line splitting', () => {
  const result = probe(`history = '-----BEGIN PRIVATE KEY-----\\nSyntheticKeyMaterial123\\n-----END PRIVATE KEY-----'
frags = m.window_fragments([], history)
print(json.dumps(m.fragments_block([], frags)))`);
  expect(result).not.toContain('SyntheticKeyMaterial123');
  expect(result).toContain('[REDACTED]');
});

it('a masked extracted user quote cannot bypass user attribution through a non-user reference', () => {
  const result = probe(`p = Path.home() / 'quotes.md'
data = ('[USER]: never log password="' + password + '"\\n[ASSISTANT]: logs were checked\\n').encode(); p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); frags = m.window_fragments(w)
ref = next(f['id'] for f in frags if f['speaker'] == 'other')
kept, removed, _ = m.structure_items([{'text': '- "[REDACTED]"', 'refs': [ref]}], frags, w)
print(json.dumps({'kept': kept, 'removed': removed}))`);
  expect(result.kept).toEqual([]);
  expect(result.removed[0].reason).toBe('quotes user words without referencing them');
});

it('journal recovery preserves contextual masks after all raw caches disappear', () => {
  const result = probe(`p = Path.home() / 'restart.md'
data = b'-----BEGIN PRIVATE KEY-----\\n[USER]: "SyntheticKeyMaterial123"\\n-----END PRIVATE KEY-----\\n'; p.write_bytes(data)
w = m.make_chunks(p, data, [(0, len(data))]); st = m.window_statements(w)[0]
m.write_intent('test', {'statements': [st]})
loaded = json.loads((m.JOURNAL_DIR / 'test.intent.json').read_text())['statements'][0]
m.SOURCE_BYTES.clear(); m.USER_UTTERANCES.clear(); m.USER_UTTERANCE_ENDS.clear()
print(json.dumps({'body': m.utterance_view(loaded), 'quote': m.statement_quote_view(loaded, 'text'),
 'identity': m._statement_identity(loaded) == m._statement_identity(st)}))`);
  expect(result.identity).toBe(true);
  expect(result.body).toBe('[REDACTED]');
  expect(result.quote).toBe('[REDACTED]');
});

it('git redaction leaves legacy fragment reference identities unchanged', () => {
  const result = probe(`frags = m.window_fragments([], 'commit abc123: plain description')
print(json.dumps(m.resolve_refs([frags[0]['id']], frags)))`);
  expect(Object.keys(result[0]).sort()).toEqual(['end', 'session', 'source', 'speaker', 'start']);
});

it('rejects a saved redaction view rebound to another source event', () => {
  const result = probe(`st = {'text': text, 'utterance': text, 'session': 'binding.md', 'source_sha256': 'source', 'start': 0, 'end': len(text)}
m.write_intent('bound', {'statements': [st]})
loaded = json.loads((m.JOURNAL_DIR / 'bound.intent.json').read_text())['statements'][0]
loaded['start'] = 1
try:
 m.utterance_view(loaded); denied = False
except m.FactWriteError:
 denied = True
print(json.dumps(denied))`);
  expect(result).toBe(true);
});
