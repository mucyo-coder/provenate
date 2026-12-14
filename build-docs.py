#!/usr/bin/env python3
"""Render docs/*.md into site/docs/*.html.

The output is committed, so deploying stays a plain static upload with no
build step. Re-run this after editing anything in docs/.

    python3 build-docs.py
"""
import html
import pathlib
import posixpath
import re
import shutil

import markdown

ROOT = pathlib.Path(__file__).parent
SRC = ROOT / "docs"
OUT = ROOT / "site" / "docs"

SITE = "https://provenate.dev"

NAV = [
    ("", "Overview"),
    ("quickstart", "Quickstart"),
    ("why-metadata-is-not-enough", "Why metadata fails"),
    ("verdicts", "Verdicts & exit codes"),
    ("errors/", "Error codes"),
    ("evidence", "Evidence logs"),
    ("pricing", "Pricing"),
]

PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} — Provenate docs</title>
<meta name="description" content="{description}">
<link rel="canonical" href="{canonical}">
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><circle cx='16' cy='16' r='10' fill='%2315594a'/></svg>">
<meta property="og:title" content="{title} — Provenate docs">
<meta property="og:description" content="{description}">
<meta property="og:url" content="{canonical}">
<meta property="og:type" content="article">
<meta name="twitter:card" content="summary">
</head>
<body>

<header class="site">
  <div class="wrap">
    <a class="wordmark" href="/">Provenate</a>
    <nav>
      <a href="/check">Check an image</a>
      <a href="/studio">Studio</a>
      <a href="/docs">Docs</a>
      <a href="/#pricing">Pricing</a>
    </nav>
  </div>
</header>

<div class="docs-shell wrap">
  <aside class="docs-nav">
    <h4>Documentation</h4>
    <ul>
{navlinks}
    </ul>
  </aside>
  <main class="docs-body">
{body}
    <p class="docs-foot">Provenate is a technical control, not legal advice.
      Whether your system falls under Article&nbsp;50 is a question for your counsel.</p>
  </main>
</div>

<footer class="site">
  <div class="wrap">
    <div class="legal u-flush">
      <p class="u-m0-mb-sm"><a href="/terms.html">Licence terms</a> &middot;
        <a href="/refunds.html">Refund policy</a> &middot;
        <a href="/privacy.html">Privacy</a> &middot;
        <a href="mailto:hello@provenate.dev">hello@provenate.dev</a></p>
      <p class="u-m0">&copy; 2026 Provenate, a trading name of Moses MUCYO,
        1 KN 78 St, Kigali, Rwanda.</p>
    </div>
  </div>
</footer>

