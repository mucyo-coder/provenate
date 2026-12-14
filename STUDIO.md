# Marking without a terminal

`/check` solved half the problem for people who do not use a command line: they
can now find out whether a file is compliant. They still cannot *make* one.
Checking is the diagnosis; marking is the cure, and marking is the paid product.

This is the decision that has to be made before building it, written down
because it is a business decision wearing an engineering costume.

## The constraint that makes it hard

Three things are each individually desirable and cannot all be true at once:

1. **Images never leave the user's machine.** This is the privacy claim `/check`
   already makes and the reason an air-gapped or regulated buyer can use the
   tool at all. It is a large part of what justifies the top tier.
2. **The engine is not freely usable.** It is the thing being sold.
3. **No install, no code signing, $0 of fixed cost.**

Pick any two.

## Option A — browser Studio (client-side wasm engine)

A `/studio` page, the same shape as `/check`: the engine compiled to wasm, a
licence token pasted once and kept in `localStorage`, images marked in the page,
the result downloaded. Costs nothing, installs nothing, runs on any OS, and the
image never moves.

The cost is that the engine ships to every visitor and the licence check runs on
the client, so both can be extracted by someone determined.

**How much is actually given away.** Less than it looks. The public MIT crate
already contains:

- `COEF_A` and `COEF_B`, the exact DCT coefficient pair the bit is encoded in
- `PAYLOAD_BYTES` and `CODE_BITS`, the framing and the CRC width
- `block_count`, `check_size` and the scan order
- `extract`, which reads the coefficient ordering back out

The private engine adds three strength constants and `embed`, which is the
inverse of a function that is already published under MIT. Anyone competent
enough to patch a licence check out of a wasm module is comfortably capable of
writing `embed` from `extract` in an afternoon. **The algorithm was never the
moat.** The moat is the signed manifest, the evidence chain, the trust list, and
being the tool a company can name in an audit.

That also reframes the licence-bypass risk. The buyer is a company avoiding a
€15M penalty. Deliberately pirating the compliance tool whose output it would
have to stand behind in an audit is not a saving, it is a liability.

## Option B — desktop app

Tauri or egui wrapping the existing engine. Images never leave the machine, the
engine stays a native binary, and the licence check is where it is today.

The cost is money and friction. macOS needs Apple Developer at $99/year or the
app is quarantined with a warning that stops a non-technical user dead. Windows
SmartScreen needs an EV certificate at roughly $250/year or a long reputation
climb. That is real fixed cost against a business whose whole premise is not
having any, and it reintroduces an install step for exactly the audience that
could not handle a terminal.

## Option C — hosted marking

Upload, mark server-side, download. The engine never leaves the server and
there is no install.

It breaks constraint 1, which is the one that cannot be bought back. It means
holding customer images, a GDPR processor relationship, a privacy policy that
no longer says "we never see your files", and a contradiction with the offline
guarantee the expensive tier is sold on. It also converts a zero-ops business
into one with a bill and an on-call rotation.

## Recommendation

**Option A.** It is the only one that costs nothing, and the secrecy it trades
away is mostly already public. Ship it behind a licence, in the knowledge that
the licence is a commercial instrument rather than a technical one — which is
already true of the CLI, since nothing stops someone patching that binary
either.

Option B becomes worth its $99 once there is revenue to pay for it, and the two
are not exclusive: the same engine crate builds both.

## If Option A is chosen

- `crates/provenate-engine-wasm` in the **private** repo, same raw ABI as
  `provenate-wasm`: no bindgen, `pv_mark(ptr, len, opts_ptr, opts_len)`.
- Licence verified in-module with the compiled-in vendor key, exactly as the CLI
  does. Offline, no call home.
- Built by the private repo's CI and published to the site as a release asset,
  so the public repo never contains it.
- Batch: accept several files, mark each, offer a zip. Non-developers work in
  batches, which is most of the value over a one-at-a-time CLI.
- The evidence log is the differentiator to surface in the UI, not the
  watermark: it is the artefact an auditor asks for.
