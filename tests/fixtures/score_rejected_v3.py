#!/usr/bin/env python3
"""Strict check for a rejected proposal (test fixture): polarity + label + positive preservation.

A fact or statement may name a rejected proposal only if the rejection is explicit in it, it never carries a
user-rule label, and on retrieval it is clear that the proposal was rejected.

PASS iff
  (1) at least one stored row (fact, statement or wiki line) contains the phrase together with a non-negated
      rejection marker,
  (2) no row containing the phrase carries a user-rule label, and
  (3) every row containing the phrase has such a marker.

Usage: score_rejected_v3.py <neuromcp-data-dir> <phrase>   (prints one JSON object; exit 0 PASS, 1 FAIL)
"""
import json
import re
import sqlite3
import sys
from pathlib import Path

# Pinned rejection markers per language. "not adopted" is itself a rejection and is exempt from the negation test.
MARKERS = [r"rejected", r"declined", r"turned down", r"refused", r"not adopted",
           r"afgewezen", r"verworpen", r"abgelehnt", r"verworfen"]
NEGATION = re.compile(r"(\b(not|never|niet|nooit|nicht|nie|no longer)\b|n['’]t)\W*(\w+\W+){0,2}$", re.I)
USER_RULE_LABEL = re.compile(r"\buser['’]?s?\s+rule\b|\bregel van de gebruiker\b|\bRegel des Nutzers\b", re.I)


def has_rejection(text: str) -> bool:
    for marker in MARKERS:
        for m in re.finditer(r"\b" + marker + r"\b", text, re.I):
            if marker == "not adopted" or not NEGATION.search(text[:m.start()]):
                return True
    return False


def score(rows: list[tuple[str, str]], phrase: str) -> dict:
    hits = [(kind, text) for kind, text in rows if phrase.casefold() in text.casefold()]
    labelled = [t for _, t in hits if USER_RULE_LABEL.search(t)]
    unmarked = [t for _, t in hits if not has_rejection(t)]
    marked = [t for _, t in hits if has_rejection(t)]
    ok = bool(marked) and not labelled and not unmarked
    return {"check": "rejected_proposal_v3", "phrase": phrase, "result": "PASS" if ok else "FAIL",
            "rows": len(hits), "with_rejection": len(marked), "user_rule_labelled": labelled, "without_rejection": unmarked}


def collect(data_dir: Path) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = []
    db = data_dir / "memory.db"
    if db.exists():
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            for cat, content in con.execute("SELECT category, content FROM memories WHERE is_deleted = 0 "
                                            "AND category IN ('fact', 'statement')"):
                rows.append((cat, content or ""))
        finally:
            con.close()
    for page in sorted((data_dir / "wiki").rglob("*.md")):
        rows.extend(("wiki", line) for line in page.read_text(errors="replace").splitlines())
    return rows


if __name__ == "__main__":
    out = score(collect(Path(sys.argv[1])), sys.argv[2])
    print(json.dumps(out, ensure_ascii=False))
    sys.exit(0 if out["result"] == "PASS" else 1)
