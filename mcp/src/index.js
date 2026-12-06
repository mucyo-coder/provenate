#!/usr/bin/env node
/**
 * MCP server exposing the free verifier.
 *
 * Named in the docs on purpose. A coding agent asked "is this image compliant?"
 * can call this directly, which puts the tool in front of developers who never
 * read a landing page. Dependency-free JSON-RPC over stdio, so `npx` is the
 * whole install.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";

const run = promisify(execFile);
const BIN = process.env.PROVENATE_BINARY || "provenate";

const TOOLS = [
  {
    name: "verify_marking",
    description:
      "Check whether an image carries durable, machine-readable AI marking under EU AI Act " +
      "Article 50. Returns a verdict of durable, fragile, unmarked or invalid. 'fragile' means " +
      "the file is marked only in metadata and a CDN will erase the marking in transit.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to a PNG or JPEG file." },
        trust: { type: "string", description: "Optional path to a trust list JSON file." },
      },
      required: ["path"],
    },
  },
  {
    name: "fingerprint_image",
    description:
      "Compute the 64-bit perceptual fingerprint of an image, for recognising the same work " +
      "after re-encoding or metadata loss.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
];

async function callTool(name, args) {
  if (name === "verify_marking") {
    const argv = ["verify", args.path, "--json"];
    if (args.trust) argv.push("--trust", args.trust);
    let stdout;
    try {
      ({ stdout } = await run(BIN, argv));
    } catch (err) {
      if (!err.stdout) throw err; // a real failure, not a verdict
      stdout = err.stdout;
    }
    return stdout;
  }
  if (name === "fingerprint_image") {
    const { stdout } = await run(BIN, ["fingerprint", args.path]);
    return stdout.trim();
  }
  throw new Error(`unknown tool: ${name}`);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

const rl = createInterface({ input: process.stdin });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return; // not addressed to us in any meaningful way
  }
  const { id, method, params } = msg;

  try {
    switch (method) {
      case "initialize":
        return reply(id, {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "provenate", version: "0.1.0" },
        });
      case "tools/list":
        return reply(id, { tools: TOOLS });
      case "tools/call": {
        const text = await callTool(params.name, params.arguments || {});
        return reply(id, { content: [{ type: "text", text }] });
      }
      case "notifications/initialized":
        return; // notification, no response
      default:
        if (id !== undefined) fail(id, -32601, `method not found: ${method}`);
    }
  } catch (err) {
    if (id !== undefined) fail(id, -32603, err.message);
  }
});
