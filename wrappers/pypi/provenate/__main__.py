"""Pass-through CLI so `provenate ...` behaves identically to the binary."""
from __future__ import annotations

import subprocess
import sys

from ._binary import binary_path


def main() -> int:
    return subprocess.run([str(binary_path()), *sys.argv[1:]], check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
