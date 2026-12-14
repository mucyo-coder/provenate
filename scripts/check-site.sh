#!/usr/bin/env bash
# Checks the site against the code, for the two ways they silently drift apart.
#
# 1. Every finding code the verifier can emit must have a docs page, and no docs
#    page may describe a code the verifier never emits. The verifier prints
#    "[M002] ..." and the docs promise a page per code, so a missing page is a
#    404 delivered by our own binary.
# 2. The generated site must match the sources. The docs HTML and sitemap.xml
#    are committed so the deploy stays static, which means a stale commit ships
#    stale pages.
set -euo pipefail
cd "$(dirname "$0")/.."

status=0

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

echo "== finding codes: verifier vs docs =="
emitted=$(grep -ohE '"(M|W)[0-9]{3}"' crates/provenate-verify/src/lib.rs \
          | tr -d '"' | sort -u)
documented=$(find docs/errors -name '[MW][0-9][0-9][0-9].md' -exec basename {} .md \; \
             | sort -u)

if [ "$emitted" != "$documented" ]; then
  echo "MISMATCH between emitted codes and docs/errors/*.md"
  diff <(echo "$documented") <(echo "$emitted") \
    --label "docs/errors" --label "crates/provenate-verify" -u || true
  status=1
else
  echo "ok: $(echo "$emitted" | tr '\n' ' ')"
fi

echo
echo "== generated site is up to date =="
if ! command -v python3 >/dev/null; then
  echo "skipped: no python3"
else
  python3 build-docs.py >/dev/null
  if ! git diff --quiet -- site/docs site/sitemap.xml; then
    echo "site/docs or site/sitemap.xml is stale. Run: python3 build-docs.py"
    git diff --stat -- site/docs site/sitemap.xml
    status=1
  else
    echo "ok: generated output matches the sources"
  fi
fi

echo
echo "== browser verifier is built from the current sources =="
STAMP=site/check/provenate.wasm.sources.sha256
if [ ! -f "$STAMP" ]; then
  echo "missing $STAMP. Run: ./scripts/build-wasm.sh"
  status=1
else
  current=$(hash_sources crates/provenate-core/src \
                         crates/provenate-verify/src \
                         crates/provenate-wasm/src)
  if [ "$current" != "$(cat "$STAMP")" ]; then
    echo "site/check/provenate.wasm was built from older sources."
    echo "The page would verify with stale logic while the CLI has moved on."
    echo "Run: ./scripts/build-wasm.sh"
    status=1
  else
    echo "ok: ${current:0:16}… matches the committed build"
  fi
fi

echo
echo "== Studio engine is built from the current sources =="
# The engine's sources live in the private repository, so this gate can only
# run where that is checked out. In public CI it is absent and the check is
# skipped rather than failed -- a contributor without the commercial repo must
# still be able to run this script.
ENGINE="${PROVENATE_ENGINE:-../provenate-engine}"
STUDIO_STAMP=site/studio/provenate-studio.wasm.sources.sha256
if [ ! -f site/studio/provenate-studio.wasm ]; then
  echo "missing site/studio/provenate-studio.wasm."
  echo "Run: (cd $ENGINE && ./scripts/build-studio-wasm.sh)"
  status=1
elif [ ! -f "$STUDIO_STAMP" ]; then
  echo "missing $STUDIO_STAMP."
  echo "Run: (cd $ENGINE && ./scripts/build-studio-wasm.sh)"
  status=1
elif [ ! -d "$ENGINE/src" ]; then
  echo "skipped: the engine repository is not checked out at $ENGINE"
else
  current=$(hash_sources "$ENGINE/src" "$ENGINE/crates/studio-wasm/src" \
                         crates/provenate-core/src crates/provenate-license/src)
  if [ "$current" != "$(cat "$STUDIO_STAMP")" ]; then
    echo "site/studio/provenate-studio.wasm was built from older sources."
    echo "Studio would mark with stale logic while the CLI has moved on."
    echo "Run: (cd $ENGINE && ./scripts/build-studio-wasm.sh)"
    status=1
  else
    echo "ok: ${current:0:16}… matches the committed build"
  fi
fi

exit $status
