# Sourced by both release paths. The backend binds before initializing storage
# and handlers. A listening socket alone is insufficient to promote a release.
sophia_web_ready() {
    local proto="$1" port="$2" pid="$3"
    case "$pid" in ''|*[!0-9]*) return 1 ;; esac
    # No credentials, redirects or proxies. A local certificate may be issued
    # for an external hostname. The backend pins its leaf in its own self-check.
    curl -q --noproxy '*' --silent --fail --insecure --max-time 1 \
        "$proto://127.0.0.1:$port/api/v1/health" |
        grep -Eq '"instanceId"[[:space:]]*:[[:space:]]*"'"$pid"'-[0-9]+"'
}

sophia_web_from_checkout() {
    local repo="$1" pid="$2" prefix="$3" cwd
    case "$pid" in ''|*[!0-9]*) return 1 ;; esac
    cwd=$($prefix lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
    [ -n "$cwd" ] && [ "$cwd" = "$repo" ]
}

# Only consider processes belonging to this checkout. Skip live custom-port
# servers and children of other tools, even if their executable name matches.
sophia_other_web_pids() {
    local repo="$1" current="$2" prefix="$3" pid
    for pid in $(pgrep -x '(sophia|quartet)-web' 2>/dev/null); do
        [ "$pid" != "$current" ] || continue
        sophia_web_from_checkout "$repo" "$pid" "$prefix" || continue
        # Previous HTTP/HTTPS installations may still use the other default port.
        if $prefix lsof -a -p "$pid" -iTCP -sTCP:LISTEN -t >/dev/null 2>&1; then
            $prefix lsof -a -p "$pid" -iTCP:443,8090 -sTCP:LISTEN -t >/dev/null 2>&1 || continue
        else
            [ "$(ps -p "$pid" -o ppid= | tr -d ' ')" = 1 ] || continue
        fi
        printf '%s\n' "$pid"
    done
}
