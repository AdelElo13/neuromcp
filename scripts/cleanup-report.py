#!/usr/bin/env python3
"""neuromcp cleanup REPORT (R13, 0.3 point 5): what older versions left behind that the current consolidator would no
longer write. READ-ONLY: it opens the memory database read-only and only reads wiki pages; it never writes, moves or
deletes anything. Repair is a separate, later step that needs the owner's explicit approval and a backup.

  cleanup-report.py <neuromcp data dir>    (the directory holding memory.db and wiki/)   -> JSON on stdout

Reported, each with locations:
  cli_text_statements   stored statement rows whose content is a CLI compaction summary (the CLI's exact preamble) or a
                        full CLI command envelope - CLI-generated text stored as the user's words (R11 2b); read from a private
                        copy of the database (with its -wal), never from the examined directory
  cli_text_wiki_lines   wiki "User statement (verbatim)" lines of that kind
  repeated_lines        code-written lines (verbatim statements, longer-message pointers, canonical rule lines) shown
                        in more than one marked section of the same window (identical sources marker) on a page (R11 2)
  rule_on_two_pages     a canonical user-rule line present on more than one page - any two pages (R13 B4)
"""
import importlib.util
import json
import re
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("consolidate_sessions", HERE / "consolidate-sessions.py")
cs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cs)

VERBATIM = "- User statement (verbatim): "
_MARK = re.compile(r"^<!-- neuromcp:batch ([0-9a-f]+) -->$")
_SOURCES = re.compile(r"^<!-- neuromcp:sources (.*) -->$")


def cli_text(text: str) -> bool:
    t = (text or "").strip()
    return bool(cs._COMPACTION_PREAMBLE_RE.match(t) or cs._TECHNICAL_ENVELOPE_RE.fullmatch(t))


def code_written(line: str) -> bool:
    return line.startswith(VERBATIM) or line.startswith("- A longer user message") or bool(cs._CANONICAL_RULE_LINE_RE.match(line))


def sections(text: str) -> list[dict]:
    out: list[dict] = []
    for n, line in enumerate(text.splitlines(), 1):
        m = _MARK.match(line)
        if m:
            out.append({"key": m.group(1), "sources": None, "lines": []})
        elif out:
            s = _SOURCES.match(line)
            if s and out[-1]["sources"] is None:
                out[-1]["sources"] = s.group(1)
            else:
                out[-1]["lines"].append((n, line))
    return out


def report(data: Path) -> dict:
    out: dict = {"data_dir": str(data), "read_only": True, "cli_text_statements": [], "cli_text_wiki_lines": [],
                 "repeated_lines": [], "rule_on_two_pages": [], "not_checked": []}
    db = data / "memory.db"
    if db.exists():
        # Codex review of the R13 code: even a read-only connection creates -wal/-shm files next to a WAL database. The
        # report reads a private COPY (the database plus its -wal, so committed but unchecked-pointed rows are included);
        # the examined directory is never touched.
        with tempfile.TemporaryDirectory() as tmp:
            for suffix in ("", "-wal"):
                src = data / f"memory.db{suffix}"
                if src.exists():
                    shutil.copyfile(src, Path(tmp) / f"memory.db{suffix}")
            con = sqlite3.connect(str(Path(tmp) / "memory.db"))
            try:
                for rid, content in con.execute("SELECT id, content FROM memories WHERE category = 'statement' AND is_deleted = 0"):
                    if cli_text(content):
                        out["cli_text_statements"].append({"id": rid, "content": (content or "")[:160]})
            finally:
                con.close()
    else:
        out["not_checked"].append("memory.db missing")
    wiki = data / "wiki"
    if not wiki.exists():
        out["not_checked"].append("wiki missing")
        return out
    rules_by_page: dict[str, set[str]] = {}
    for page in sorted(wiki.rglob("*.md")):
        rel = str(page.relative_to(data))
        text = page.read_text(encoding="utf-8", errors="replace")
        for n, line in enumerate(text.splitlines(), 1):
            if line.startswith(VERBATIM) and cli_text(line[len(VERBATIM):]):
                out["cli_text_wiki_lines"].append({"page": rel, "line": n, "text": line[:160]})
            if cs._CANONICAL_RULE_LINE_RE.match(line):
                # the same rule, compared by its normalised quote (a trailing full stop is not another rule)
                rules_by_page.setdefault(rel, {})[cs._norm_quote(line[len("- The user's rule: "):])] = line
        by_window: dict[str, dict[str, list[int]]] = {}
        for s in sections(text):
            if s["sources"] is None:
                continue
            seen_here = set()
            for n, line in s["lines"]:
                if code_written(line) and line not in seen_here:
                    seen_here.add(line)
                    by_window.setdefault(s["sources"], {}).setdefault(line, []).append(n)
        for window in by_window.values():
            for line, lines in window.items():
                if len(lines) > 1:
                    out["repeated_lines"].append({"page": rel, "lines": lines, "text": line[:160]})
    # Codex review of the W13 pre-registration: ONE place per rule over ALL pages (the general page and named pages alike)
    keys = sorted({k for rules in rules_by_page.values() for k in rules})
    for key in keys:
        pages = sorted(p for p, rules in rules_by_page.items() if key in rules)
        if len(pages) > 1:
            line = next(rules_by_page[p][key] for p in pages)
            out["rule_on_two_pages"].append({"rule": line[:160], "pages": pages})
    out["counts"] = {k: len(out[k]) for k in ("cli_text_statements", "cli_text_wiki_lines", "repeated_lines", "rule_on_two_pages")}
    return out


def main() -> int:
    args = sys.argv[1:]
    if "--apply" in args:
        print("cleanup-report.py only reports; repair is not part of this tool and needs the owner's explicit approval",
              file=sys.stderr)
        return 2
    if len(args) != 1 or not Path(args[0]).is_dir():
        print("usage: cleanup-report.py <neuromcp data dir>", file=sys.stderr)
        return 2
    print(json.dumps(report(Path(args[0])), indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
