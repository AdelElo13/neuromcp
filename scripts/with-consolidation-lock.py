#!/usr/bin/env python3
"""Run a command while holding the shared consolidation lock (plan v4.1, 0.1a).

Consolidation, reprocess, migration and backfill all serialize on one kernel flock (consolidation.flock).
Non-Python tools (the Node backfill and migration scripts) cannot flock themselves, so they re-run through
this wrapper: it takes the lock non-blocking, passes the open descriptor to the child as NEUROMCP_LOCK_FD
(the child's own consolidation_lock() then succeeds on that same open file description) and exits with the
child's status. A held lock exits 3 without running anything.

Usage: with-consolidation-lock.py <command> [args...]
       with-consolidation-lock.py --check-fd N   (exit 0 only if fd N holds this lock; used by Node tools)
"""
from __future__ import annotations

import fcntl
import os
import subprocess
import sys
from pathlib import Path

LOCK_BUSY_EXIT = 3


def check_fd(raw: str, lock_file: Path) -> int:
    """--check-fd N: exit 0 only if N is an open descriptor of this lock file and flock() on it succeeds."""
    try:
        fd = int(raw)
        held, lock = os.fstat(fd), os.stat(lock_file)
        if (held.st_dev, held.st_ino) != (lock.st_dev, lock.st_ino):
            return 1
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return 0
    except (ValueError, OSError):
        return 1


def main(argv: list[str]) -> int:
    if argv[:1] == ["--check-fd"] and len(argv) == 2:
        return check_fd(argv[1], Path(os.environ.get("NEUROMCP_LOCK_FILE") or Path.home() / ".neuromcp" / "consolidation.flock"))
    if not argv:
        print("usage: with-consolidation-lock.py <command> [args...]", file=sys.stderr)
        return 2
    lock_file = Path(os.environ.get("NEUROMCP_LOCK_FILE") or Path.home() / ".neuromcp" / "consolidation.flock")
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_file, "a") as handle:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print("consolidation.flock is held by another consolidation-family process; nothing run", file=sys.stderr)
            return LOCK_BUSY_EXIT
        env = {**os.environ, "NEUROMCP_LOCK_FD": str(handle.fileno())}
        return subprocess.run(argv, env=env, pass_fds=(handle.fileno(),)).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
