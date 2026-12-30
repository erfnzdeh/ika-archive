"""Delay statistics of the archive: flight facts, daily summaries and the live board.

This module reduces the day files to three JSON files small enough for a browser to load at once.
The dashboard in dashboard/ is built on them, but they stand on their own.

``facts.json``
    One row per flight scheduled in the last ``FACT_WINDOW_DAYS`` days, with what the dashboard
    needs to count, filter and aggregate: the delay and how it was measured, how often the board
    revised the estimate, how much notice passengers had of a delay, what the board said at fixed
    times before the flight, which aircraft flew it, and so on. Repeated strings are
    stored once per column. Times are whole minutes since ``base`` 00:00 Tehran time, which has no
    daylight saving, so the browser does no time zone arithmetic.
``summary.json``
    Per-day, per-airline and per-month aggregates of the whole archive, the readings log per day
    and the archive's freshness.
``live.json``
    The flights on the board at the last reading and those that left it in the last few hours,
    with every revision of their estimate.

How the delay of a flight is decided is the core of every statistic, so it lives here, with tests,
and not in the browser. See :func:`flight_fact`.
"""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from .flight import Record
from .source import DIRECTIONS
from .store import TEHRAN, Archive, date_key

FACT_WINDOW_DAYS = 90

# A flight is on time if it is less than 15 minutes late, the threshold airlines and regulators use.
ON_TIME_MINUTES = 15

# Flights that left the board this long before the build are still shown on the live board.
LIVE_RECENT = timedelta(hours=3)

# A flight still on the board whose scheduled day is older than this is not live any more: the
# board dropped it without the archive noticing, for example during a long gap between readings.
LIVE_MAX_AGE = timedelta(days=2)

# Readings are scheduled every 10 minutes; a gap longer than this between two counts as a missed one.
READING_INTERVAL = 10
GAP_MINUTES = 15

# How long before the scheduled time the dashboard compares the board with what happened, in minutes.
BOARD_LEADS = (360, 180, 60, 0)

SCHEMA = 1

FACT_COLUMNS = (
    "dir",  # 0 arrival, 1 departure
    "id",  # the board's id
    "sched",  # scheduled time, minutes since base
    "fn",  # flight number (ICAO style)
    "al",  # airline code: the letters of the flight number
    "ap",  # airport (origin of an arrival, destination of a departure)
    "ap2",  # second destination of a departure
    "term",  # terminal
    "status",  # last dispatch status
    "remark",  # last remark
    "state",  # done, live, cancelled, diverted, unresolved
    "final",  # 1 if the delay is final: the flight left the board or has an actual time
    "delay",  # minutes late (negative: early), or null
    "basis",  # how the delay was measured: actual, estimated, status
    "first_delay",  # delay implied by the first state the board showed
    "max_delay",  # largest delay the board ever showed
    "revs",  # how many times the estimate changed
    "notice",  # minutes between the first sign of a delay and the scheduled time (delayed flights)
    "flipped",  # 1 if the flight was first shown on time and later as delayed
    "est_err",  # actual time minus the last estimate shown before it
    "seen",  # first reading that showed the flight, minutes since base
    "gone",  # first reading that no longer showed it, minutes since base, or null
    "changes",  # number of history entries
    "spot",  # gate of a departure, baggage belt of an arrival
    "reg",  # tail number of the aircraft, known from the day after for about 9 in 10 flights
    "type",  # ICAO type code of the aircraft
    *(f"board{lead}" for lead in BOARD_LEADS),  # delay the board showed so many minutes before the
    # scheduled time; null if the flight was not on it yet, had landed or left, or the time is still to come
)

CATEGORICAL = ("fn", "al", "ap", "ap2", "term", "status", "remark", "state", "basis", "spot", "reg", "type")


# --- times ---------------------------------------------------------------------------------------


def local_time(text: str | None) -> datetime | None:
    """A board time or a reading timestamp as naive Tehran local time, or ``None``."""
    if not text:
        return None
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        return None
    if moment.tzinfo is not None:
        moment = moment.astimezone(TEHRAN).replace(tzinfo=None)
    return moment


def minutes_between(start: datetime, end: datetime) -> int:
    return round((end - start).total_seconds() / 60)


def _english(value: Any) -> str | None:
    if isinstance(value, dict):
        return value.get("en") or value.get("fa")
    return value or None


