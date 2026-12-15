# Verdicts and exit codes

| Verdict | Exit | Meaning | What to do |
|---|:--:|---|---|
| `DURABLE` | 0 | Marked, and the marking survives metadata stripping | Nothing |
| `FRAGILE` | 1 | Marked only in metadata; a CDN will erase it | Add a pixel watermark |
| `UNMARKED` | 2 | No marking detected at all | Mark the file |
| `INVALID` | 3 | Marking present but does not validate | See the findings |

`64` means the verifier could not run — a missing file, an unreadable format. It
is never a verdict.

## A manifest that no longer matches the pixels

The manifest is signed over the exact pixels it was written for, so any resize or
re-encode breaks that binding. On its own that is not a fault: it is what happens
to every image that passes through a CDN or a CMS.

The manifest records which watermark it was signed alongside. If that watermark
is still in the pixels, the manifest belongs to this file and is simply out of
date — reported as `M008`, and the verdict stays `DURABLE`, because the marking
is intact and machine-readable, which is what Article 50 asks for. If the
watermark is gone or names different content, the manifest did not come from
this file: that is `M005`, and the verdict is `INVALID`.

When several files are verified at once, the exit code is the **worst** verdict
seen.

## Choosing a CI threshold

```yaml
fail-on: fragile    # recommended: fail on fragile, unmarked and invalid
fail-on: unmarked   # tolerate metadata-only marking for now
fail-on: never      # report only
```

Start at `unmarked` to get a clean build, then tighten to `fragile` once marking
is in place.
