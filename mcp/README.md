# @provenate/mcp

MCP server exposing the free Provenate verifier, so a coding agent can check
Article 50 marking without a human in the loop.

```json
{
  "mcpServers": {
    "provenate": { "command": "npx", "args": ["-y", "@provenate/mcp"] }
  }
}
```

Tools: `verify_marking`, `fingerprint_image`.

Requires the `provenate` binary on `PATH` (`npm i -g provenate`), or set
`PROVENATE_BINARY` to its location.
