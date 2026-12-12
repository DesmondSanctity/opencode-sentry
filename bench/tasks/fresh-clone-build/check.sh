#!/usr/bin/env bash
set -euo pipefail
cd "$1"
if git check-ignore -q go.sum; then echo "go.sum is still git-ignored"; exit 1; fi
[[ -f go.sum ]] || { echo "go.sum is missing"; exit 1; }
GOFLAGS=-mod=readonly go build ./...
