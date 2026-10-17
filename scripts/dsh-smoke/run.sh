#!/usr/bin/env bash
# Boot a real DeepSeek Harness with dsh-forget and a verification plugin,
# in a throwaway DSH_HOME, without calling any model.
#
#   scripts/dsh-smoke/run.sh [dsh-version]     default: 0.2.0-rc.2
#
# Needs node >= 22 and pnpm (dsh plugin uses it). Touches nothing outside a temp dir.
set -euo pipefail

VERSION="${1:-0.2.0-rc.2}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/dsh-forget-smoke.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

cd "$WORK"
npm init -y >/dev/null
npm install "@deepseek-ai/dsh@$VERSION" --no-audit --no-fund --silent

export DSH_HOME="$WORK/home"
./node_modules/.bin/dsh plugin --profile forget-smoke add "$PLUGIN" >/dev/null

cat > "$WORK/smoke.yml" <<EOF
- insert:
    - id: dsh-forget-smoke
      name: '$HERE/verify-plugin.mjs'
EOF

set +e
./node_modules/.bin/dsh --profile forget-smoke --patch "$WORK/smoke.yml" > "$WORK/boot.log" 2>&1
status=$?
set -e
grep '^DSH_FORGET_SMOKE ' "$WORK/boot.log" || { echo "no report; boot log:"; tail -40 "$WORK/boot.log"; }
exit $status
