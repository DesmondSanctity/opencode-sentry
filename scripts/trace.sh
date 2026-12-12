#!/usr/bin/env bash
# Run stock opencode with the opencode-sentry plugin on a copy of the sandbox.
#
#   scripts/trace.sh [model]        e.g. scripts/trace.sh opencode-go/glm-5.3-flash
#
# Set OPENCODE_SENTRY_CAPTURE_CONTENT=true to also send prompts, code and tool I/O.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
_MODEL_FROM_ENV="${OPENCODE_MODEL:-}"
[[ -f "$ROOT/.env" ]] && { set -a; source "$ROOT/.env"; set +a; }
MODEL="${1:-${_MODEL_FROM_ENV:-${OPENCODE_MODEL:-}}}"
: "${SENTRY_DSN:?Set SENTRY_DSN in .env}"

NAME="trace-$(date +%Y%m%d-%H%M%S)${MODEL:+-${MODEL//\//_}}"
WORK="$ROOT/runs/$NAME"
mkdir -p "$ROOT/runs"; cp -R "$ROOT/sandbox/spike" "$WORK"
mkdir -p "$WORK/.opencode"
cat > "$WORK/.opencode/opencode.jsonc" <<JSON
{ "\$schema": "https://opencode.ai/config.json", "plugins": ["$ROOT/plugin"] }
JSON
(cd "$WORK" && git init -q && git add -A && git commit -qm init)

export SENTRY_ENVIRONMENT="${SENTRY_ENVIRONMENT:-dev}"
export OPENCODE_SENTRY_TAGS="run=$NAME${OPENCODE_SENTRY_TAGS:+,$OPENCODE_SENTRY_TAGS}"
MODEL_ARGS=(); [[ -n "$MODEL" ]] && MODEL_ARGS=(--model "$MODEL")

PROMPT='First, use a subagent to review calc.py and report any bugs. Then fix the crash when dividing by zero: raise a ValueError with a clear message, and update the __main__ block so it does not crash. Finally run `python3 calc.py` to confirm it works.'

echo "Run: $NAME"
cd "$WORK"
set +e
opencode run --standalone --archived --auto --title "$NAME" ${MODEL_ARGS[@]+"${MODEL_ARGS[@]}"} "$PROMPT" 2>&1 | tee "$WORK/opencode-output.txt"
status=${PIPESTATUS[0]}
set -e
echo
echo "opencode exit: $status"
