"""The day files under gregorian/ and jalali/, and how an observation of the board is merged into them.

A day file holds the flights scheduled on that day (Tehran time), keyed by their board ``id``::

    {
      "arrivals":   {"27561": {<record>, "first_seen": ..., "last_seen": ..., "history": [...]}, ...},
      "departures": {...}
    }

The file under jalali/ is the same file under the Jalali date, so both calendars always agree
(and git stores the content once).
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import jdatetime

from .flight import META_FIELDS, Record, flight_day, keep_persian, make_record
from .source import DIRECTIONS, Board

GREGORIAN = "gregorian"
JALALI = "jalali"
CALENDARS = (GREGORIAN, JALALI)

TEHRAN = ZoneInfo("Asia/Tehran")

Day = dict[str, dict[str, Record]]


def date_key(day: date, calendar: str) -> str:
    """The ``YYYY/MM/DD`` key of a Gregorian date in a calendar, which is also its path under that calendar."""
    if calendar == JALALI:
        day = jdatetime.date.fromgregorian(date=day)
    return f"{day.year:04d}/{day.month:02d}/{day.day:02d}"


def parse_key(key: str, calendar: str) -> date:
    """The Gregorian date of a ``YYYY/MM/DD`` key in a calendar."""
    year, month, day = (int(part) for part in key.split("/"))
    if calendar == JALALI:
        return jdatetime.date(year, month, day).togregorian()
    return date(year, month, day)


def timestamp(moment: datetime) -> str:
    """A moment as Tehran local time with its offset, to the second: ``2026-12-09T14:32:05+03:30``."""
    return moment.astimezone(TEHRAN).replace(microsecond=0).isoformat()


def empty_day() -> Day:
    return {direction: {} for direction in DIRECTIONS}


def dump_day(day: Day) -> str:
    ordered = {direction: dict(sorted(day.get(direction, {}).items(), key=_entry_order)) for direction in DIRECTIONS}
    return json.dumps(ordered, indent=2, ensure_ascii=False) + "\n"


def _entry_order(item: tuple[str, Record]) -> tuple[str, int, str]:
    flight_id, record = item
    return (record.get("scheduled") or "", int(flight_id) if flight_id.isdigit() else 0, flight_id)


def write_text(path: Path, text: str) -> bool:
    """Write a file unless it already holds exactly this text. Returns whether it was written."""
    if path.is_file() and path.read_text(encoding="utf-8") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8", newline="\n")
    temporary.replace(path)
    return True


class Archive:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)

    def day_path(self, day: date, calendar: str = GREGORIAN) -> Path:
        return self.root / calendar / date_key(day, calendar)

    def days(self, calendar: str = GREGORIAN) -> list[date]:
        """Every day that has a file in a calendar, as Gregorian dates, oldest first."""
        found = []
        for path in (self.root / calendar).glob("[0-9][0-9][0-9][0-9]/[0-9][0-9]/[0-9][0-9]"):
            if path.is_file():
                found.append(parse_key(path.relative_to(self.root / calendar).as_posix(), calendar))
        return sorted(found)

    def load_day(self, day: date) -> Day:
        path = self.day_path(day)
        if not path.is_file():
            return empty_day()
        loaded = json.loads(path.read_text(encoding="utf-8"))
        return {direction: dict(loaded.get(direction) or {}) for direction in DIRECTIONS}

    def write_day(self, day: date, content: Day) -> bool:
        """Write a day file in both calendars. Returns whether anything changed."""
        text = dump_day(content)
        changed = False
        for calendar in CALENDARS:
            changed |= write_text(self.day_path(day, calendar), text)
        return changed

    def iter_days(self) -> Iterator[tuple[date, Day]]:
        for day in self.days():
            yield day, self.load_day(day)


@dataclass
class Summary:
    """What one observation of the board changed."""

    seen: int = 0
    new: int = 0
    changed: int = 0
    days: list[date] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)

    def __str__(self) -> str:
        days = ", ".join(day.isoformat() for day in self.days) or "none"
        text = f"{self.seen} flights on the board: {self.new} new, {self.changed} changed (days: {days})"
        if self.skipped:
            text += f"; skipped {len(self.skipped)} without a scheduled date: {', '.join(self.skipped)}"
        return text


def observe(archive: Archive, en: Board, fa: Board | None, moment: datetime) -> Summary:
    """Merge one reading of the board into the day files.

    ``fa`` is ``None`` when the Persian board could not be fetched; the Persian names then stay as
    they were. Flights are filed under their scheduled date, so a flight delayed past midnight
    stays in the day it was scheduled for.
    """
    seen_at = timestamp(moment)
    summary = Summary()
    loaded: dict[date, Day] = {}
    touched: set[date] = set()

    for direction in DIRECTIONS:
        persian = {row["id"]: row for row in (fa or {}).get(direction, [])}
        for row in en.get(direction, []):
            flight_id = row["id"]
            record = make_record(direction, row, persian.get(flight_id))
            day = flight_day(record)
            if day is None:
                summary.skipped.append(f"{direction}/{flight_id}")
                continue
            summary.seen += 1
            if day not in loaded:
                loaded[day] = archive.load_day(day)
            entries = loaded[day][direction]
            previous = entries.get(flight_id)
            if previous is not None and fa is None:
                record = keep_persian(record, previous)
            entry, status = merge(previous, record, seen_at)
            entries[flight_id] = entry
            touched.add(day)
            if status == "new":
                summary.new += 1
            elif status == "changed":
                summary.changed += 1

    for day in sorted(touched):
        archive.write_day(day, loaded[day])
    summary.days = sorted(touched)
    return summary


def merge(previous: Record | None, record: Record, seen_at: str) -> tuple[Record, str]:
    """The stored entry of a flight after seeing ``record`` at ``seen_at``, and ``new``, ``changed`` or ``same``.

    Every change is appended to ``history`` as ``{"at": <time>, "changes": {<field>: [<old>, <new>]}}``,
    so the state of the flight at any time it was on the board can be rebuilt in either direction.
    """
    if previous is None:
        return {**record, "first_seen": seen_at, "last_seen": seen_at, "history": []}, "new"

    old = {key: value for key, value in previous.items() if key not in META_FIELDS}
    changes: dict[str, list[Any]] = {}
    for key in list(record) + [key for key in old if key not in record]:
        before, after = old.get(key), record.get(key)
        if before != after:
            changes[key] = [before, after]

    history = list(previous.get("history") or [])
    if changes:
        history.append({"at": seen_at, "changes": changes})
    entry = {**record, "first_seen": previous.get("first_seen") or seen_at, "last_seen": seen_at, "history": history}
    return entry, "changed" if changes else "same"
