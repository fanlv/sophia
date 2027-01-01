#!/usr/bin/env bash
# Check Graph workflow validation and CRUD against a disposable Sophia backend.
# Set SOPHIA_BASE_URL and log in to that test instance before running this script.
set -euo pipefail

: "${SOPHIA_BASE_URL:?Set SOPHIA_BASE_URL to an isolated test backend}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI="$SCRIPT_DIR/bin/sophia-cli"
if [[ ! -x "$CLI" ]]; then
    CLI=sophia-cli
fi
workflow() { "$CLI" workflow "$@"; }

workflow_id=""
cleanup() {
    if [[ -n "$workflow_id" ]]; then
        workflow delete "$workflow_id" || true
    fi
}
trap cleanup EXIT

minimal='{"nodes":[{"id":"start","type":"start"},{"id":"shell","type":"shell","config":{"script":"echo hi"}},{"id":"end","type":"end"}],"edges":[{"id":"e1","sourceNodeId":"start","targetNodeId":"shell"},{"id":"e2","sourceNodeId":"shell","targetNodeId":"end"}]}'
invalid='{"nodes":[{"id":"start","type":"start"},{"id":"end","type":"end"}],"edges":[{"id":"e1","sourceNodeId":"start","targetNodeId":"end"}]}'

printf '%s\n' "$minimal" | workflow validate
if validation_error="$(printf '%s\n' "$invalid" | workflow validate 2>&1)"; then
    echo "Expected the graph with no business nodes to fail validation" >&2
    exit 1
fi
printf '%s\n' "$validation_error" >&2
[[ "$validation_error" == 'error: invalid config:'* ]] || exit 1

created="$(printf '%s\n' "$minimal" | workflow create --name "Workflow CLI smoke test $$")"
workflow_id="$(python3 -c 'import json, sys; print(json.load(sys.stdin)["id"])' <<< "$created")"
python3 -c 'import json, sys; assert json.load(sys.stdin)["type"] == "cli"' <<< "$created"

check_library() {
    workflow list --type "$1" --json | python3 -c '
import json, sys
found = any(workflow["id"] == sys.argv[1] for workflow in json.load(sys.stdin))
if found != (sys.argv[2] == "present"):
    sys.exit(f"Workflow {sys.argv[1]} was expected to be {sys.argv[2]} in the {sys.argv[3]} library")
' "$workflow_id" "$2" "$1"
}
check_library cli present
check_library user absent

renamed="Workflow CLI smoke test $$ renamed"
workflow update "$workflow_id" --name "$renamed" | python3 -c '
import json, sys
assert json.load(sys.stdin)["name"] == sys.argv[1]
' "$renamed"

workflow delete "$workflow_id"
check_library all absent
workflow_id=""
echo "Workflow CLI validation and CRUD passed."
