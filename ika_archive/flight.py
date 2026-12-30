"""The archive's flight record, built from the board's English and Persian rows of one flight.

The board has one row per flight in each language, with the same ``id``. Names (airline, airport,
terminal, statuses) differ by language and are stored as ``{"en": ..., "fa": ...}``; codes, gates
and times are the same in both and are taken from the English row. The board splits every time
into a date and a time; the record joins them into one local (Tehran) ``YYYY-MM-DDTHH:MM:SS``.
Empty values are ``null``.
"""

from __future__ import annotations

from datetime import date
from typing import Any

# Fields that differ by language.
TEXT_FIELDS = ("airline", "airport", "airport_two", "terminal", "dispatch_status", "remark")

# Times, each built from the board's ``{name}_date`` and ``{name}_time``.
TIME_FIELDS = ("scheduled", "estimated", "actual", "check_in_start", "check_in_end", "gate_end")

# The fields of each direction, in the order they are stored. ``id`` is the key of the record.
FIELDS = {
    "arrivals": (
        "flight_number", "iata_code", "airline", "airport", "terminal",
        "scheduled", "estimated", "actual",
        "dispatch_status", "remark", "flight_status", "type", "belt",
    ),
    "departures": (
        "flight_number", "iata_code", "airline", "airport", "airport_two", "terminal",
        "scheduled", "estimated", "actual",
        "dispatch_status", "remark", "flight_status", "type",
        "gate", "check_in_text", "chute_text", "check_in_start", "check_in_end", "gate_end",
    ),
}  # fmt: skip

# Bookkeeping fields the archive adds to every record.
META_FIELDS = ("first_seen", "last_seen", "gone_at", "history")

_SOURCE_KEYS = {"id"} | {f"{name}_{part}" for name in TIME_FIELDS for part in ("date", "time")}

Record = dict[str, Any]


def make_record(direction: str, en: dict[str, str], fa: dict[str, str] | None) -> Record:
    """The record of one flight from its English row and its Persian row (``None`` if missing).

    Fields the board adds later, which this module does not know yet, are kept as they are in
    the English row, after the known ones, so nothing the board publishes is lost.
    """
    record: Record = {}
    for name in FIELDS[direction]:
        if name in TEXT_FIELDS:
            record[name] = _bilingual(en.get(name, ""), (fa or {}).get(name, ""))
        elif name in TIME_FIELDS:
            record[name] = _joined_time(en.get(f"{name}_date", ""), en.get(f"{name}_time", ""))
        else:
            record[name] = en.get(name) or None
    known = set(FIELDS[direction]) | _SOURCE_KEYS
    for key, value in en.items():
        if key not in known and key not in record:
            record[key] = value or None
    return record


def _bilingual(en: str, fa: str) -> dict[str, str | None] | None:
    if not en and not fa:
        return None
    return {"en": en or None, "fa": fa or None}


def _joined_time(day: str, time: str) -> str | None:
    if day and time:
        return f"{day}T{time}"
    return day or time or None


def flight_day(record: Record) -> date | None:
    """The scheduled date of a flight, which decides the day file it is stored in."""
    scheduled = record.get("scheduled")
    if isinstance(scheduled, str) and len(scheduled) >= 10:
        try:
            return date.fromisoformat(scheduled[:10])
        except ValueError:
            return None
    return None


def keep_persian(record: Record, previous: Record) -> Record:
    """Fill the Persian names a record lacks from the previous state of the same flight.

    Used when the Persian board could not be fetched or no longer lists the flight, so that a
    missing Persian row is not recorded as the names being removed. A name whose English changed
    is left without its Persian, since the stored one belongs to the old value.
    """
    result = dict(record)
    for name in TEXT_FIELDS:
        old = previous.get(name)
        new = result.get(name)
        if isinstance(old, dict) and new and not new.get("fa") and new.get("en") == old.get("en"):
            result[name] = {"en": new["en"], "fa": old.get("fa")}
    return result
