from __future__ import annotations

import os
from pathlib import Path


def write_executable(path: Path, source: str) -> Path:
    path.write_text(source, encoding="utf-8")
    path.chmod(path.stat().st_mode | 0o700)
    return path


def python_executable(body: str) -> str:
    return f"#!/usr/bin/env python3\n{body}"