# --- one flight ----------------------------------------------------------------------------------


def airline_code(record: Record) -> str:
    """The airline of a flight as the letters of its ICAO flight number (``IRB9791`` -> ``IRB``).

    Codes are steadier than the board's airline names, whose spelling and case vary.
    """
    match = re.match(r"[A-Z]{2,3}(?=\d)", (record.get("flight_number") or "").upper())
    if match:
        return match.group(0)
    return iata_prefix(record) or "?"


def iata_prefix(record: Record) -> str | None:
    match = re.match(r"([A-Z0-9]{2})\d", (record.get("iata_code") or "").upper())
    return match.group(1) if match else None


def _text(record: Record, *names: str) -> str:
    return " ".join((_english(record.get(name)) or "").lower() for name in names)


def is_cancelled(record: Record) -> bool:
    return "cancel" in _text(record, "dispatch_status", "remark", "flight_status")


def is_diverted(record: Record) -> bool:
    return "divert" in _text(record, "dispatch_status", "remark")


TRACKED = ("estimated", "actual", "dispatch_status", "remark")


def snapshots(record: Record, tracked: Iterable[str] = TRACKED) -> list[tuple[datetime | None, dict[str, Any]]]:
    """Every state of the tracked fields the board showed, oldest first, each with the reading
    that first showed it (the first one at ``first_seen``).

    The record holds the last state and ``history`` holds every change as ``[old, new]``, so the
    earlier states are rebuilt by undoing the changes from the newest back.
    """
    state = {name: record.get(name) for name in tracked}
    states = []
    for entry in reversed(record.get("history") or []):
        states.append((local_time(entry.get("at")), dict(state)))
        for name, change in (entry.get("changes") or {}).items():
            if name in state and isinstance(change, list) and len(change) == 2:
                state[name] = change[0]
    states.append((local_time(record.get("first_seen")), dict(state)))
    states.reverse()
    # Drop states that differ only in fields this module does not track.
    unique = [states[0]]
    for moment, state in states[1:]:
        if state != unique[-1][1]:
            unique.append((moment, state))
    return unique


def _shown_delay(state: dict[str, Any], scheduled: datetime) -> int | None:
    moment = local_time(state.get("actual")) or local_time(state.get("estimated"))
    if moment is None:
        status = (_english(state.get("dispatch_status")) or "").lower()
        return 0 if "on time" in status else None
    return minutes_between(scheduled, moment)


def _looks_delayed(state: dict[str, Any], scheduled: datetime) -> bool:
    shown = _shown_delay(state, scheduled)
    if shown is not None and shown >= ON_TIME_MINUTES:
        return True
    return "delay" in (_english(state.get("dispatch_status")) or "").lower()


def board_said(states: list[tuple[datetime | None, dict[str, Any]]], scheduled: datetime, lead: int) -> int | None:
    """The delay the board showed ``lead`` minutes before the scheduled time, or ``None`` if it did
    not list the flight yet, already had its actual time, or showed neither a time nor "On Time".

    A flight called delayed without a later time counts as just late, ``ON_TIME_MINUTES``.
    """
    current = None
    for moment, state in states:
        if moment is None or minutes_between(moment, scheduled) < lead:
            break
        current = state
    if current is None or current.get("actual"):
        return None
    shown = _shown_delay(current, scheduled)
    if _looks_delayed(current, scheduled):
        return max(shown or 0, ON_TIME_MINUTES)
    return shown


@dataclass
class Fact:
    direction: str
    flight_id: str
    record: Record
    scheduled: datetime
    state: str
    final: bool
    delay: int | None
    basis: str | None
    first_delay: int | None
    max_delay: int | None
    revisions: int
    notice: int | None
    flipped: bool
    estimate_error: int | None
    seen: datetime | None
    gone: datetime | None
    said: tuple[int | None, ...] = (None,) * len(BOARD_LEADS)
    registration: str | None = None
    aircraft_type: str | None = None

    @property
    def airline(self) -> str:
        return airline_code(self.record)

    @property
    def on_time(self) -> bool:
        return self.delay is not None and self.delay < ON_TIME_MINUTES


