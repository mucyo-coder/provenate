# provenate

Check whether an image carries **durable, machine-readable AI marking** under
EU AI Act Article 50. Free, MIT, no account.

```bash
npx provenate verify output.png
```

```
FRAGILE — marked only in metadata; a CDN will erase this
  [W001] no invisible watermark found in the pixels
```

Most implementations are in exactly that state: a valid C2PA-style manifest, and
nothing left once a CDN strips the metadata. This tool tells you, for free.

## Use in CI

Exit codes: `0` durable, `1` fragile, `2` unmarked, `3` invalid.

```yaml
- uses: mucyo-coder/provenate/action@v0.1.0
  with:
    files: "dist/**/*.png"
    fail-on: fragile
```

## API

```js
const { verify } = require("provenate");
const report = await verify("output.png", { trust: "trust.json" });
if (report.verdict !== "durable") process.exit(1);
```

## How the binary ships

`provenate` is a Rust binary. It arrives inside one small per-platform package
(`provenate-darwin-arm64`, `provenate-linux-x64`, and so on), listed in
`optionalDependencies`. npm installs only the one matching your platform.

No install script runs, nothing is downloaded at install time, and the binary is
cached like any other package. This matters because npm 12 blocks install
scripts by default, and the earlier postinstall-download approach left the
package installed with no binary at all.

Each binary is byte-identical to the matching asset on the
[GitHub release](https://github.com/mucyo-coder/provenate/releases), which
publishes a SHA-256 for every one.

Applying the marking is the commercial companion, `provenate-mark`:
<https://provenate.dev/pricing>
