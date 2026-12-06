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
- uses: provenate/verify-action@v1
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

Applying the marking is the commercial companion, `provenate-mark`:
<https://provenate.dev/pricing>
