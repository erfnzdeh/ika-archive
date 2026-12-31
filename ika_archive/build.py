"""Files built from the day files: the monthly ``full`` files and the release files."""

from __future__ import annotations

import csv
import io
import json
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from .aircraft import load_aircraft
from .flight import FIELDS, TEXT_FIELDS
from .source import DIRECTIONS
from .store import CALENDARS, JALALI, Archive, Day, date_key, write_text


def _compact(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def aggregate(archive: Archive) -> list[Path]:
    """Rewrite the ``full`` file of every month that has day files. Returns the files that changed.

    A month's ``full`` file maps each of its day keys to that day's content. It is written without
    whitespace to keep the repository small. There are no yearly ``full`` files: a year of flights
    would pass GitHub's 100 MB limit for one file. The release files cover the whole archive.
    """
    days = list(archive.iter_days())
    written = []
    for calendar in CALENDARS:
        months: dict[str, dict[str, Day]] = defaultdict(dict)
        for day, content in days:
            key = date_key(day, calendar)
            months[key[:7]][key] = content
        for month, content in sorted(months.items()):
            path = archive.root / calendar / month / "full"
            if write_text(path, _compact(dict(sorted(content.items()))) + "\n"):
                written.append(path)
    return written


# Columns of flights.csv: one row per flight, in its last state. Everything in it comes from the board. The aircraft
# come from other sources, with other licenses, so they are in aircraft.csv.
def _flight_columns() -> list[str]:
    columns = ["direction", "id", "date", "date_jalali"]
    seen = set()
    for direction in DIRECTIONS:
        for name in FIELDS[direction]:
            if name in seen:
                continue
            seen.add(name)
            columns += [f"{name}_en", f"{name}_fa"] if name in TEXT_FIELDS else [name]
    return columns + ["first_seen", "last_seen", "gone_at", "changes"]


FLIGHT_COLUMNS = _flight_columns()
CHANGE_COLUMNS = ["direction", "id", "date", "flight_number", "at", "field", "from", "to"]
AIRCRAFT_COLUMNS = [
    "direction", "id", "date", "flight_number",
    "registration", "aircraft_type", "icao24", "tracked_from", "tracked_to", "sources",
]  # fmt: skip


def _flat(name: str, value: Any) -> dict[str, Any]:
    if name in TEXT_FIELDS:
        value = value or {}
        return {f"{name}_en": value.get("en"), f"{name}_fa": value.get("fa")}
    return {name: value}


def _csv(rows: list[dict[str, Any]], columns: list[str]) -> str:
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({key: "" if value is None else value for key, value in row.items()})
    return buffer.getvalue()


def flights_csv(days: list[tuple[date, Day]]) -> str:
    rows = []
    for day, content in days:
        for direction in DIRECTIONS:
            for flight_id, record in content[direction].items():
                row: dict[str, Any] = {
                    "direction": direction,
                    "id": flight_id,
                    "date": day.isoformat(),
                    "date_jalali": date_key(day, JALALI).replace("/", "-"),
                    "first_seen": record.get("first_seen"),
                    "last_seen": record.get("last_seen"),
                    "gone_at": record.get("gone_at"),
                    "changes": len(record.get("history") or []),
                }
                for name in FIELDS[direction]:
                    row.update(_flat(name, record.get(name)))
                rows.append(row)
    return _csv(rows, FLIGHT_COLUMNS)


def changes_csv(days: list[tuple[date, Day]]) -> str:
    """One row per changed value. A name that changed in one language only gets one row (``remark_en``)."""
    rows = []
    for day, content in days:
        for direction in DIRECTIONS:
            for flight_id, record in content[direction].items():
                for event in record.get("history") or []:
                    for name, (before, after) in event.get("changes", {}).items():
                        base = {
                            "direction": direction,
                            "id": flight_id,
                            "date": day.isoformat(),
                            "flight_number": record.get("flight_number"),
                            "at": event.get("at"),
                        }
                        if name in TEXT_FIELDS:
                            for lang in ("en", "fa"):
                                old, new = (before or {}).get(lang), (after or {}).get(lang)
                                if old != new:
                                    rows.append({**base, "field": f"{name}_{lang}", "from": old, "to": new})
                        else:
                            rows.append({**base, "field": name, "from": before, "to": after})
    return _csv(rows, CHANGE_COLUMNS)


def aircraft_csv(days: list[tuple[date, Day]]) -> str:
    """One row per flight whose aircraft is known (see aircraft.py), with the ``sources`` that named it."""
    rows = [
        {
            **plane,
            "direction": direction,
            "id": flight_id,
            "date": day.isoformat(),
            "aircraft_type": plane.get("type"),
            "sources": ";".join(plane.get("sources") or []),
        }
        for day, content in days
        for direction in DIRECTIONS
        for flight_id, plane in content[direction].items()
    ]
    return _csv(rows, AIRCRAFT_COLUMNS)


def artifacts(archive: Archive, out: Path) -> list[Path]:
    """Write the release files into ``out``. Returns the files written."""
    days = list(archive.iter_days())
    out.mkdir(parents=True, exist_ok=True)
    files: dict[str, str] = {
        "flights.csv": flights_csv(days),
        "changes.csv": changes_csv(days),
        "aircraft.csv": aircraft_csv([(day, load_aircraft(archive, day)) for day, _ in days]),
    }
    if days:
        newest = days[-1][0]
        for span in (7, 31):
            recent = [(day, content) for day, content in days if day > newest - timedelta(days=span)]
            for calendar in CALENDARS:
                files[f"{calendar}_{span}days.min.json"] = _compact({date_key(d, calendar): c for d, c in recent}) + "\n"
        for calendar in CALENDARS:
            files[f"{calendar}_all.min.json"] = _compact({date_key(d, calendar): c for d, c in days}) + "\n"
    written = []
    for name, text in files.items():
        path = out / name
        path.write_text(text, encoding="utf-8", newline="\n")
        written.append(path)
    return written
