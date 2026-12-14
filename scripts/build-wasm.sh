#!/usr/bin/env bash
# Builds the browser verifier and drops it into site/check/.
#
# The output is committed so the site stays a static deploy with no build step
# on Vercel's side. Rebuild and commit whenever provenate-core or
# provenate-verify changes, or the page will verify with stale logic while the
# CLI has moved on. scripts/check-site.sh fails the build if they diverge.
#
# Needs the wasm32 target:
#   rustup target add wasm32-unknown-unknown
set -euo pipefail
cd "$(dirname "$0")/.."

CARGO="${CARGO:-$HOME/.cargo/bin/cargo}"
if [ ! -x "$CARGO" ]; then CARGO=cargo; fi

TARGET=wasm32-unknown-unknown
OUT=site/check/provenate.wasm
BUILT="target/$TARGET/wasm-release/provenate_wasm.wasm"

"$CARGO" build -p provenate-wasm --target "$TARGET" --profile wasm-release

mkdir -p "$(dirname "$OUT")"
cp "$BUILT" "$OUT"

# Rust builds are not reliably byte-identical across machines, so a committed
# binary cannot be checked by rebuilding and diffing. Record a hash of the
# sources it was built from instead: that catches the failure that matters,
# which is the verifier changing while the browser keeps the old logic.
# Hash the sources a committed .wasm was built from.
#
# Content only: shasum prints the filename alongside each digest, so hashing
# its raw output would make the result depend on the path the caller used. The
# Studio build runs from the engine repository and this check runs from here,
# which would never agree. Sorting the bare digests makes it independent of
# both path and traversal order. A rename with no content change does not move
# the hash, which is correct -- it cannot change behaviour either.
hash_sources() {
  find "$@" -type f -name '*.rs' -print0 \
    | xargs -0 shasum -a 256 \
    | awk '{print $1}' \
    | sort \
    | shasum -a 256 \
    | awk '{print $1}'
}

hash_sources crates/provenate-core/src \
             crates/provenate-verify/src \
             crates/provenate-wasm/src > "$OUT.sources.sha256"

raw=$(wc -c < "$OUT" | tr -d ' ')
gz=$(gzip -9 -c "$OUT" | wc -c | tr -d ' ')
printf 'wrote %s  (%s KB raw, %s KB gzipped)\n' \
  "$OUT" "$((raw / 1024))" "$((gz / 1024))"
printf 'sources %s\n' "$(cat "$OUT.sources.sha256")"
