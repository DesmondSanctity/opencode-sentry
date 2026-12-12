#!/usr/bin/env bash
# Create a fresh working copy of the sample repo for one task.
#
#   bench/prepare.sh <task> <dir>
set -euo pipefail
BENCH="$(cd "$(dirname "$0")" && pwd)"
TASK="$1" DIR="$2"
[[ -f "$BENCH/tasks/$TASK/prompt.md" ]] || { echo "unknown task: $TASK" >&2; exit 2; }
source "$BENCH/repo.env"
TIDY=true
[[ -f "$BENCH/tasks/$TASK/task.env" ]] && source "$BENCH/tasks/$TASK/task.env"

git clone -q "$BENCH_REPO" "$DIR"
git -C "$DIR" checkout -q --detach "$BENCH_COMMIT"
# go.sum is git-ignored upstream, so a clone can't build until it is regenerated.
# The fresh-clone-build task is about exactly that, so it starts without one.
if [[ "$TIDY" == true ]]; then (cd "$DIR" && go mod tidy); fi
