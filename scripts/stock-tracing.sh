#!/usr/bin/env bash
# Run stock opencode, without the plugin, with its built-in OpenTelemetry
# export pointed at Sentry, to compare its traces with the plugin's.
#
#   scripts/stock-tracing.sh
#
# --standalone gives opencode a private server that inherits these env vars,
# so a background opencode service and its config are left untouched.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
_MODEL_FROM_ENV="${OPENCODE_MODEL:-}"; set -a; source "$ROOT/.env"; set +a; OPENCODE_MODEL="${_MODEL_FROM_ENV:-${OPENCODE_MODEL:-}}"

: "${SENTRY_DSN:?Set SENTRY_DSN in .env}"
re='^(https?)://([^@]+)@([^/]+)/([0-9]+)$'
[[ "$SENTRY_DSN" =~ $re ]] || { echo "SENTRY_DSN doesn't look like http(s)://key@host/project" >&2; exit 1; }
SCHEME="${BASH_REMATCH[1]}"; KEY="${BASH_REMATCH[2]}"; HOST="${BASH_REMATCH[3]}"; PROJECT="${BASH_REMATCH[4]}"

# opencode appends /v1/traces and /v1/logs to this base URL itself.
export OTEL_EXPORTER_OTLP_ENDPOINT="${SCHEME}://${HOST}/api/${PROJECT}/integration/otlp"
export OTEL_EXPORTER_OTLP_HEADERS="x-sentry-auth=sentry sentry_key=${KEY}"
export OTEL_RESOURCE_ATTRIBUTES="experiment=stock-tracing"

MODEL_ARGS=(); [[ -n "${OPENCODE_MODEL:-}" ]] && MODEL_ARGS=(--model "$OPENCODE_MODEL")
WORK="$ROOT/runs/stock-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$ROOT/runs"; cp -R "$ROOT/sandbox/calc" "$WORK"
cd "$WORK" && git init -q && git add -A && git commit -qm init

echo "OTLP endpoint: $OTEL_EXPORTER_OTLP_ENDPOINT"
echo "Working copy:  $WORK"
opencode run --standalone --archived --auto --title "stock-tracing" ${MODEL_ARGS[@]+"${MODEL_ARGS[@]}"} \
  "Read calc.py and README.md. Then fix the crash when dividing by zero (raise a ValueError with a clear message) and update the __main__ block so it doesn't crash. Keep the change minimal."
echo "Done. Spans may take ~1 minute to appear in Sentry (Explore → Traces, then Insights/Dashboards → AI Agents)."
