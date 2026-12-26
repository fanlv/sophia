#!/bin/sh
set -eu

case "$(uname -s)" in
    Darwin) platform=darwin ;;
    Linux) platform=linux ;;
    *) echo "Unsupported operating system" >&2; exit 1 ;;
esac
case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=amd64 ;;
    *) echo "Unsupported CPU architecture" >&2; exit 1 ;;
esac

release=https://github.com/fanlv/sophia/releases
version=${1:-latest}
pairing=
case "$version" in
    "$release"/download/sophia-daemon-v*/install-daemon.sh\#*)
        pairing=${version#*#}
        version=${version%%#*}
        version=${version#"$release/download/"}
        version=${version%/install-daemon.sh}
        # The fragment contains the pairing code, redirect host, and HTTPS entry address.
        code=${pairing%%/*}
        target=${pairing#*/}
        trust_host=${target%%/*}
        server=${target#*/}
        case "$code" in
            ''|*[!A-Za-z0-9_-]*) echo "Invalid pairing code in the installation URL" >&2; exit 1 ;;
        esac
        case "$server" in
            https://*) ;;
            *) echo "Missing Sophia HTTPS address in the installation URL" >&2; exit 1 ;;
        esac
        if [ "$(id -u)" -eq 0 ]; then
            echo "Run the Sophia installer as the user that will execute tasks" >&2
            exit 1
        fi
        ;;
esac
case "$version" in
    latest) base="$release/latest/download" ;;
    *[!A-Za-z0-9._-]*) echo "Invalid daemon release tag" >&2; exit 1 ;;
    sophia-daemon-v*) base="$release/download/$version" ;;
    *) echo "Use latest or a sophia-daemon-v release tag" >&2; exit 1 ;;
esac

asset="sophia-daemon-cli-$platform-$arch"
destination=${SOPHIA_DAEMON_BIN_DIR:-"$HOME/.local/bin"}
mkdir -p "$destination"
stage=$(mktemp -d "$destination/.sophia-daemon-install.XXXXXX")
trap 'rm -rf "$stage"' EXIT HUP INT TERM
curl -fsSL "$base/$asset" -o "$stage/$asset"
curl -fsSL "$base/sha256sums.txt" -o "$stage/sha256sums.txt"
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
if [ -n "$pairing" ]; then
    set -- pair --server "$server" --code-stdin
    if [ -n "$trust_host" ]; then
        set -- "$@" --trust-host "$trust_host"
    fi
    printf '%s\n' "$code" | "$stage/$asset" "$@"
fi
binary="$destination/sophia-daemon-cli"
mv -f "$stage/$asset" "$binary"
printf '%s\n' "Installed $binary"
if [ -n "$pairing" ]; then
    if ! "$binary" service install; then
        printf 'Pairing saved. Retry service setup by running %s with service install.\n' "$binary" >&2
        exit 1
    fi
    printf '%s\n' 'Sophia daemon service started.'
fi
