#!/bin/sh
set -eu

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

progress() {
    printf '==> %s\n' "$1" >&2
}

release=https://github.com/fanlv/sophia/releases
installer=https://github.com/fanlv/sophia/raw/main/scripts/install-daemon.sh
version=latest
server=
code=
case "${1-}" in
    "$installer"\#*|"$release"/download/sophia-daemon-v*/install-daemon.sh\#*)
        # Accept installation links with pairing information in the fragment.
        source=${1%%#*}
        case "$source" in
            "$release"/download/*)
                version=${source#"$release/download/"}
                version=${version%/install-daemon.sh}
                ;;
        esac
        pairing=${1#*#}
        code=${pairing%%/*}
        target=${pairing#*/}
        # Older links include a trusted hostname before the server URL.
        server=${target#*/}
        [ -n "$code" ] && [ -n "$server" ] || fail "Invalid pairing information in the installation URL"
        shift
        ;;
    latest|sophia-daemon-v*)
        version=$1
        shift
        ;;
esac

while [ "$#" -gt 0 ]; do
    case "$1" in
        --addr|-addr|--code|--version)
            [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Missing value for $1"
            case "$1" in
                --addr|-addr) server=$2 ;;
                --code) code=$2 ;;
                --version) version=$2 ;;
            esac
            shift 2
            ;;
        --help|-h)
            printf '%s\n' 'Usage' \
                '  sh install-daemon.sh [--version TAG]' \
                '  sh install-daemon.sh --addr HTTPS_URL [--code CODE] [--version TAG]'
            exit 0
            ;;
        *) fail "Use --help for Sophia daemon installer options" ;;
    esac
done

case "$server" in
    '') [ -z "$code" ] || fail "Pairing options require --addr" ;;
    https://?*)
        [ "$(id -u)" -ne 0 ] || fail "Run the Sophia installer as the user that will execute tasks"
        ;;
    *) fail "Enter a Sophia HTTPS address with --addr" ;;
esac
case "$code" in
    *[!A-Za-z0-9_-]*) fail "Invalid Sophia pairing code" ;;
esac

case "$(uname -s)" in
    Darwin) platform=darwin ;;
    Linux) platform=linux ;;
    *) fail "Unsupported operating system" ;;
esac
case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=amd64 ;;
    *) fail "Unsupported CPU architecture" ;;
esac

if [ "$version" = latest ]; then
    # Use one release for the executable and its checksum even if Latest changes.
    progress "Checking the latest Sophia daemon release..."
    redirect=$(curl -fsS --no-location -o /dev/null -w '%{redirect_url}' "$release/latest")
    case "$redirect" in
        "$release"/tag/sophia-daemon-v*) version=${redirect#"$release/tag/"} ;;
        *) fail "GitHub Latest does not point to a Sophia daemon release" ;;
    esac
fi
case "$version" in
    *[!A-Za-z0-9._-]*) fail "Invalid daemon release tag" ;;
    sophia-daemon-v*) base="$release/download/$version" ;;
    *) fail "Use latest or a sophia-daemon-v release tag" ;;
esac

asset="sophia-daemon-cli-$platform-$arch"

# In a pipeline, sh parses this entire block before making local changes.
{
    destination=${SOPHIA_DAEMON_BIN_DIR:-"$HOME/.local/bin"}
    mkdir -p "$destination"
    stage=$(mktemp -d "$destination/.sophia-daemon-install.XXXXXX")
    trap 'rm -rf "$stage"' EXIT HUP INT TERM
    progress "Downloading $asset ($version)..."
    download_progress=-sS
    if [ -t 2 ]; then
        download_progress=--progress-bar
    fi
    curl -fL "$download_progress" --proto-redir '=https' "$base/$asset" -o "$stage/$asset"
    progress "Verifying the download checksum..."
    curl -fsSL --proto-redir '=https' "$base/sha256sums.txt" -o "$stage/sha256sums.txt"
    (
        cd "$stage"
        awk -v asset="$asset" '$2 == asset { print }' sha256sums.txt > checksum
        test "$(wc -l < checksum)" -eq 1
        if command -v sha256sum >/dev/null 2>&1; then
            sha256sum -c checksum
        else
            shasum -a 256 -c checksum
        fi
    )
    chmod 0755 "$stage/$asset"
    if [ -n "$server" ]; then
        progress "Pairing with Sophia..."
        set -- pair --server "$server"
        if [ -n "$code" ]; then
            printf '%s\n' "$code" | "$stage/$asset" "$@" --code-stdin
        else
            "$stage/$asset" "$@" </dev/tty
        fi
    fi
    binary="$destination/sophia-daemon-cli"
    progress "Installing the Sophia daemon..."
    mv -f "$stage/$asset" "$binary"
    printf '%s\n' "Installed $binary"
    if [ -n "$server" ]; then
        progress "Starting the Sophia daemon service..."
        if ! "$binary" service install; then
            printf 'Pairing saved. Retry service setup by running %s with service install.\n' "$binary" >&2
            exit 1
        fi
        printf '%s\n' 'Sophia daemon service started.'
    fi
}
