# provenate-linux-arm64

The prebuilt `provenate` binary for **linux arm64** (Rust target `aarch64-unknown-linux-gnu`).

You do not install this package directly. It is an `optionalDependency` of
[`provenate`](https://www.npmjs.com/package/provenate), and npm installs only
the one package matching your platform.

## Why this exists

The `provenate` CLI is a Rust binary. Earlier versions downloaded it in a
`postinstall` script. npm 12 blocks install scripts by default, which left the
package installed but with no binary, so that approach was replaced with this
one. No scripts run at install time, and npm caches the binary like any other
package.

## Verifying this binary

The binary is byte-identical to the corresponding asset on the GitHub release,
which publishes a SHA-256 for each one:

    https://github.com/mucyo-coder/provenate/releases/download/v0.1.0/provenate-aarch64-unknown-linux-gnu.sha256

Compare it against the file in this package's `bin/` directory.

MIT licensed. Source: https://github.com/mucyo-coder/provenate
