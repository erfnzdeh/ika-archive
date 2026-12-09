"""Checks that the day files are well-formed and that both calendars agree."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import timedelta

from .flight import META_FIELDS, flight_day
from .source import DIRECTIONS
from .store import GREGORIAN, JALALI, Archive, date_key


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    days: int = 0
    flights: int = 0

    @property
    def ok(self) -> bool:
        return not self.errors


def verify(archive: Archive) -> Report:
    report = Report()
    gregorian = archive.days(GREGORIAN)
    report.days = len(gregorian)

    for day in gregorian:
        path = archive.day_path(day, GREGORIAN)
        name = f"{GREGORIAN}/{date_key(day, GREGORIAN)}"
        text = path.read_text(encoding="utf-8")
        try:
            content = json.loads(text)
        except json.JSONDecodeError as error:
            report.errors.append(f"{name}: not JSON ({error})")
            continue
        if not isinstance(content, dict) or set(content) != set(DIRECTIONS):
            report.errors.append(f"{name}: the top level must be exactly {list(DIRECTIONS)}")
            continue
        for direction in DIRECTIONS:
            entries = content[direction]
            if not isinstance(entries, dict):
                report.errors.append(f"{name}: {direction} is not an object")
                continue
            for flight_id, record in entries.items():
                report.flights += 1
                where = f"{name} {direction}/{flight_id}"
                if not flight_id.isdigit():
                    report.errors.append(f"{where}: the id is not a number")
                if not isinstance(record, dict):
                    report.errors.append(f"{where}: not an object")
                    continue
                missing = [key for key in META_FIELDS if key not in record]
                if missing:
                    report.errors.append(f"{where}: missing {', '.join(missing)}")
                if not isinstance(record.get("history", []), list):
                    report.errors.append(f"{where}: history is not a list")
                if flight_day(record) != day:
                    report.errors.append(f"{where}: scheduled {record.get('scheduled')} is not on {day}")

        mirror = archive.day_path(day, JALALI)
        if not mirror.is_file():
            report.errors.append(f"{name}: no {JALALI}/{date_key(day, JALALI)}")
        elif mirror.read_text(encoding="utf-8") != text:
            report.errors.append(f"{name}: differs from {JALALI}/{date_key(day, JALALI)}")

    for day in sorted(set(archive.days(JALALI)) - set(gregorian)):
        report.errors.append(f"{JALALI}/{date_key(day, JALALI)}: no {GREGORIAN}/{date_key(day, GREGORIAN)}")

    # The board cannot be read back in time, so a missed day stays missed. Worth knowing, not an error.
    known = set(gregorian)
    if gregorian:
        current = gregorian[0]
        while current < gregorian[-1]:
            if current not in known:
                report.warnings.append(f"no flights archived for {current}")
            current += timedelta(days=1)
    return report