def flight_fact(direction: str, flight_id: str, record: Record, now: datetime) -> Fact | None:
    """The facts of one flight as of ``now`` (naive Tehran time), or ``None`` without a schedule.

    The delay is the minutes from the scheduled time to, in order of preference:

    1. ``actual``, the time the board says the flight landed or left (basis ``actual``);
    2. the last ``estimated`` time the board showed (basis ``estimated``). Many departures leave
       the board without an actual time, so this is the most common basis for them;
    3. zero, if the board showed neither and calls the flight on time (basis ``status``). This is
       only what the board expects, so it holds while the flight is on the board. A flight that left
       it without any time has no delay: nobody saw whether it was on time.

    The delay is ``final`` once the flight has left the board or has an actual time; until then it
    is the delay the board currently expects. Cancelled and diverted flights have no delay.
    """
    scheduled = local_time(record.get("scheduled"))
    if scheduled is None:
        return None
    gone = local_time(record.get("gone_at"))
    seen = local_time(record.get("first_seen"))
    actual = local_time(record.get("actual"))
    estimated = local_time(record.get("estimated"))

    if is_cancelled(record):
        state = "cancelled"
    elif is_diverted(record):
        state = "diverted"
    elif gone is not None:
        state = "done"
    elif scheduled.date() >= (now - LIVE_MAX_AGE).date():
        state = "live"
    else:
        state = "unresolved"

    delay: int | None = None
    basis: str | None = None
    if state not in ("cancelled", "diverted"):
        if actual is not None:
            delay, basis = minutes_between(scheduled, actual), "actual"
        elif estimated is not None:
            delay, basis = minutes_between(scheduled, estimated), "estimated"
        elif state != "done" and "on time" in (_english(record.get("dispatch_status")) or "").lower():
            delay, basis = 0, "status"
    final = delay is not None and (state == "done" or basis == "actual")

    states = snapshots(record)
    shown = [value for value in (_shown_delay(item, scheduled) for _, item in states) if value is not None]
    first_delay = _shown_delay(states[0][1], scheduled)
    max_delay = max(shown) if shown else None

    revisions = 0
    for previous, current in zip(states, states[1:]):
        if previous[1].get("estimated") != current[1].get("estimated"):
            revisions += 1

    notice = None
    if delay is not None and delay >= ON_TIME_MINUTES:
        for moment, item in states:
            if moment is not None and _looks_delayed(item, scheduled):
                notice = minutes_between(moment, scheduled)
                break

    first_status = (_english(states[0][1].get("dispatch_status")) or "").lower()
    flipped = "on time" in first_status and any(_looks_delayed(item, scheduled) for _, item in states[1:])

    estimate_error = None
    if actual is not None:
        last_estimate = None
        for _, item in states:
            if item.get("actual"):
                break
            if item.get("estimated"):
                last_estimate = local_time(item["estimated"])
        if last_estimate is not None:
            estimate_error = minutes_between(last_estimate, actual)

    return Fact(
        direction=direction,
        flight_id=flight_id,
        record=record,
        scheduled=scheduled,
        state=state,
        final=final,
        delay=delay,
        basis=basis,
        first_delay=first_delay,
        max_delay=max_delay,
        revisions=revisions,
        notice=notice,
        flipped=flipped,
        estimate_error=estimate_error,
        seen=seen,
        gone=gone,
        said=tuple(
            # Not before that moment has come: until then the board can still change.
            board_said(states, scheduled, lead) if now >= scheduled - timedelta(minutes=lead) else None
            for lead in BOARD_LEADS
        ),
    )


def iter_facts(archive: Archive, now: datetime, since: date | None = None) -> Iterable[Fact]:
    from .aircraft import load_aircraft  # imports this module

    for day in archive.days():
        if since is not None and day < since:
            continue
        content = archive.load_day(day)
        aircraft = load_aircraft(archive, day)
        for direction in DIRECTIONS:
            for flight_id, record in content[direction].items():
                fact = flight_fact(direction, flight_id, record, now)
                if fact is not None:
                    flown_by = aircraft.get(direction, {}).get(flight_id) or {}
                    fact.registration = flown_by.get("registration")
                    fact.aircraft_type = flown_by.get("type")
                    yield fact


# --- aggregates ----------------------------------------------------------------------------------


def quantile(values: list[float], q: float) -> float | None:
    """The ``q`` quantile of the values by linear interpolation (the dashboard uses the same rule)."""
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * q
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def _round(value: float | None, digits: int = 1) -> float | None:
    return None if value is None else round(value, digits)


