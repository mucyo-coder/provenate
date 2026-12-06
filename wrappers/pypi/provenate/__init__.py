"""Thin Python wrapper around the Provenate verifier binary.

Shelling out rather than reimplementing keeps the Python and Rust verdicts from
ever disagreeing, which matters when the output is a compliance claim.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from ._binary import binary_path

__all__ = ["verify", "fingerprint", "VERDICT", "ProvenateError"]

#: Exit codes, mirrored from ``Verdict::exit_code`` in Rust.
VERDICT = {0: "durable", 1: "fragile", 2: "unmarked", 3: "invalid"}


class ProvenateError(RuntimeError):
    """Raised when the binary could not run at all, as opposed to reporting a verdict."""


def _run(args: list[str]) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            [str(binary_path()), *args], capture_output=True, text=True, check=False
        )
    except OSError as exc:  # pragma: no cover
        raise ProvenateError(f"could not execute the provenate binary: {exc}") from exc


def verify(file: str | Path, trust: str | Path | None = None) -> dict[str, Any]:
    """Verify a file's Article 50 marking and return the report."""
    args = ["verify", str(file), "--json"]
    if trust:
        args += ["--trust", str(trust)]
    proc = _run(args)
    if proc.returncode == 64 or not proc.stdout.strip():
        raise ProvenateError(proc.stderr.strip() or "verification failed")
    return json.loads(proc.stdout)


def fingerprint(file: str | Path) -> str:
    """Return the 64-bit perceptual fingerprint as hex."""
    proc = _run(["fingerprint", str(file)])
    if proc.returncode != 0:
        raise ProvenateError(proc.stderr.strip() or "fingerprint failed")
    return proc.stdout.strip()
