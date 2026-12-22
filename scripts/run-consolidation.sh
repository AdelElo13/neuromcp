#!/usr/bin/env bash
# neuromcp — consolidation runner (portable)
#
# Triggered by launchd/cron or manually. Skips the run when fewer than
# $PENDING_THRESHOLD sessions are unprocessed, to keep cost bounded.
#
# Exit codes:
#   0 = ran (or threshold not met — nothing to do)
#   non-zero = script or Python error bubbling up

set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LOG="${NEUROMCP_LOG:-$HOME/.neuromcp/consolidation.log}"
LEDGER="${NEUROMCP_LEDGER:-$HOME/.neuromcp/consolidation-ledger.json}"
SESSIONS_DIR="${NEUROMCP_SESSIONS_DIR:-$HOME/.neuromcp/raw/sessions}"
PENDING_THRESHOLD="${NEUROMCP_PENDING_THRESHOLD:-1}"
# Wider than the retry budget of a failing batch (42 runs, a week of 4-hourly runs): with 7 days a session that kept
# failing slid out of the window and stayed pending forever, neither retried nor given up.
WINDOW_DAYS="${NEUROMCP_WINDOW_DAYS:-30}"
PYTHON_BIN="${NEUROMCP_PYTHON:-python3}"
LOCK_FILE="${NEUROMCP_LOCK_FILE:-$HOME/.neuromcp/consolidation.flock}"

mkdir -p "$(dirname "$LOG")" "$(dirname "$LOCK_FILE")"
printf '[%s] start\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG"

# One run at a time. Two overlapping runs (e.g. a long manual backlog run and
# the scheduled one) processed the same sessions twice — duplicate wiki
# sections and facts — and raced on the ledger.
#
# Kernel lock: this shell keeps fd 9 open on LOCK_FILE and python takes an
# flock() on that open file description, so the lock is held for the whole
# run and released by the kernel when the shell exits — no pid file, no
# stale lock after a crash or reboot, no recycled-pid false positives.
# Where fcntl is unavailable the run proceeds unlocked (as before 0.30).
exec 9>>"$LOCK_FILE"
LOCK_STATUS=0
"$PYTHON_BIN" -c '
import sys
try:
    import fcntl
except ImportError:
    sys.exit(0)
try:
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    sys.exit(3)
' || LOCK_STATUS=$?
if [ "$LOCK_STATUS" -eq 3 ]; then
    printf '[%s] another consolidation run is active, skip\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG"
    exit 0
fi
# 0.1a: the consolidator takes the same lock itself (consolidation_lock); hand it this held descriptor.
export NEUROMCP_LOCK_FD=9

# Runs started by the 0.30.0 pre-release used a mkdir lock; respect a live one.
LEGACY_LOCK_DIR="$HOME/.neuromcp/consolidation.lock"
if [ -d "$LEGACY_LOCK_DIR" ]; then
    LEGACY_PID=$(cat "$LEGACY_LOCK_DIR/pid" 2>/dev/null || true)
    if [ -n "$LEGACY_PID" ] && kill -0 "$LEGACY_PID" 2>/dev/null; then
        printf '[%s] another consolidation run is active (legacy lock, pid %s), skip\n' \
            "$(date '+%Y-%m-%d %H:%M:%S')" "$LEGACY_PID" >>"$LOG"
        exit 0
    fi
fi

if [ ! -d "$SESSIONS_DIR" ]; then
    printf '[%s] no sessions dir (%s), skip\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$SESSIONS_DIR" >>"$LOG"
    exit 0
fi

# Count sessions (portable: avoid glob failures + excludes checkpoints)
TOTAL=$(find "$SESSIONS_DIR" -maxdepth 1 -type f -name '*.md' ! -name '*checkpoint*' 2>/dev/null | wc -l | tr -d ' ')
# 0.1b: pending comes from the consolidator itself (processed, needs_reprocess, unmapped and retry eligibility).
# Anything but a plain non-negative integer (failure, older script) falls back to the conservative TOTAL.
PENDING=$("$PYTHON_BIN" "$SCRIPT_DIR/consolidate-sessions.py" --count-pending 2>/dev/null) || PENDING=""
case "$PENDING" in ''|*[!0-9]*) PENDING=$TOTAL ;; esac
DONE=$((TOTAL - PENDING))
printf '[%s] pending=%s total=%s done=%s threshold=%s\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "$PENDING" "$TOTAL" "$DONE" "$PENDING_THRESHOLD" >>"$LOG"

if [ "$PENDING" -lt "$PENDING_THRESHOLD" ]; then
    printf '[%s] below threshold, skip\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG"
    exit 0
fi

# Compute <today - WINDOW_DAYS> in a POSIX-portable way (works on macOS + Linux)
SINCE=$("$PYTHON_BIN" -c "from datetime import date, timedelta; print((date.today()-timedelta(days=$WINDOW_DAYS)).isoformat())")

"$PYTHON_BIN" "$SCRIPT_DIR/consolidate-sessions.py" --since "$SINCE" 2>&1 | tee -a "$LOG"

# Stale-file pruner: remove queue files whose sessions were superseded
# by a successful retry in a later run. Defensive: don't fail the
# consolidation run if the pruner script is missing.
if [ -f "$SCRIPT_DIR/reprocess-review-queue.py" ]; then
    "$PYTHON_BIN" "$SCRIPT_DIR/reprocess-review-queue.py" 2>&1 | tee -a "$LOG"
fi

printf '[%s] done\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG"
