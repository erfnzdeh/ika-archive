"""Checks that the day and readings files are well-formed and that both calendars agree."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from .aircraft import AIRCRAFT, aircraft_path
from .flight import META_FIELDS, flight_day
from .sightings import LIVE, live_legs
from .source import DIRECTIONS
from .store import (
    GONE_WINDOW,
    GREGORIAN,
    JALALI,
    READINGS,
    Archive,
    date_key,
    dated_files,
    tehran_day,
)


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    days: int = 0
    flights: int = 0
    readings: int = 0

    @property
    def ok(self) -> bool:
        return not self.errors


def verify(archive: Archive) -> Report:
    report = Report()
    _verify_days(archive, report)
    _verify_readings(archive, report)
    _verify_aircraft(archive, report)
    return report


def _check_mirror(report: Report, name: str, text: str, mirror: Path, mirror_name: str) -> None:
    if not mirror.is_file():
        report.errors.append(f"{name}: no {mirror_name}")
    elif mirror.read_text(encoding="utf-8") != text:
        report.errors.append(f"{name}: differs from {mirror_name}")


def _verify_days(archive: Archive, report: Report) -> None:
    gregorian = archive.days(GREGORIAN)
    report.days = len(gregorian)
    reading_days = archive.reading_days(GREGORIAN)
    # Flights of days this far before the newest reading are no longer checked for leaving the board.
    settled = reading_days[-1] + timedelta(days=GONE_WINDOW.start) if reading_days else None

    for day in gregorian:
        path = archive.day_path(day, GREGORIAN)
        name = f"{GREGORIAN}/{date_key(day, GREGORIAN)}"
        text = path.read_text(encoding="utf-8")
        _check_mirror(report, name, text, archive.day_path(day, JALALI), f"{JALALI}/{date_key(day, JALALI)}")
        try:
            content = json.loads(text)
        except json.JSONDecodeError as error:
            report.errors.append(f"{name}: not JSON ({error})")
            continue
        if not isinstance(content, dict) or set(content) != set(DIRECTIONS):
            report.errors.append(f"{name}: the top level must be exactly {list(DIRECTIONS)}")
            continue
        on_board = 0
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
                if record.get("gone_at") is None:
                    on_board += 1
        if settled and day < settled and on_board:
            report.warnings.append(f"{name}: {on_board} flights were never seen leaving the board")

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


def _verify_readings(archive: Archive, report: Report) -> None:
    gregorian = archive.reading_days(GREGORIAN)
    previous = None
    for day in gregorian:
        name = f"{READINGS}/{GREGORIAN}/{date_key(day, GREGORIAN)}"
        text = archive.readings_path(day, GREGORIAN).read_text(encoding="utf-8")
        _check_mirror(
            report, name, text, archive.readings_path(day, JALALI), f"{READINGS}/{JALALI}/{date_key(day, JALALI)}"
        )
        for number, line in enumerate(text.splitlines(), 1):
            where = f"{name} line {number}"
            try:
                reading = json.loads(line)
                moment = datetime.fromisoformat(reading["at"])
            except (json.JSONDecodeError, TypeError, KeyError, ValueError) as error:
                report.errors.append(f"{where}: not a reading ({error})")
                continue
            if moment.tzinfo is None:
                report.errors.append(f"{where}: {reading['at']} has no offset")
                continue
            if tehran_day(moment) != day:
                report.errors.append(f"{where}: {reading['at']} is not on {day}")
            if previous is not None and moment <= previous:
                report.errors.append(f"{where}: {reading['at']} is not after the reading before it")
            if not all(isinstance(reading.get(direction), int) for direction in DIRECTIONS):
                report.errors.append(f"{where}: needs a flight count for each of {list(DIRECTIONS)}")
            previous = moment
            report.readings += 1

    for day in sorted(set(archive.reading_days(JALALI)) - set(gregorian)):
        report.errors.append(
            f"{READINGS}/{JALALI}/{date_key(day, JALALI)}: no {READINGS}/{GREGORIAN}/{date_key(day, GREGORIAN)}"
        )


def _verify_aircraft(archive: Archive, report: Report) -> None:
    base = archive.root / AIRCRAFT
    gregorian = dated_files(base / GREGORIAN, GREGORIAN)
    for day in gregorian:
        name = f"{AIRCRAFT}/{GREGORIAN}/{date_key(day, GREGORIAN)}"
        text = aircraft_path(archive, day).read_text(encoding="utf-8")
        mirror = f"{AIRCRAFT}/{JALALI}/{date_key(day, JALALI)}"
        _check_mirror(report, name, text, aircraft_path(archive, day, JALALI), mirror)
        try:
            content = json.loads(text)
            flights = archive.load_day(day)
            for direction in DIRECTIONS:
                for flight_id, record in content[direction].items():
                    flight = flights[direction].get(flight_id)
                    if flight is None or flight.get("flight_number") != record["flight_number"]:
                        # Only a warning: the board may change a number later, and that must not stop poll.yml,
                        # which verifies before it commits. The next match of that day puts it right.
                        report.warnings.append(f"{name} {direction}/{flight_id}: not a flight of that day")
                    if not record["icao24"]:
                        report.errors.append(f"{name} {direction}/{flight_id}: no icao24")
        except (json.JSONDecodeError, AttributeError, KeyError, TypeError) as error:
            report.errors.append(f"{name}: not an aircraft file ({error!r})")

    for day in dated_files(base / LIVE, GREGORIAN):
        try:
            live_legs(archive, day)
        except (json.JSONDecodeError, AttributeError, KeyError, TypeError, ValueError) as error:
            report.errors.append(f"{AIRCRAFT}/{LIVE}/{date_key(day, GREGORIAN)}: not a list of sightings ({error!r})")

    for day in sorted(set(dated_files(base / JALALI, JALALI)) - set(gregorian)):
        report.errors.append(
            f"{AIRCRAFT}/{JALALI}/{date_key(day, JALALI)}: no {AIRCRAFT}/{GREGORIAN}/{date_key(day, GREGORIAN)}"
        )
