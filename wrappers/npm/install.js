#!/usr/bin/env node
/**
 * Fetch the prebuilt `provenate` binary for this platform.
 *
 * The package is a thin shell around a Rust binary (the esbuild pattern). The
 * registry is the discovery channel; the binary is the product.
 */
const { createWriteStream, mkdirSync, chmodSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { version } = require("./package.json");

const TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};

async function main() {
  const key = `${process.platform}-${process.arch}`;
  const target = TARGETS[key];
  if (!target) {
    console.error(
      `provenate: no prebuilt binary for ${key}.\n` +
        `Build from source:  cargo install provenate-cli\n` +
        `Or open an issue:   https://github.com/mucyo-coder/provenate/issues`
    );
    process.exit(1);
  }

  const exe = process.platform === "win32" ? "provenate.exe" : "provenate";
  const binDir = join(__dirname, "bin");
  const dest = join(binDir, exe);
  if (existsSync(dest)) return;

  mkdirSync(binDir, { recursive: true });
  const url =
    `https://github.com/mucyo-coder/provenate/releases/download/v${version}/provenate-${target}${
      process.platform === "win32" ? ".exe" : ""
    }`;

  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    console.error(`provenate: download failed (${res.status}) from ${url}`);
    process.exit(1);
  }
  await pipeline(res.body, createWriteStream(dest));
  if (process.platform !== "win32") chmodSync(dest, 0o755);
}

main().catch((e) => {
  console.error(`provenate: install failed: ${e.message}`);
  process.exit(1);
});
