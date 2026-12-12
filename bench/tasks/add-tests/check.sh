#!/usr/bin/env bash
set -euo pipefail
cd "$1"
MIN_COVERAGE=75
FUNCTIONS=(parseGoMod getUpdateSeverity detectLicenseFromContent calculateHealthScore aggregateResults)

git diff --quiet "$BENCH_COMMIT" -- main.go || { echo "main.go was changed"; exit 1; }
profile="$(mktemp)"
trap 'rm -f "$profile"' EXIT
go test -count=1 -coverprofile="$profile" ./...

failed=0
for function in "${FUNCTIONS[@]}"; do
  coverage="$(go tool cover -func="$profile" | awk -v f="$function" '$2 == f { sub("%", "", $3); print $3 }')"
  if [[ -z "$coverage" ]] || (( ${coverage%.*} < MIN_COVERAGE )); then
    echo "$function: ${coverage:-0}% covered, need $MIN_COVERAGE%"
    failed=1
  fi
done
exit "$failed"
