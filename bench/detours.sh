#!/usr/bin/env bash
# Count the detours in each bench run: tool calls that verify a change some other way than the project's tests.
#
#   bench/detours.sh <label> [label...]        e.g. bench/detours.sh baseline after
#
# Columns: fetch = web fetches and curl/wget; scratch = work outside the repo (/tmp and friends);
# modcache = reads of the Go module cache; cli = builds or runs of the real CLI, which call OSV and `go list`.
# Tokens are total input tokens, cached ones included, for the top-level session.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

printf "label\ttask\trun\tcalls\tfetch\tscratch\tmodcache\tcli\ttokens\n"
for label in "$@"; do
  for log in "$ROOT/runs/bench/$label"/*.opencode.jsonl; do
    name="$(basename "$log" .opencode.jsonl)"
    jq -rs --arg label "$label" --arg task "${name%-*}" --arg run "${name##*-}" '
      [.[] | select(.type == "tool_use") | .part
        | {tool, text: ((.state.input.command // .state.input.filePath // .state.input.url // "") | tostring)}] as $tools
      | [.[] | select(.type == "step_finish") | .part.tokens | .input + .cache.read + .cache.write] as $steps
      | def count(f): $tools | map(select(f)) | length;
      [ $label, $task, $run, ($tools | length),
        count(.tool == "webfetch" or (.text | test("\\bcurl |\\bwget "))),
        count(.text | test("/tmp/|/private/tmp|/var/folders|mktemp")),
        count(.text | test("GOMODCACHE|go/pkg/mod")),
        count(.text | test("go run \\.|\\./go-flush|/go-flush-|-o /tmp")),
        ($steps | add // 0) ] | @tsv' "$log"
  done
done
