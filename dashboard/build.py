"""Builds the dashboard: the static pages in site/ with the archive's statistics next to them."""

from __future__ import annotations

import shutil
from datetime import datetime
from pathlib import Path

from ika_archive.stats import write_data
from ika_archive.store import Archive

SITE = Path(__file__).resolve().parent / "site"


def build_site(archive: Archive, out: Path, source: Path = SITE, now: datetime | None = None) -> list[Path]:
    """Copy the static site from ``source`` to ``out`` and write its data files to ``out/data``."""
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(source, out, ignore=shutil.ignore_patterns("*.test.mjs", "data"))
    return write_data(archive, out / "data", now)
