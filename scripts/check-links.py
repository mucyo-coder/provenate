#!/usr/bin/env python3
"""Crawl the live site and report every link that does not resolve.

A dead link in the footer is the kind of thing a payment provider's reviewer
clicks before declining an application, and the kind of thing nobody on the
team ever clicks because they know where it goes.

    python3 scripts/check-links.py [base-url]

Exits non-zero if anything is broken. Uses curl rather than urllib because the
system Python here has no CA bundle and would fail every HTTPS fetch.
"""
import subprocess
import sys
import urllib.parse
from html.parser import HTMLParser

ROOT = (sys.argv[1] if len(sys.argv) > 1 else "https://provenate.dev").rstrip("/")

# Paths that are endpoints rather than pages. The beacon records a visit, so
# crawling it would pollute the very analytics the site collects.
SKIP = ("/px", "/admin")


def curl(url, head=False):
    """Return (status, body, content_type, final_url).

    Follows redirects, and reports the URL it ended on.

    Both matter, and the absence of both is how this script once reported a
    clean site while every link on /docs was a 404 in a browser. Without -L a
    308 was simply skipped, so /docs/ was never crawled at all. And relative
    links must be resolved against the URL the browser ENDS on: the site
    serves /docs/ as a 308 to /docs, where "quickstart" resolves to
    /quickstart, not /docs/quickstart.
    """
    cmd = [
        "curl", "-sL", "-m", "25",
        "-w", "\n__S__%{http_code}__T__%{content_type}__U__%{url_effective}",
    ]
    if head:
        cmd += ["-o", "/dev/null", "-I"]
    cmd.append(url)
    out = subprocess.run(cmd, capture_output=True, text=True).stdout
    body, _, tail = out.rpartition("__S__")
    code, _, rest = tail.partition("__T__")
    ctype, _, final = rest.partition("__U__")
    return int(code.strip() or 0), body, ctype.strip(), (final.strip() or url)


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "a" and d.get("href"):
            self.refs.append(d["href"])
        elif tag in ("img", "script") and d.get("src"):
            self.refs.append(d["src"])
        elif tag == "link" and d.get("href"):
            self.refs.append(d["href"])


def crawl():
    seen, queue, links = set(), [ROOT + "/"], {}
    while queue:
        page = queue.pop(0)
        if page in seen:
            continue
        seen.add(page)

        status, body, ctype, final = curl(page)
        # Only parse HTML. A stylesheet or a script parsed as markup yields
        # template literals that look like broken links and are not.
        if status != 200 or "html" not in ctype:
            continue
        seen.add(final)

        parser = Links()
        parser.feed(body)
        for href in parser.refs:
            if href.startswith(("mailto:", "data:", "#", "javascript:")):
                continue
            # Resolved against `final`, the URL the browser ended on, which is
            # what a browser uses as the base. Not `page`, the one we asked for.
            full = urllib.parse.urljoin(final, href).split("#")[0]
            links.setdefault(full, set()).add(page)
            if (
                full.startswith(ROOT)
                and full not in seen
                and not any(full.startswith(ROOT + s) for s in SKIP)
            ):
                queue.append(full)
    return seen, links


def main():
    pages, links = crawl()
    print(f"crawled {len(pages)} pages, checking {len(links)} distinct targets\n")

    broken = []
    for url in sorted(links):
        status, _, _, _ = curl(url, head=True)
        # Some hosts refuse HEAD; confirm with a GET before calling it broken.
        if status in (0, 403, 405, 501):
            status, _, _, _ = curl(url)
        if status == 0 or status >= 400:
            broken.append((status, url, links[url]))

    if not broken:
        print("OK: every link resolves")
        return 0

    print("BROKEN")
    for status, url, sources in broken:
        print(f"  {status or 'no response'}  {url}")
        for src in sorted(sources):
            print(f"        linked from {src}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
