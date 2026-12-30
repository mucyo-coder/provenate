#!/usr/bin/env bash
# Assert the npm packages are publishable before publishing them.
#
# This exists because provenate@0.1.2 shipped with an empty bin/ directory. A
# .gitignore rule excluded wrappers/npm/bin wholesale, so bin/provenate.js was
# never in git. It was present on one machine, every local test passed, and the
# package built from a clean CI checkout had no CLI in it at all.
#
# Run from wrappers/npm. Exits non-zero on the first problem.
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "  FAIL  $*" >&2; FAILED=1; }
FAILED=0

MAIN_VER="$(node -p "require('./package.json').version")"
echo "Checking npm packages at version ${MAIN_VER}"

# --- main package -----------------------------------------------------------
BIN_TARGET="$(node -p "require('./package.json').bin.provenate")"
MAIN_ENTRY="$(node -p "require('./package.json').main")"

[ -f "$BIN_TARGET" ]  || fail "main package: bin target '$BIN_TARGET' is missing"
[ -f "$MAIN_ENTRY" ]  || fail "main package: main entry '$MAIN_ENTRY' is missing"

# The bin target must also survive packing, which the "files" field decides.
PACKED="$(npm pack --dry-run 2>&1 | sed 's/^npm notice *//')"
echo "$PACKED" | grep -q "$BIN_TARGET" || fail "main package: '$BIN_TARGET' is not in the packed tarball (check the files field)"
echo "$PACKED" | grep -q "$MAIN_ENTRY" || fail "main package: '$MAIN_ENTRY' is not in the packed tarball"

# Anything require()d at startup must be packed too, or the CLI dies on install.
# Skipped when the entry points are already missing: they were reported above
# and reading them here would only add a stack trace to a known failure.
if [ -f "$BIN_TARGET" ] && [ -f "$MAIN_ENTRY" ]; then
for f in $(node -p "
const fs=require('fs');
const src=fs.readFileSync('$BIN_TARGET','utf8')+fs.readFileSync('$MAIN_ENTRY','utf8');
[...src.matchAll(/require\(\"(\.[^\"]+)\"\)/g)].map(m=>m[1]).join(' ')
"); do
  resolved="$(node -p "require('path').normalize(require('path').join(require('path').dirname('$BIN_TARGET'), '$f'))" 2>/dev/null || echo "$f")"
  base="$(basename "$resolved")"
  echo "$PACKED" | grep -q "$base" || fail "main package: requires '$f' but '$base' is not packed"
done
fi

# --- platform packages ------------------------------------------------------
for dir in platforms/provenate-*/; do
  name="$(node -p "require('./${dir}package.json').name")"
  ver="$(node -p "require('./${dir}package.json').version")"
  osname="$(node -p "require('./${dir}package.json').os[0]")"

  [ "$ver" = "$MAIN_VER" ] || fail "$name: version $ver does not match the main package's $MAIN_VER"

  exe="provenate"; [ "$osname" = "win32" ] && exe="provenate.exe"
  if [ ! -f "${dir}bin/${exe}" ]; then
    fail "$name: binary ${dir}bin/${exe} is missing (run ./stage-platforms.sh <tag>)"
    continue
  fi
  [ -s "${dir}bin/${exe}" ] || fail "$name: binary is empty"
done

# --- the main package must pin exactly the platform packages that exist ------
node -e '
const fs = require("fs");
const main = require("./package.json");
const pinned = Object.keys(main.optionalDependencies || {}).sort();
const onDisk = fs.readdirSync("platforms").filter(d => d.startsWith("provenate-")).sort();
const missing = pinned.filter(p => !onDisk.includes(p));
const extra   = onDisk.filter(p => !pinned.includes(p));
if (missing.length) { console.error("  FAIL  pinned but no package directory: " + missing.join(", ")); process.exit(1); }
if (extra.length)   { console.error("  FAIL  package directory but not pinned: " + extra.join(", ")); process.exit(1); }
for (const [dep, want] of Object.entries(main.optionalDependencies || {})) {
  const v = JSON.parse(fs.readFileSync("platforms/" + dep + "/package.json")).version;
  if (v !== want) { console.error(`  FAIL  ${dep}: pinned at ${want} but package is ${v}`); process.exit(1); }
}
' || FAILED=1

if [ "$FAILED" != "0" ]; then
  echo "Package checks FAILED." >&2
  exit 1
fi
echo "All package checks passed."