def describe(facts: list[Fact]) -> dict[str, Any]:
    """Counts and delay statistics of a group of flights. Only final delays are counted."""
    delays = [fact.delay for fact in facts if fact.final and fact.delay is not None]
    cancelled = sum(fact.state == "cancelled" for fact in facts)
    operated = len(delays) + cancelled
    return {
        "flights": len(facts),
        "final": len(delays),
        "cancelled": cancelled,
        "diverted": sum(fact.state == "diverted" for fact in facts),
        "median": _round(quantile(delays, 0.5)),
        "mean": _round(sum(delays) / len(delays)) if delays else None,
        "p90": _round(quantile(delays, 0.9)),
        "max": max(delays) if delays else None,
        "on_time": _round(100 * sum(d < ON_TIME_MINUTES for d in delays) / len(delays)) if delays else None,
        "over_60": _round(100 * sum(d >= 60 for d in delays) / len(delays)) if delays else None,
        "cancel_rate": _round(100 * cancelled / operated) if operated else None,
        "basis": dict(Counter(fact.basis for fact in facts if fact.final and fact.basis)),
    }


def _by_direction(facts: list[Fact]) -> dict[str, Any]:
    return {
        "all": describe(facts),
        **{direction: describe([fact for fact in facts if fact.direction == direction]) for direction in DIRECTIONS},
    }


def airline_names(facts: Iterable[Fact]) -> dict[str, dict[str, Any]]:
    """Each airline code with its most common English and Persian names and IATA prefix."""
    names: dict[str, Counter] = defaultdict(Counter)
    persian: dict[str, Counter] = defaultdict(Counter)
    iata: dict[str, Counter] = defaultdict(Counter)
    for fact in facts:
        airline = fact.record.get("airline") or {}
        if isinstance(airline, dict):
            if airline.get("en"):
                names[fact.airline][display_name(airline["en"])] += 1
            if airline.get("fa"):
                persian[fact.airline][airline["fa"]] += 1
        prefix = iata_prefix(fact.record)
        if prefix:
            iata[fact.airline][prefix] += 1
    codes = set(names) | set(iata) | set(persian)
    return {
        code: {
            "name": names[code].most_common(1)[0][0] if names[code] else code,
            "fa": persian[code].most_common(1)[0][0] if persian[code] else None,
            "iata": iata[code].most_common(1)[0][0] if iata[code] else None,
        }
        for code in sorted(codes)
    }


def display_name(name: str) -> str:
    """``IRAN AIRTOUR`` -> ``Iran Airtour``; names already in mixed case are kept."""
    name = " ".join(name.split())
    return name.title() if name.isupper() else name


def readings_summary(archive: Archive) -> dict[str, Any]:
    """Per day: how many times the board was read, the longest gap and the missed readings."""
    days = []
    last = None
    for day in archive.reading_days():
        readings = archive.load_readings(day)
        times = [moment for moment in (local_time(reading.get("at")) for reading in readings) if moment]
        gaps = [minutes_between(a, b) for a, b in zip(times, times[1:])]
        days.append(
            {
                "date": day.isoformat(),
                "readings": len(readings),
                "persian": sum(bool(reading.get("persian")) for reading in readings),
                "max_gap": max(gaps) if gaps else None,
                "gaps": sum(gap > GAP_MINUTES for gap in gaps),
                "missed": sum(max(0, round(gap / READING_INTERVAL) - 1) for gap in gaps if gap > GAP_MINUTES),
                "board_max": max((reading.get("arrivals", 0) + reading.get("departures", 0) for reading in readings), default=0),
                "first": times[0].strftime("%H:%M") if times else None,
                "last": times[-1].strftime("%H:%M") if times else None,
                "gap_list": [
                    [a.strftime("%H:%M"), gap] for a, gap in zip(times, gaps) if gap > GAP_MINUTES
                ],
            }
        )
        if readings:
            last = readings[-1]
    return {"days": days, "last": last}


