#!/usr/bin/env bash
# Decide whether a task was solved in a working copy. Exit 0 means pass.
#
#   bench/check.sh <task> <dir>
set -euo pipefail
BENCH="$(cd "$(dirname "$0")" && pwd)"
TASK="$1" DIR="$(cd "$2" && pwd)"
TASK_DIR="$BENCH/tasks/$TASK"
[[ -f "$TASK_DIR/prompt.md" ]] || { echo "unknown task: $TASK" >&2; exit 2; }
source "$BENCH/repo.env"
export BENCH_COMMIT BENCH_TASK_DIR="$TASK_DIR"

if [[ -f "$TASK_DIR/check_test.go" ]]; then
  cp "$TASK_DIR/check_test.go" "$DIR/zz_bench_check_test.go"
  trap 'rm -f "$DIR/zz_bench_check_test.go"' EXIT
  (cd "$DIR" && go test -count=1 -run '^TestBench' .)
else
  "$TASK_DIR/check.sh" "$DIR"
fi
