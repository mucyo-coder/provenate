/**
 * Programmatic API. Shells out to the binary and parses its JSON report, so the
 * JS and Rust verdicts can never disagree.
 */
const { execFile } = require("node:child_process");
const { join } = require("node:path");
const { promisify } = require("node:util");

const run = promisify(execFile);
const BIN = join(__dirname, "..", "bin", process.platform === "win32" ? "provenate.exe" : "provenate");

/** Exit codes, mirrored from `Verdict::exit_code` in Rust. */
const VERDICT = { 0: "durable", 1: "fragile", 2: "unmarked", 3: "invalid" };

/**
 * Verify a file's Article 50 marking.
 * @param {string} file
 * @param {{trust?: string}} [opts]
 * @returns {Promise<object>} the report, with a `verdict` of
 *   durable | fragile | unmarked | invalid
 */
async function verify(file, opts = {}) {
  const args = ["verify", file, "--json"];
  if (opts.trust) args.push("--trust", opts.trust);
  try {
    const { stdout } = await run(BIN, args);
    return JSON.parse(stdout);
  } catch (err) {
    // Non-zero exit is a verdict, not a crash; the report is still on stdout.
    if (err.stdout) return JSON.parse(err.stdout);
    throw err;
  }
}

async function fingerprint(file) {
  const { stdout } = await run(BIN, ["fingerprint", file]);
  return stdout.trim();
}

module.exports = { verify, fingerprint, VERDICT };
