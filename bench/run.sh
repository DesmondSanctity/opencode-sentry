#!/usr/bin/env bash
# Run bench tasks with stock opencode and the opencode-sentry plugin, then grade each run.
#
#   bench/run.sh <label> [task...]        e.g. bench/run.sh baseline
#
# Env: BENCH_RUNS (default 3), BENCH_MODEL (default opencode-go/glm-5.3-flash),
#      BENCH_TIMEOUT seconds per run (default 900), BENCH_FIX a directory under bench/fixes whose
#      files are committed into each working copy before the run. SENTRY_DSN comes from .env.
# Results: runs/bench/<label>/results.jsonl, one line per run.
set -euo pipefail
BENCH="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$BENCH")"
[[ -f "$ROOT/.env" ]] && { set -a; source "$ROOT/.env"; set +a; }
: "${SENTRY_DSN:?Set SENTRY_DSN in .env}"

LABEL="${1:?usage: bench/run.sh <label> [task...]}"
shift
TASKS=("$@")
if ((${#TASKS[@]} == 0)); then
  for dir in "$BENCH"/tasks/*/; do TASKS+=("$(basename "$dir")"); done
fi
RUNS="${BENCH_RUNS:-3}"
MODEL="${BENCH_MODEL:-opencode-go/glm-5.3-flash}"
TIMEOUT="${BENCH_TIMEOUT:-900}"
FIX="${BENCH_FIX:-}"
[[ -z "$FIX" || -d "$BENCH/fixes/$FIX" ]] || { echo "unknown fix: $FIX" >&2; exit 2; }
OUT="$ROOT/runs/bench/$LABEL"
mkdir -p "$OUT"

for task in "${TASKS[@]}"; do
  for run in $(seq 1 "$RUNS"); do
    name="$task-$run"
    work="$OUT/$name"
    rm -rf "$work"
    "$BENCH/prepare.sh" "$task" "$work" >"$OUT/$name.prepare.log" 2>&1
    if [[ -n "$FIX" ]]; then
      cp -R "$BENCH/fixes/$FIX/." "$work/"
      git -C "$work" add -A
      git -C "$work" -c user.name=bench -c user.email=bench@localhost commit -qm "Apply fix $FIX"
    fi

    mkdir -p "$work/.opencode"
    printf '{ "$schema": "https://opencode.ai/config.json", "plugins": ["%s"] }\n' "$ROOT/plugin" \
      >"$work/.opencode/opencode.jsonc"
    # Keep the harness config out of what the agent sees as repo changes.
    echo ".opencode/" >>"$work/.git/info/exclude"

    echo "▶ $LABEL/$name"
    started=$(date +%s)
    set +e
    (
      cd "$work"
      SENTRY_ENVIRONMENT=bench \
        OPENCODE_SENTRY_CAPTURE_CONTENT=true \
        OPENCODE_SENTRY_TAGS="bench.label=$LABEL,bench.task=$task,bench.run=$run,bench.fix=${FIX:-none}" \
        perl -e 'alarm shift; exec @ARGV' "$TIMEOUT" \
        opencode run --standalone --archived --auto --format json \
        --title "bench $LABEL/$name" --model "$MODEL" "$(cat "$BENCH/tasks/$task/prompt.md")"
    ) >"$OUT/$name.opencode.jsonl" 2>"$OUT/$name.opencode.err"
    exit_code=$?
    duration=$(($(date +%s) - started))
    "$BENCH/check.sh" "$task" "$work" >"$OUT/$name.check.log" 2>&1
    check_code=$?
    set -e

    passed=$([[ $check_code == 0 ]] && echo true || echo false)
    # opencode's JSON output covers the top-level session only; Sentry has the full picture incl. subagents.
    jq -cs --arg label "$LABEL" --arg task "$task" --argjson run "$run" --arg model "$MODEL" --arg fix "${FIX:-none}" \
      --argjson exit "$exit_code" --argjson seconds "$duration" --argjson passed "$passed" '
      [.[] | select(.type == "step_finish") | .part.tokens] as $steps
      | [.[] | select(.type == "tool_use") | .part.state.status] as $tools
      | {label: $label, task: $task, run: $run, model: $model, fix: $fix, exit: $exit, seconds: $seconds, passed: $passed,
         session: (first(.[] | .sessionID // empty) // null),
         model_calls: ($steps | length),
         input_tokens: ($steps | map(.input + .cache.read + .cache.write) | add // 0),
         cached_tokens: ($steps | map(.cache.read) | add // 0),
         output_tokens: ($steps | map(.output + .reasoning) | add // 0),
         tool_calls: ($tools | length),
         tool_errors: ($tools | map(select(. == "error")) | length)}' \
      "$OUT/$name.opencode.jsonl" >>"$OUT/results.jsonl"
    echo "  exit $exit_code, ${duration}s, $([[ $passed == true ]] && echo PASS || echo FAIL)"
  done
done
