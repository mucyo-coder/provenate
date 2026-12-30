#!/usr/bin/env node
const { spawnSync } = require("node:child_process");

let bin;
try {
  bin = require("../lib/binary.js").binaryPath();
} catch (err) {
  // A missing binary used to exit 1 silently, which told the user nothing.
  console.error(err.message);
  process.exit(127);
}

const r = spawnSync(bin, process.argv.slice(2), { stdio: "inherit" });
if (r.error) {
  console.error(`provenate: could not run ${bin}: ${r.error.message}`);
  process.exit(126);
}
process.exit(r.status === null ? 1 : r.status);
