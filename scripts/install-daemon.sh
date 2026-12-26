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

version=${1:-latest}
release=https://github.com/fanlv/sophia/releases
case "$version" in
    latest) base="$release/latest/download" ;;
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
mv -f "$stage/$asset" "$destination/sophia-daemon-cli"
printf '%s\n' "Installed $destination/sophia-daemon-cli"
