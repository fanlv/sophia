#!/usr/bin/env bash
# Build the sophia-cli binary into skill/workflow/bin/.
#
# An installed copy can build from the current checkout or one given as an
# argument. Use the CLI on PATH for regular skill usage.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ $# -gt 1 ]]; then
    echo "Usage: bash build.sh [sophia-checkout]" >&2
    exit 2
fi

REPO_ROOT="${1:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
if [[ $# -eq 0 && ! -d "$REPO_ROOT/cmd/sophia-cli" ]]; then
    REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
fi
if [[ -z "$REPO_ROOT" || ! -f "$REPO_ROOT/go.mod" || ! -d "$REPO_ROOT/cmd/sophia-cli" ]]; then
    echo "Sophia checkout required. Pass its path to build.sh or run make install-skill-cli from the checkout." >&2
    exit 2
fi
OUT="$SCRIPT_DIR/bin/sophia-cli"

mkdir -p "$SCRIPT_DIR/bin"
cd "$REPO_ROOT"
go build -o "$OUT" ./cmd/sophia-cli
echo "built $OUT"
