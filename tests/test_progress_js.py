"""Runs the JavaScript tests for static/progress.js (tests/progress.test.js) under pytest, so
`python -m pytest tests -q` covers them too. Skipped when Node.js is not installed.
"""
import shutil
import subprocess
from pathlib import Path

import pytest

TESTS = Path(__file__).resolve().parent
NODE = shutil.which("node")


@pytest.mark.skipif(NODE is None, reason="Node.js not installed")
def test_progress_js():
    r = subprocess.run([NODE, "--test", str(TESTS / "progress.test.js")],
                       capture_output=True, text=True, encoding="utf-8", timeout=120)
    assert r.returncode == 0, r.stdout + r.stderr
