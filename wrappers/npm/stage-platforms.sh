#!/usr/bin/env bash
# Fetch the release binaries into the per-platform packages, verifying each
# against the SHA-256 published alongside it. Run this before publishing.
#
#   ./stage-platforms.sh [release-tag]        default: v0.1.0
#
# Binaries are never committed; platforms/.gitignore keeps them out of git.
set -euo pipefail

TAG="${1:-v0.1.0}"
REL="https://github.com/mucyo-coder/provenate/releases/download/${TAG}"
HERE="$(cd "$(dirname "$0")" && pwd)"

# node-platform-arch : rust-target
MAP="
darwin-arm64:aarch64-apple-darwin
darwin-x64:x86_64-apple-darwin
linux-arm64:aarch64-unknown-linux-gnu
linux-x64:x86_64-unknown-linux-gnu
windows-x64:x86_64-pc-windows-msvc
"

sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }

echo "Staging binaries from ${TAG}"
for entry in $MAP; do
  key="${entry%%:*}"
  target="${entry##*:}"
  ext=""; exe="provenate"
  case "$key" in windows-*) ext=".exe"; exe="provenate.exe";; esac

  dir="${HERE}/platforms/provenate-${key}/bin"
  mkdir -p "$dir"
  tmp="$(mktemp -d)"

  curl -fsSL -o "${tmp}/bin"  "${REL}/provenate-${target}${ext}"
  curl -fsSL -o "${tmp}/sha"  "${REL}/provenate-${target}${ext}.sha256"

  want="$(awk '{print $1}' "${tmp}/sha")"
  got="$(sum "${tmp}/bin" | awk '{print $1}')"
  if [ "$want" != "$got" ]; then
    echo "  FAIL ${key}: checksum mismatch" >&2
    echo "    published: $want" >&2
    echo "    download : $got"  >&2
    rm -rf "$tmp"
    exit 1
  fi

  mv "${tmp}/bin" "${dir}/${exe}"
  [ "$ext" = ".exe" ] || chmod 755 "${dir}/${exe}"
  rm -rf "$tmp"
  printf '  OK   %-14s %s\n' "$key" "$got"
done
echo "All five staged and verified."
