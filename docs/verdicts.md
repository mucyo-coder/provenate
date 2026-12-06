# Verdicts and exit codes

| Verdict | Exit | Meaning | What to do |
|---|:--:|---|---|
| `DURABLE` | 0 | Marked, and the marking survives metadata stripping | Nothing |
| `FRAGILE` | 1 | Marked only in metadata; a CDN will erase it | Add a pixel watermark |
| `UNMARKED` | 2 | No marking detected at all | Mark the file |
| `INVALID` | 3 | Marking present but does not validate | See the findings |

`64` means the verifier could not run — a missing file, an unreadable format. It
is never a verdict.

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