def build_summary(archive: Archive, facts: list[Fact], now: datetime) -> dict[str, Any]:
    by_day: dict[date, list[Fact]] = defaultdict(list)
    by_month: dict[str, list[Fact]] = defaultdict(list)
    by_airline: dict[str, list[Fact]] = defaultdict(list)
    statuses: Counter = Counter()
    remarks: Counter = Counter()
    for fact in facts:
        by_day[fact.scheduled.date()].append(fact)
        by_month[fact.scheduled.strftime("%Y-%m")].append(fact)
        by_airline[fact.airline].append(fact)
        statuses[(fact.direction, _english(fact.record.get("dispatch_status")) or "(empty)")] += 1
        remarks[(fact.direction, _english(fact.record.get("remark")) or "(empty)")] += 1

    readings = readings_summary(archive)
    days = archive.days()
    return {
        "schema": SCHEMA,
        "generated_at": now.isoformat(timespec="seconds"),
        "on_time_minutes": ON_TIME_MINUTES,
        "archive": {
            "first_day": days[0].isoformat() if days else None,
            "last_day": days[-1].isoformat() if days else None,
            "days": len(days),
            "flights": len(facts),
            "last_reading": readings["last"],
            "started_at": started.isoformat(timespec="seconds") if (started := started_at(archive)) else None,
        },
        "daily": [
            {"date": day.isoformat(), "jalali": date_key(day, "jalali"), **_by_direction(group)}
            for day, group in sorted(by_day.items())
        ],
        "monthly": [{"month": month, **_by_direction(group)} for month, group in sorted(by_month.items())],
        "airlines": [
            {"code": code, **_by_direction(group)} for code, group in sorted(by_airline.items())
        ],
        "airline_names": airline_names(facts),
        "readings": readings["days"],
        "vocabulary": {
            "dispatch_status": [[direction, text, count] for (direction, text), count in statuses.most_common()],
            "remark": [[direction, text, count] for (direction, text), count in remarks.most_common()],
        },
    }


def build_facts(facts: list[Fact], now: datetime) -> dict[str, Any]:
    """The columnar facts of the flights scheduled in the last ``FACT_WINDOW_DAYS`` days."""
    start = (now - timedelta(days=FACT_WINDOW_DAYS)).date()
    base = datetime.combine(start, datetime.min.time())
    window = [fact for fact in facts if fact.scheduled.date() >= start]
    window.sort(key=lambda fact: (fact.scheduled, fact.direction, fact.flight_id))

    tables: dict[str, list[str]] = {name: [] for name in CATEGORICAL}
    index: dict[str, dict[str, int]] = {name: {} for name in CATEGORICAL}

    def cat(name: str, value: Any) -> int | None:
        if value is None or value == "":
            return None
        value = str(value)
        if value not in index[name]:
            index[name][value] = len(tables[name])
            tables[name].append(value)
        return index[name][value]

    def offset(moment: datetime | None) -> int | None:
        return None if moment is None else minutes_between(base, moment)

    rows = []
    for fact in window:
        record = fact.record
        rows.append(
            [
                DIRECTIONS.index(fact.direction),
                int(fact.flight_id) if fact.flight_id.isdigit() else fact.flight_id,
                offset(fact.scheduled),
                cat("fn", record.get("flight_number")),
                cat("al", fact.airline),
                cat("ap", _english(record.get("airport"))),
                cat("ap2", _english(record.get("airport_two"))),
                cat("term", _english(record.get("terminal"))),
                cat("status", _english(record.get("dispatch_status"))),
                cat("remark", _english(record.get("remark"))),
                cat("state", fact.state),
                int(fact.final),
                fact.delay,
                cat("basis", fact.basis),
                fact.first_delay,
                fact.max_delay,
                fact.revisions,
                fact.notice,
                int(fact.flipped),
                fact.estimate_error,
                offset(fact.seen),
                offset(fact.gone),
                len(record.get("history") or []),
                cat("spot", record.get("gate") if fact.direction == "departures" else record.get("belt")),
                cat("reg", fact.registration),
                cat("type", fact.aircraft_type),
                *fact.said,
            ]
        )
    return {
        "schema": SCHEMA,
        "generated_at": now.isoformat(timespec="seconds"),
        "now": offset(now),
        "base": start.isoformat(),
        "base_weekday": start.weekday(),
        "window_days": FACT_WINDOW_DAYS,
        "on_time_minutes": ON_TIME_MINUTES,
        "directions": list(DIRECTIONS),
        "columns": list(FACT_COLUMNS),
        "categories": tables,
        "airlines": airline_names(window),
        "rows": rows,
    }


