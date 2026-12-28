#!/bin/bash
# Runs the whole Playwright suite on a fresh e2e stack, then removes the stack.
# Same as the steps of "E2E tests" in CONTRIBUTING.md, in one command.
# E2E_PORT: port of the app on 127.0.0.1 (default 3000)

set -euo pipefail
cd "$(dirname "$0")/.."

trap './scripts/e2e-stack.sh down' EXIT

./scripts/e2e-stack.sh up

if ! npx playwright test "$@"; then
  echo "E2E tests failed. Report: npx playwright show-report. Last server logs:" >&2
  ./scripts/e2e-stack.sh logs --tail 100 ics-web >&2
  exit 1
fi
