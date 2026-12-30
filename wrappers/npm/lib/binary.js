/**
 * Locate the prebuilt `provenate` binary.
 *
 * The binary ships inside one small per-platform package, listed in
 * optionalDependencies. npm installs only the package whose `os` and `cpu`
 * match, so no install script, no download, and no network access is needed
 * at install time. npm 12 blocks install scripts by default, which is why the
 * earlier postinstall-download approach was replaced.
 */
const { join, dirname } = require("node:path");
const { existsSync } = require("node:fs");

// Node reports Windows as "win32", but npm's registry refuses the package name
// "provenate-win32-x64" with a 400 ("Version uniqueness check failed
// unexpectedly") while accepting "provenate-windows-x64". So the package name
// is looked up in a table rather than interpolated from process.platform.
const PACKAGES = {
  "darwin-arm64": "provenate-darwin-arm64",
  "darwin-x64": "provenate-darwin-x64",
  "linux-arm64": "provenate-linux-arm64",
  "linux-x64": "provenate-linux-x64",
  "win32-x64": "provenate-windows-x64",
};

const HOST = `${process.platform}-${process.arch}`;
const PLATFORM_PACKAGE = PACKAGES[HOST];
const EXE = process.platform === "win32" ? "provenate.exe" : "provenate";

const SUPPORTED = Object.keys(PACKAGES);

/**
 * @returns {string} absolute path to the binary
 * @throws {Error} with an actionable message if it cannot be found
 */
function binaryPath() {
  // Resolve the package.json rather than the binary itself: a package's
  // "exports" field can refuse a direct path to a non-JS file, and every
  // package.json is always resolvable.
  if (!PLATFORM_PACKAGE) throw new Error(unsupportedMessage());

  let manifest;
  try {
    manifest = require.resolve(`${PLATFORM_PACKAGE}/package.json`);
  } catch {
    throw new Error(unsupportedMessage());
  }

  const file = join(dirname(manifest), "bin", EXE);
  if (!existsSync(file)) {
    throw new Error(
      `provenate: the binary is missing from ${PLATFORM_PACKAGE}.\n` +
        `Expected it at: ${file}\n\n` +
        `Reinstalling usually fixes this:\n` +
        `  npm install provenate --force\n\n` +
        `If it persists, please report it with your platform and npm version:\n` +
        `  https://github.com/mucyo-coder/provenate/issues`
    );
  }
  return file;
}

function unsupportedMessage() {
  const here = HOST;
  if (!SUPPORTED.includes(here)) {
    return (
      `provenate: no prebuilt binary for ${here}.\n\n` +
      `Supported: ${SUPPORTED.join(", ")}\n\n` +
      `Build it from source instead:\n` +
      `  cargo install --git https://github.com/mucyo-coder/provenate provenate-cli\n\n` +
      `Or ask for this platform:\n` +
      `  https://github.com/mucyo-coder/provenate/issues`
    );
  }
  // The platform IS supported, so the optional dependency was skipped.
  return (
    `provenate: the binary package for ${here} is not installed.\n\n` +
    `It ships as the optional dependency "${PLATFORM_PACKAGE}".\n` +
    `Installs that skip optional dependencies will not have it.\n\n` +
    `Fixes, in order of likelihood:\n` +
    `  1. Reinstall without the flag:   npm install provenate\n` +
    `     (not --no-optional / --omit=optional)\n` +
    `  2. Install it directly:          npm install ${PLATFORM_PACKAGE}\n\n` +
    `If neither works, please report it with your platform and npm version:\n` +
    `  https://github.com/mucyo-coder/provenate/issues`
  );
}

module.exports = { binaryPath, PLATFORM_PACKAGE, SUPPORTED };
