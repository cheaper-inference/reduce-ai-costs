"""Expose the Node.js audit through the Python package's console script."""

import shutil
import subprocess
import sys
from pathlib import Path


def main():
    node = shutil.which("node")
    if not node:
        print("Reduce AI Costs requires Node.js 18.3+ on PATH.", file=sys.stderr)
        return 127
    entry = Path(__file__).resolve().with_name("bin.mjs")
    return subprocess.call([node, str(entry), *sys.argv[1:]])
