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
  current=$(find crates/provenate-core/src crates/provenate-verify/src crates/provenate-wasm/src \
              -type f -name '*.rs' -print0 \
            | sort -z | xargs -0 shasum -a 256 | shasum -a 256 | awk '{print $1}')
  if [ "$current" != "$(cat "$STAMP")" ]; then
    echo "site/check/provenate.wasm was built from older sources."
    echo "The page would verify with stale logic while the CLI has moved on."
    echo "Run: ./scripts/build-wasm.sh"
    status=1
  else
    echo "ok: ${current:0:16}… matches the committed build"
  fi
fi

exit $status