<img src="/px?p=/docs/{slug}" alt="" width="1" height="1" class="px">
</body>
</html>
"""


def slug_of(path: pathlib.Path) -> str:
    rel = path.relative_to(SRC).with_suffix("")
    return "" if rel.name == "index" and rel.parent == pathlib.Path(".") else str(rel)


def first_paragraph(md_text: str) -> str:
    for block in md_text.split("\n\n"):
        b = block.strip()
        if not b or b.startswith("#") or b.startswith("|") or b.startswith("```"):
            continue
        b = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", b)
        b = re.sub(r"[`*_>]", "", b).replace("\n", " ")
        return re.sub(r"\s+", " ", b).strip()[:180]
    return "Durable, machine-readable AI marking for EU AI Act Article 50."


def absolutise(body_html: str, slug: str) -> str:
    """Rewrite relative links in a rendered page to absolute /docs/... paths.

    Markdown is written with links relative to the file, which is right for
    reading the sources on GitHub and wrong for the site. The site serves
    /docs and /docs/errors with NO trailing slash (trailingSlash is false, and
    /docs/ is 308-redirected to /docs), so a browser on /docs resolves a
    relative "quickstart" against "/" and asks for /quickstart, which does not
    exist. Every link on both index pages was a 404 for exactly this reason.

    Absolute paths cannot be resolved against the wrong base, so this removes
    the whole class of bug rather than the two pages that happened to show it.
    """
    here = "/docs/" + (slug.rsplit("/", 1)[0] + "/" if "/" in slug else "")

    def fix(m):
        quote, href = m.group(1), m.group(2)
        if re.match(r"^(?:[a-z][a-z0-9+.-]*:|//|/|#)", href, re.I):
            return m.group(0)                      # already absolute, or a fragment
        path, _, frag = href.partition("#")
        if not path:
            return m.group(0)
        target = posixpath.normpath(posixpath.join(here, path))
        # Keep the trailing slash off: the site serves /docs/errors, and
        # /docs/errors/ only 308-redirects to it. Linking to the redirect
        # works but costs every reader an extra round trip.
        return f'href={quote}{target}{"#" + frag if frag else ""}{quote}'

    return re.sub(r'href=(["\'])(.*?)\1', fix, body_html)


def render(path: pathlib.Path, canonical_slug: str | None = None):
    md_text = path.read_text()
    slug = slug_of(path)
    depth = slug.count("/") if slug else 0
    up = "../" * depth
    docsroot = up + "./" if depth else "./"

    body_html = markdown.markdown(
        md_text, extensions=["tables", "fenced_code", "toc", "attr_list"]
    )
    # Markdown links point at .md files; the site serves clean URLs.
    body_html = re.sub(r'href="([^"]+?)\.md(#[^"]*)?"', r'href="\1\2"', body_html)
    body_html = absolutise(body_html, slug)

    title = "Provenate docs"
    m = re.search(r"<h1[^>]*>(.*?)</h1>", body_html, re.S)
    if m:
        title = re.sub(r"<[^>]+>", "", m.group(1)).strip()

    # The canonical must be the URL the page is actually served at. Two ways
    # that went wrong: the docs index claimed "/docs/", which 308-redirects to
    # /docs, and the errors index claimed "/docs/errors/_index" -- the name of
    # the temporary source file, a URL that 404s. A canonical pointing at a
    # 404 tells a search engine the real page does not exist.
    canonical = f"{SITE}/docs/" + (canonical_slug if canonical_slug is not None else slug)
    canonical = canonical.rstrip("/") if canonical != f"{SITE}/docs/" else f"{SITE}/docs"
    # No trailing slash: trailingSlash is false, so "/docs/errors/" would
    # 308-redirect on every click. ("" gives "/docs", which is correct.)
    navlinks = "\n".join(
        f'      <li><a href="{("/docs/" + href).rstrip("/") or "/docs"}"'
        f'{" class=\'here\'" if href.rstrip("/") == slug else ""}>{label}</a></li>'
        for href, label in NAV
    )

    out = OUT / (f"{slug}.html" if slug else "index.html")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        PAGE.format(
            title=html.escape(title),
            description=html.escape(first_paragraph(md_text)),
            canonical=canonical,
            up=up,
            docsroot=docsroot,
            navlinks=navlinks,
            # Not indented: whitespace inside <pre> is significant content.
            body=body_html,
            slug=slug,
        )
    )
    return out


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)

    pages = sorted(SRC.rglob("*.md"))
    for p in pages:
        render(p)

    # An index for the error-code directory, built from the pages themselves.
    codes = sorted((SRC / "errors").glob("*.md"))
    rows = []
    for c in codes:
        head = c.read_text().splitlines()[0].lstrip("# ").strip()
        code, _, rest = head.partition("—")
        rows.append(
            f'<tr><td><a href="{c.stem}"><code>{code.strip()}</code></a></td>'
            f"<td>{html.escape(rest.strip())}</td></tr>"
        )
    idx = SRC / "errors" / "_index.md"
    idx.write_text(
        "# Error codes\n\nEvery finding the verifier can report, one page each.\n\n"
        "<table><tr><th>Code</th><th>Meaning</th></tr>\n" + "\n".join(rows) + "\n</table>\n"
    )
    rendered = render(idx, canonical_slug="errors")
    rendered.rename(OUT / "errors" / "index.html")
    idx.unlink()

    shutil.copy(SRC / "llms.txt", OUT / "llms.txt")
    print(f"rendered {len(pages) + 1} pages into site/docs/")


# Static pages outside docs/, with the priority each should carry. Everything
# under docs/ is discovered from disk so a new page cannot be forgotten.
STATIC_URLS = [
    ("", "1.0"),
    ("check", "0.9"),
    ("studio", "0.9"),
    ("terms.html", "0.3"),
    ("refunds.html", "0.3"),
    ("privacy.html", "0.3"),
]

# Docs pages worth ranking above the default.
DOC_PRIORITY = {
    "docs/": "0.9",
    "docs/why-metadata-is-not-enough": "0.9",
    "docs/quickstart": "0.8",
    "docs/pricing": "0.8",
}


def write_sitemap() -> None:
    """Regenerate sitemap.xml from the files that exist."""
    urls = [(f"https://provenate.dev/{path}", pri) for path, pri in STATIC_URLS]

    paths = []
    for html in sorted(OUT.rglob("*.html")):
        rel = html.relative_to(OUT.parent).as_posix()      # docs/foo.html
        rel = rel[: -len("index.html")] if rel.endswith("index.html") else rel[: -len(".html")]
        paths.append(rel)

    for rel in sorted(paths):
        urls.append((f"https://provenate.dev/{rel}", DOC_PRIORITY.get(rel, "0.5")))

    body = "\n".join(
        f"  <url><loc>{loc}</loc><priority>{pri}</priority></url>" for loc, pri in urls
    )
    (OUT.parent / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{body}\n</urlset>\n"
    )
    print(f"wrote sitemap.xml with {len(urls)} urls")


if __name__ == "__main__":
    main()
    write_sitemap()