def build_live(facts: list[Fact], now: datetime) -> dict[str, Any]:
    """The flights on the board, and those that left it within ``LIVE_RECENT``, with every revision."""
    flights = []
    oldest = (now - LIVE_MAX_AGE).date()
    for fact in facts:
        if fact.gone is not None:
            shown = now - fact.gone <= LIVE_RECENT
        else:
            # Live flights, and cancelled or diverted ones still on the board.
            shown = fact.state == "live" or fact.state != "unresolved" and fact.scheduled.date() >= oldest
        if not shown:
            continue
        record = fact.record
        timeline = []
        for moment, state in snapshots(record):
            timeline.append(
                {
                    "at": moment.isoformat(timespec="minutes") if moment else None,
                    "estimated": state.get("estimated"),
                    "actual": state.get("actual"),
                    "status": _english(state.get("dispatch_status")),
                    "remark": _english(state.get("remark")),
                }
            )
        flights.append(
            {
                "dir": fact.direction,
                "id": fact.flight_id,
                "flight_number": record.get("flight_number"),
                "iata_code": record.get("iata_code"),
                "airline": fact.airline,
                "airport": _english(record.get("airport")),
                "airport_two": _english(record.get("airport_two")),
                "terminal": _english(record.get("terminal")),
                "scheduled": record.get("scheduled"),
                "estimated": record.get("estimated"),
                "actual": record.get("actual"),
                "status": _english(record.get("dispatch_status")),
                "remark": _english(record.get("remark")),
                "gate": record.get("gate"),
                "belt": record.get("belt"),
                "check_in": record.get("check_in_text"),
                "check_in_start": record.get("check_in_start"),
                "check_in_end": record.get("check_in_end"),
                "state": fact.state,
                "delay": fact.delay,
                "basis": fact.basis,
                "first_seen": fact.seen.isoformat(timespec="minutes") if fact.seen else None,
                "gone": fact.gone.isoformat(timespec="minutes") if fact.gone else None,
                "timeline": timeline,
            }
        )
    flights.sort(key=lambda flight: (flight["scheduled"] or "", flight["dir"], flight["flight_number"] or ""))
    return {
        "schema": SCHEMA,
        "generated_at": now.isoformat(timespec="seconds"),
        "airlines": airline_names(facts),
        "flights": flights,
    }


# --- the site ------------------------------------------------------------------------------------


def _observations(archive: Archive, days: Iterable[date]) -> Iterable[datetime]:
    """Every reading time recorded in the given day files: first seen, gone, and history entries."""
    for day in days:
        content = archive.load_day(day)
        for direction in DIRECTIONS:
            for record in content[direction].values():
                for key in ("first_seen", "last_seen", "gone_at"):
                    moment = local_time(record.get(key))
                    if moment:
                        yield moment
                for entry in record.get("history") or []:
                    moment = local_time(entry.get("at"))
                    if moment:
                        yield moment


def build_now(archive: Archive) -> datetime:
    """The moment the data describes: the last reading of the board.

    Without a readings log (the archive kept none at first), it is the latest reading recorded in
    the recent day files, and only for an empty archive the current time.
    """
    last = archive.last_reading()
    moment = local_time(last.get("at")) if last else None
    if moment is None:
        moment = max(_observations(archive, archive.days()[-3:]), default=None)
    return moment or datetime.now(TEHRAN).replace(tzinfo=None, microsecond=0)


def started_at(archive: Archive) -> datetime | None:
    """The first reading of the archive: of the readings log, or of the first day file if earlier."""
    candidates = []
    reading_days = archive.reading_days()
    if reading_days:
        readings = archive.load_readings(reading_days[0])
        if readings:
            candidates.append(local_time(readings[0].get("at")))
    candidates.extend(_observations(archive, archive.days()[:1]))
    candidates = [moment for moment in candidates if moment]
    return min(candidates) if candidates else None


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n"


def write_data(archive: Archive, out: Path, now: datetime | None = None) -> list[Path]:
    """Write ``facts.json``, ``summary.json`` and ``live.json`` to ``out``. Returns their paths."""
    now = now or build_now(archive)
    facts = list(iter_facts(archive, now))
    out.mkdir(parents=True, exist_ok=True)
    files = {
        "facts.json": build_facts(facts, now),
        "summary.json": build_summary(archive, facts, now),
        "live.json": build_live(facts, now),
    }
    written = []
    for name, content in files.items():
        path = out / name
        path.write_text(_dump(content), encoding="utf-8", newline="\n")
        written.append(path)
    return written
