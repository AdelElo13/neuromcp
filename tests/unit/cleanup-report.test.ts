import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * R13 (0.3 point 5): the cleanup REPORT lists what older versions left behind (CLI text stored as the user's words,
 * repeated code-written lines within a window, a rule on two pages) and never changes anything.
 */
const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'cleanup-report.py');
const PY = spawnSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
const PRE = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation. Summary: x';

function dataDir(polluted: boolean): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nmcp-clean-'));
  fs.mkdirSync(path.join(d, 'wiki', 'projects'), { recursive: true });
  const db = path.join(d, 'memory.db');
  spawnSync(PY, ['-c', `import sqlite3,sys
c=sqlite3.connect(sys.argv[1]); c.execute("create table memories (id text, content text, category text, is_deleted int)")
rows=[("a","zet hem op slot","statement",0)] + ([("b",sys.argv[2],"statement",0),("c","<local-command-stdout>ok</local-command-stdout>","statement",0),("d",sys.argv[2],"statement",1)] if sys.argv[3]=="1" else [])
c.executemany("insert into memories values (?,?,?,?)", rows); c.commit()`, db, PRE, polluted ? '1' : '0']);
  const sec = (k: string, src: string, lines: string[]) => `<!-- neuromcp:batch ${k} -->\n<!-- neuromcp:sources ${src} -->\n## [d]\n${lines.join('\n')}\n\n`;
  const home = polluted
    ? sec('aa', 's.md@0-9/9', ['- User statement (verbatim): zet hem op slot', `- User statement (verbatim): ${PRE}`])
      + sec('bb', 's.md@0-9/9', ['- User statement (verbatim): zet hem op slot', '- The user\'s rule: "always tag releases before deploying."'])
      + sec('cc', 't.md@0-5/5', ['- User statement (verbatim): zet hem op slot'])
    : sec('aa', 's.md@0-9/9', ['- User statement (verbatim): zet hem op slot']);
  fs.writeFileSync(path.join(d, 'wiki', 'projects', 'home.md'), home);
  fs.writeFileSync(path.join(d, 'wiki', 'projects', 'acme-api.md'), sec('dd', 's.md@0-9/9', ['- The user\'s rule: "always tag releases before deploying"']));
  return d;
}
const tree = (d: string): string => fs.readdirSync(d, { recursive: true, withFileTypes: true } as any)
  .filter((x: any) => x.isFile()).map((x: any) => path.join(x.parentPath ?? x.path, x.name)).sort()
  .map((f: string) => `${f}:${createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`).join('\n');

describe('cleanup-report.py — read-only report of old pollution', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  it('a polluted data dir: CLI text rows and lines, a repeat within one window, a rule on two pages; deleted rows and other windows ignored', () => {
    const d = dataDir(true); dirs.push(d);
    const r = spawnSync(PY, [SCRIPT, d], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.counts).toEqual({ cli_text_statements: 2, cli_text_wiki_lines: 1, repeated_lines: 1, rule_on_two_pages: 1 });
    expect(out.repeated_lines[0].text).toContain('zet hem op slot');
    expect(out.rule_on_two_pages[0].pages).toEqual(['wiki/projects/acme-api.md', 'wiki/projects/home.md']);
  });

  it('Codex review: the same rule on two NAMED pages (no general page involved) is reported too; a missing wiki is not checked', () => {
    const d = dataDir(false); dirs.push(d);
    fs.writeFileSync(path.join(d, 'wiki', 'projects', 'orbit.md'), '- The user\'s rule: "always tag releases before deploying"\n');
    let out = JSON.parse(spawnSync(PY, [SCRIPT, d], { encoding: 'utf8' }).stdout);
    expect(out.rule_on_two_pages).toEqual([{ rule: '- The user\'s rule: "always tag releases before deploying"', pages: ['wiki/projects/acme-api.md', 'wiki/projects/orbit.md'] }]);
    fs.rmSync(path.join(d, 'wiki'), { recursive: true });
    out = JSON.parse(spawnSync(PY, [SCRIPT, d], { encoding: 'utf8' }).stdout);
    expect(out.not_checked).toContain('wiki missing');
  });

  it('a clean data dir reports nothing', () => {
    const d = dataDir(false); dirs.push(d);
    const out = JSON.parse(spawnSync(PY, [SCRIPT, d], { encoding: 'utf8' }).stdout);
    expect(out.counts).toEqual({ cli_text_statements: 0, cli_text_wiki_lines: 0, repeated_lines: 0, rule_on_two_pages: 0 });
  });

  it('a WAL database (open writer, rows only in the -wal file): the rows are reported and no file appears or changes', () => {
    const d = dataDir(false); dirs.push(d);
    const db = path.join(d, 'memory.db');
    const code = `import sqlite3, subprocess, sys, json, hashlib, os
c = sqlite3.connect(sys.argv[1]); c.execute("pragma journal_mode=wal"); c.execute("pragma wal_autocheckpoint=0")
c.execute("insert into memories values ('w', ?, 'statement', 0)", (sys.argv[4],)); c.commit()
snap = lambda: sorted((n, hashlib.sha256(open(os.path.join(sys.argv[3], n), 'rb').read()).hexdigest()) for n in os.listdir(sys.argv[3]) if n.startswith('memory.db'))
before = snap()
r = subprocess.run([sys.argv[5], sys.argv[2], sys.argv[3]], capture_output=True, text=True)
after = snap()
c.close()
closed_before = snap()
r2 = subprocess.run([sys.argv[5], sys.argv[2], sys.argv[3]], capture_output=True, text=True)
print(json.dumps({"rc": r.returncode, "counts": json.loads(r.stdout)["counts"], "same": before == after,
                  "closed_same": closed_before == snap(), "closed_files": [n for n, _ in snap()]}))`;
    const r = spawnSync(PY, ['-c', code, db, SCRIPT, d, PRE, PY], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim());
    expect(out.rc).toBe(0);
    expect(out.counts.cli_text_statements).toBe(1);          // the row that lives only in the -wal file
    expect(out.same).toBe(true);
    expect(out.closed_same).toBe(true);                       // a closed WAL database: no -wal/-shm created by the report
    expect(out.closed_files).toEqual(['memory.db']);
  });

  it('never writes: every file is byte-identical after a run, and --apply is refused', () => {
    const d = dataDir(true); dirs.push(d);
    const before = tree(d);
    expect(spawnSync(PY, [SCRIPT, d], { encoding: 'utf8' }).status).toBe(0);
    const a = spawnSync(PY, [SCRIPT, d, '--apply'], { encoding: 'utf8' });
    expect(a.status).toBe(2);
    expect(a.stderr).toMatch(/only reports/);
    expect(tree(d)).toBe(before);
  });
});
