"""Whether the board is still being read as often as it should be.

The runs of poll.yml are started from outside GitHub, whose own schedule only starts a few of them a
day. If that trigger stops, nothing fails: the archive just gets a few readings a day. This check
notices, by counting the readings of the last hours.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from .stats import READING_INTERVAL
from .store import Archive, tehran_day

WINDOW = timedelta(hours=3)

# Fewer than this share of the expected readings is worth an alert. Single failed readings are not, nor is
# an hour of trouble at ikac.ir.
ENOUGH = 0.5


def recent_readings(archive: Archive, now: datetime, window: timedelta = WINDOW) -> tuple[int, int]:
    """How many readings were made in the window before ``now``, and how many there should be."""
    start = now - window
    made = 0
    day = tehran_day(start)
    while day <= tehran_day(now):
        made += sum(start < datetime.fromisoformat(reading["at"]) <= now for reading in archive.load_readings(day))
        day += timedelta(days=1)
    return made, int(window.total_seconds() // 60) // READING_INTERVAL


def is_fresh(made: int, expected: int) -> bool:
    return made >= expected * ENOUGH
