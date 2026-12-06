# Release checklist

Ordered so that the irreversible steps come last.

## Once, before the first release

- [ ] Generate the production signing key — `worker/README.md`
- [ ] Paste the public key into `VENDOR_PUBKEY_B64`
- [ ] Set `VENDOR_PUBKEY_IS_PLACEHOLDER = false`
      *(CI refuses to release while this is `true`)*
- [ ] `wrangler secret put SIGNING_KEY_PKCS8` and delete the local copy
- [ ] Delete `.dev-keys/`
- [ ] Register `provenate` on npm, PyPI and crates.io
- [ ] Buy the domain, point `provenate.dev` at GitHub Pages
- [ ] Create the Creem products and map their ids in `worker/src/index.js`
- [ ] Push $5 through Creem end to end, **to withdrawal**, before launch

## Every release

- [ ] `cargo fmt --all && cargo clippy --all-targets -- -D warnings && cargo test --all`
- [ ] Bump `version` in the workspace, `wrappers/npm/package.json`,
      `wrappers/pypi/pyproject.toml` and `wrappers/pypi/provenate/_binary.py`
- [ ] `git tag vX.Y.Z && git push --tags` — builds and publishes binaries
- [ ] `npm publish` from `wrappers/npm`
- [ ] `python -m build && twine upload dist/*` from `wrappers/pypi`
- [ ] Verify a fresh install: `npx provenate@latest verify sample.png`

## Launch, once

- [ ] Hacker News, as "an open-source tool I built", not a product pitch
- [ ] The relevant subreddits, dev.to, Lobsters
- [ ] Confirm `llms.txt` is served and the MCP server is named in the docs
- [ ] No ads, no SEO content, no cold email
