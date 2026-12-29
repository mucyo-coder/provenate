"""Locate, and on first use download, the prebuilt verifier binary."""
from __future__ import annotations

import os
import platform
import stat
import sys
import urllib.request
from pathlib import Path

VERSION = "0.1.0"

TARGETS = {
    ("Darwin", "arm64"): "aarch64-apple-darwin",
    ("Darwin", "x86_64"): "x86_64-apple-darwin",
    ("Linux", "aarch64"): "aarch64-unknown-linux-gnu",
    ("Linux", "x86_64"): "x86_64-unknown-linux-gnu",
    ("Windows", "AMD64"): "x86_64-pc-windows-msvc",
}


def _target() -> str:
    key = (platform.system(), platform.machine())
    target = TARGETS.get(key)
    if target is None:
        raise RuntimeError(
            f"no prebuilt provenate binary for {key[0]}/{key[1]}. "
            "Build from source with: cargo install provenate-cli"
        )
    return target


def binary_path() -> Path:
    """Return the binary's path, downloading it on first use."""
    override = os.environ.get("PROVENATE_BINARY")
    if override:
        return Path(override)

    exe = "provenate.exe" if sys.platform == "win32" else "provenate"
    here = Path(__file__).parent / "bin"
    dest = here / exe
    if dest.exists():
        return dest

    here.mkdir(parents=True, exist_ok=True)
    suffix = ".exe" if sys.platform == "win32" else ""
    url = (
        f"https://github.com/mucyo-coder/provenate/releases/download/"
        f"v{VERSION}/provenate-{_target()}{suffix}"
    )
    tmp = dest.with_suffix(".part")
    with urllib.request.urlopen(url) as src, open(tmp, "wb") as out:  # noqa: S310
        out.write(src.read())
    tmp.replace(dest)
    dest.chmod(dest.stat().st_mode | stat.S_IEXEC)
    return dest
