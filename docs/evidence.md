# Evidence logs

Marking is half the obligation. The other half is showing a regulator that you did
it, for a given file, at a given time.

```bash
provenate-mark mark in.png -o out.png -k signing.key --evidence evidence.jsonl
```

Each line is one JSON entry containing the input and output hashes, the pixel
hash, the fingerprint, the watermark id, the licensee and — the important part —
the hash of the previous entry.

```bash
provenate-mark evidence verify evidence.jsonl
# VALID — 1,284 entries, chain intact
```

Because each entry commits to the one before it, an entry cannot be edited or
removed without breaking every hash that follows. A log you can silently rewrite
is an assertion; a chained log is evidence.

Store it wherever you keep audit records. It is plain JSON Lines, so it tails,
greps and ships to a SIEM without special handling.
