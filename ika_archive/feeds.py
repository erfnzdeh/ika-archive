"""RSS feeds of what happened to flights, computed from the history in the day files.

A flight changes about six times on the board, and most of those changes are routine, so a feed of
everything would be a few hundred items a day that nobody reads. There are three kinds of feed:

``feed.xml``, ``feeds/airlines/{code}.xml``, ``feeds/airports/{slug}.xml``
    Disruptions only: delays, earlier times, reschedulings, cancellations and diversions.
``feeds/listed.xml``
    Every flight once, when it first appears on the board. The airport lists a day's flights in the
    evening before, so this feed gets about 65 items a day, most of them within an hour or two.
``feeds/flights/{flight number}.xml``
    One flight number, for somebody who is on it or meeting it: the disruptions plus its milestones
    (listed on the board, check-in open, boarding, departed or landed) and gate changes.

``feeds/index.json`` lists them all.

Feed readers remember an item by its ``guid`` and show it once, so an item must never change its
mind. Every event is therefore decided only from what the board had shown up to that reading, never
from what came later, and everything an item says is taken from that reading. Its ``guid`` is the
flight and the time of that reading. Rebuilding the feeds always gives the same items.

A flight that leaves the board makes no item: that happens to every flight, up to an hour after it
departed or landed, and a gap between readings looks the same.
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from email.utils import format_datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from .flight import Record
from .stats import (
    ON_TIME_MINUTES,
    airline_code,
    airline_names,
    build_now,
    display_name,
    is_cancelled,
    is_diverted,
    iter_facts,
    local_time,
    minutes_between,
    snapshots,
)
from .store import TEHRAN, Archive

SITE_URL = "https://airpor.ir"

# An item is made when the expected time moves this far from the one last announced. It is the
# threshold for a late flight, and it keeps the board's 5 and 10 minute revisions out.
NOTABLE_MINUTES = ON_TIME_MINUTES

# How far back a feed goes. Readers poll at least daily, and a weekly flight still has items.
MAX_AGE = timedelta(days=14)
MAX_ITEMS = 200

TRACKED = (
    "flight_number", "iata_code", "airline", "airport", "terminal",
    "scheduled", "estimated", "actual", "dispatch_status", "remark", "flight_status", "gate",
)  # fmt: skip

# Remarks that make an item. The others (Check-in Gate, Ready to Depart, Ready to Land, Passport
# Inspection, Customs Inspection) last 10 to 30 minutes, and are over before a reader that polls
# every half hour gets a reading that is itself up to 10 minutes old.
MILESTONES = {"check-in now": "check-in", "boarding": "boarding"}
MILESTONE_TEXT = {"check-in": "Check-in is open", "boarding": "The flight is boarding"}

DISRUPTIONS = frozenset(
    {"delayed", "early", "back-on-time", "rescheduled", "cancelled", "reinstated", "diverted"}
)  # fmt: skip

ATOM = "http://www.w3.org/2005/Atom"
ET.register_namespace("atom", ATOM)


@dataclass(frozen=True)
class Event:
    """Something that happened to a flight, as of the reading ``at`` that first showed it."""

    kind: str
    at: datetime
    scheduled: datetime
    expected: datetime | None  # the actual time of a flight that departed or landed; None if unknown
    previous: datetime | None = None  # the time announced before, when this event changes it
    previous_gate: str | None = None
    milestone: str | None = None  # a milestone first shown by the same reading, when it is not the event
    state: dict[str, Any] = field(default_factory=dict)  # the TRACKED fields at that reading


@dataclass(frozen=True)
class Item:
    """An event with the flight it happened to, described as the board did at that reading."""

    event: Event
    direction: str
    flight_id: str

    @property
    def flight_number(self) -> str:
        return flight_key(self.event.state)

    @property
    def ticket_code(self) -> str:
        """The code on a passenger's ticket: ``IR718``, where the board's flight number is ``IRA718``."""
        return (self.event.state.get("iata_code") or self.flight_number).upper()

    @property
    def airline(self) -> str:
        return airline_code(self.event.state)

    @property
    def airline_name(self) -> str:
        return display_name((self.event.state.get("airline") or {}).get("en") or self.airline)

    @property
    def airport(self) -> str:
        return airport_name(self.event.state)


def flight_key(record: Record) -> str:
    return (record.get("flight_number") or record.get("iata_code") or "").upper()


def airport_name(record: Record) -> str:
    return (record.get("airport") or {}).get("en") or "unknown airport"


# --- the events of one flight --------------------------------------------------------------------


def _board_time(text: str | None, scheduled: datetime) -> datetime | None:
    """An estimated or actual time, with the board's date mistake undone.

    When a flight just after midnight is delayed, the board sometimes gives the new time the date
    of the day before (03:40 on the 12th becomes 06:00 on the 11th) and calls the flight early. It
    corrects this later. No flight is half a day early, so such a time is moved a day on.
    """
    moment = local_time(text)
    if moment is not None and scheduled - moment > timedelta(hours=12):
        moment += timedelta(days=1)
    return moment


def _lower(value: Any) -> str:
    return ((value or {}).get("en") or "").lower() if isinstance(value, dict) else ""


def flight_events(direction: str, record: Record) -> list[Event]:
    """What happened to a flight, oldest first, with at most one event for each reading.

    When a reading shows several changes the most important one is the event, in the order of the
    code below, which goes from the least to the most important.
    """
    events: list[Event] = []
    announced: datetime | None = None  # the time the events so far told the reader
    said_delayed = False  # an event called the flight delayed without a new time
    stopped = ""  # cancelled or diverted
    passed: set[str] = set()
    last_scheduled: datetime | None = None
    last_gate: str | None = None

    for at, state in snapshots(record, TRACKED):
        scheduled = local_time(state["scheduled"])
        if at is None or scheduled is None:
            continue
        first = announced is None
        if announced is None:
            announced = scheduled
        status = _lower(state["dispatch_status"])
        estimated = _board_time(state["estimated"], scheduled)
        actual = _board_time(state["actual"], scheduled)
        gate = state["gate"]
        now_stopped = "cancelled" if is_cancelled(state) else "diverted" if is_diverted(state) else ""
        details: dict[str, Any] = {"expected": estimated or scheduled}
        kind = "listed" if first else None

        milestone = MILESTONES.get(_lower(state["remark"]))
        if milestone in passed or now_stopped:
            milestone = None
        if milestone:
            passed.add(milestone)
            kind = milestone

        # A gate that goes blank and comes back as it was is not a change.
        if gate and last_gate and gate != last_gate:
            kind = "gate"
            details["previous_gate"] = last_gate
        last_gate = gate or last_gate

        if "delay" in status and estimated is None:
            details["expected"] = None
            if not said_delayed and announced == scheduled:
                kind = "delayed"
                said_delayed = True
        elif abs(minutes_between(announced, details["expected"])) >= NOTABLE_MINUTES:
            late = minutes_between(scheduled, details["expected"])
            if late >= NOTABLE_MINUTES:
                kind = "delayed"
            elif late <= -NOTABLE_MINUTES:
                kind = "early"
            elif scheduled != last_scheduled:
                kind = "rescheduled"
            else:
                kind = "back-on-time"
            details["previous"] = announced
            announced = details["expected"]
        last_scheduled = scheduled

        if now_stopped:
            # Nothing that a cancelled flight still shows matters, such as a time or a gate.
            kind = now_stopped if now_stopped != stopped else None
        elif stopped:
            kind = "reinstated"
            announced = details["expected"] or scheduled
        stopped = now_stopped

        over = not stopped and (actual is not None or status in ("departed", "arrived"))
        if over:
            kind = "departed" if direction == "departures" else "landed"
            details["expected"] = actual
            milestone = None

        if kind:
            if milestone and milestone != kind:
                details["milestone"] = milestone
            events.append(Event(kind=kind, at=at, scheduled=scheduled, state=state, **details))
        if over:
            break
    return events


# --- text ----------------------------------------------------------------------------------------


def _length(minutes: int) -> str:
    hours, rest = divmod(abs(minutes), 60)
    return " ".join(part for part in (f"{hours}h" if hours else "", f"{rest}m" if rest or not hours else "") if part)


def _day(moment: datetime) -> str:
    return f"{moment:%a} {moment.day} {moment:%b}"


def _clock(moment: datetime, reference: datetime) -> str:
    """A time, with its day unless that is the day of ``reference``."""
    return f"{moment:%H:%M}" if moment.date() == reference.date() else f"{_day(moment)} {moment:%H:%M}"


def _lateness(event: Event) -> str:
    """``, 45m late``, or nothing for a flight that is on time."""
    late = minutes_between(event.scheduled, event.expected) if event.expected else 0
    if abs(late) < NOTABLE_MINUTES:
        return ""
    return f", {_length(late)} {'late' if late > 0 else 'early'}"


def flight_name(number: str, ticket_code: str | None) -> str:
    """Both codes of a flight, ``IRA718 (IR718)``, or the one if they are the same."""
    return f"{number} ({ticket_code})" if ticket_code and ticket_code != number else number


def title(item: Item) -> str:
    event = item.event
    way = "from" if item.direction == "arrivals" else "to"
    route = f"{flight_name(item.flight_number, item.ticket_code)} {way} {item.airport}"
    # A bare time means the day the item is published, so a notice about tomorrow names the day.
    expected = _clock(event.expected, event.at) if event.expected else None
    late = minutes_between(event.scheduled, event.expected) if event.expected else 0
    if event.kind == "delayed":
        return f"{route} delayed {_length(late)}, now {expected}" if expected else f"{route} delayed, no new time yet"
    if event.kind == "early":
        return f"{route} moved {_length(late)} earlier, now {expected}"
    if event.kind == "back-on-time":
        return f"{route} back on schedule, {expected}"
    if event.kind == "rescheduled":
        return f"{route} rescheduled to {expected}, was {_clock(event.previous or event.scheduled, event.at)}"
    if event.kind in ("cancelled", "diverted"):
        return f"{route} {event.kind}, was due {_clock(event.scheduled, event.at)}"
    if event.kind == "reinstated":
        return f"{route} no longer cancelled or diverted" + (f", now {expected}" if expected else "")
    if event.kind == "gate":
        return f"{route} moved to gate {event.state['gate']}"
    if event.kind == "check-in":
        return f"{route}: check-in open"
    if event.kind == "boarding":
        return f"{route}: boarding"
    if event.kind in ("departed", "landed"):
        return f"{route} {event.kind}" + (f" {expected}{_lateness(event)}" if expected else "")
    return f"{route} scheduled for {_clock(event.scheduled, event.at)}"


def description(item: Item) -> str:
    """The details behind the title, in plain sentences."""
    event = item.event
    terminal = (event.state.get("terminal") or {}).get("en")
    gate = event.state.get("gate")
    codes = f"{item.airline_name} {item.ticket_code}"
    parts = [codes + (f", terminal {terminal}" if terminal else "") + (f", gate {gate}" if gate else "")]
    verb = "arrive" if item.direction == "arrivals" else "depart"
    parts.append(f"Scheduled to {verb} {_day(event.scheduled)} {event.scheduled:%H:%M}")
    if event.kind in ("departed", "landed"):
        if event.expected:
            parts.append(f"{event.kind.capitalize()} {_clock(event.expected, event.scheduled)}{_lateness(event)}")
    elif event.kind not in ("cancelled", "diverted") and event.expected and event.expected != event.scheduled:
        parts.append(f"Now expected {_clock(event.expected, event.scheduled)}{_lateness(event)}")
    if event.previous and event.previous != event.scheduled:
        parts.append(f"Previously announced for {_clock(event.previous, event.scheduled)}")
    if event.previous_gate:
        parts.append(f"The gate was {event.previous_gate}")
    if event.milestone:
        parts.append(MILESTONE_TEXT[event.milestone])
    parts.append(f"Seen on the board at {event.at:%H:%M} Tehran time")
    return ". ".join(parts) + "."


# --- the files -----------------------------------------------------------------------------------


def slug(text: str) -> str:
    """A name as a file name: ``Mazar-i-Sharif`` -> ``mazar-i-sharif``."""
    return re.sub(r"[^\w]+", "-", text.lower()).strip("-") or "unknown"


def _xml_text(text: str) -> str:
    """Text without the control characters that XML does not allow."""
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]", "", text)


def item_link(item: Item, site: str) -> str:
    """The flight's page on the dashboard, with an address of its own for each item.

    Some readers take items with the same link for the same item, and some drop what follows the
    ``#``. The query makes the address unique before it; the site ignores the query.
    """
    unique = f"{item.direction}-{item.flight_id}-{item.event.at:%Y%m%dT%H%M%S}"
    return f"{site}/?item={quote(unique)}#flights?fn={quote(slug(item.flight_number).upper())}"


def _rss_date(moment: datetime) -> str:
    return format_datetime(moment.replace(tzinfo=TEHRAN))


def render(name: str, about: str, path: str, link: str, items: Iterable[Item], now: datetime, site: str) -> str:
    """An RSS 2.0 document with the newest items first."""
    rss = ET.Element("rss", {"version": "2.0"})
    channel = ET.SubElement(rss, "channel")

    def add(parent: ET.Element, tag: str, text: str, **attributes: str) -> None:
        ET.SubElement(parent, tag, attributes).text = _xml_text(text)

    add(channel, "title", name)
    add(channel, "link", link)
    add(channel, "description", about)
    add(channel, "language", "en")
    add(channel, "lastBuildDate", _rss_date(now))
    add(channel, "ttl", "10")
    ET.SubElement(
        channel, f"{{{ATOM}}}link", {"href": f"{site}/{path}", "rel": "self", "type": "application/rss+xml"}
    )  # fmt: skip
    recent = [item for item in items if item.event.at >= now - MAX_AGE]
    recent.sort(key=lambda item: (item.event.at, item.direction, item.flight_id), reverse=True)
    for item in recent[:MAX_ITEMS]:
        node = ET.SubElement(channel, "item")
        add(node, "title", title(item))
        add(node, "link", item_link(item, site))
        add(node, "description", description(item))
        for category in (item.event.kind, item.direction, item.airline_name, item.airport):
            add(node, "category", category)
        add(node, "pubDate", _rss_date(item.event.at))
        add(node, "guid", f"{item.direction}/{item.flight_id}/{item.event.at.isoformat()}", isPermaLink="false")
    ET.indent(rss)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(rss, encoding="unicode") + "\n"


def write_feeds(archive: Archive, out: Path, now: datetime | None = None, site: str = SITE_URL) -> list[Path]:
    """Write ``feed.xml`` and ``feeds/`` to ``out``. Returns their paths.

    Every flight number, airline and airport in the archive keeps its feed, empty if it has no
    recent items, so the address somebody subscribed to does not stop working out of season.
    """
    now = now or build_now(archive)
    facts = list(iter_facts(archive, now))
    names = {code: entry["name"] or code for code, entry in airline_names(facts).items()}

    disruptions: list[Item] = []
    listed: list[Item] = []
    flights: dict[str, list[Item]] = defaultdict(list)
    airlines: dict[str, list[Item]] = defaultdict(list)
    airports: dict[str, list[Item]] = defaultdict(list)
    airport_names: dict[str, Counter[str]] = defaultdict(Counter)
    ticket_codes: dict[str, str] = {}
    for fact in facts:
        for number, event in enumerate(flight_events(fact.direction, fact.record)):
            item = Item(event, fact.direction, fact.flight_id)
            if not item.flight_number:
                continue
            # The first event is always the flight's first reading. Its kind is not "listed" if the
            # flight appeared already delayed or cancelled, and then the item says that instead.
            if number == 0:
                listed.append(item)
            key = slug(item.flight_number).upper()
            flights[key].append(item)
            ticket_codes[key] = item.ticket_code
            airport_names[slug(item.airport)][item.airport] += 1
            # Looking a list up makes its feed, also for a flight with no disruptions.
            groups = [disruptions, airlines[slug(item.airline).upper()], airports[slug(item.airport)]]
            if event.kind in DISRUPTIONS:
                for group in groups:
                    group.append(item)

    written: list[Path] = []
    index: dict[str, list[dict[str, str]]] = {"flights": [], "airlines": [], "airports": []}

    def write(path: str, name: str, about: str, link: str, items: list[Item]) -> None:
        target = out / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(render(name, about, path, link, items, now, site), encoding="utf-8", newline="\n")
        written.append(target)

    what = "Delays, cancellations and time changes"
    source = "from the airport's public flight board, read about every 10 minutes. Not affiliated with the airport."
    write(
        "feed.xml",
        "IKA flight disruptions",
        f"{what} at Imam Khomeini International Airport (IKA), Tehran, {source}",
        f"{site}/",
        disruptions,
    )
    write(
        "feeds/listed.xml",
        "IKA newly listed flights",
        f"Every flight when it first appears on the board of Imam Khomeini International Airport (IKA), Tehran, {source}",
        f"{site}/#live",
        listed,
    )
    for key, items in sorted(airlines.items()):
        path, name = f"feeds/airlines/{key}.xml", names.get(key, key)
        about = f"{what} of {name} flights at Tehran Imam Khomeini Airport (IKA), {source}"
        write(path, f"{name} at IKA: disruptions", about, f"{site}/#airlines", items)
        index["airlines"].append({"key": key, "name": name, "path": path})
    for key, items in sorted(airports.items()):
        path, name = f"feeds/airports/{key}.xml", airport_names[key].most_common(1)[0][0]
        about = f"{what} of flights between Tehran Imam Khomeini Airport (IKA) and {name}, {source}"
        write(path, f"IKA and {name}: disruptions", about, f"{site}/#routes", items)
        index["airports"].append({"key": key, "name": name, "path": path})
    for key, items in sorted(flights.items()):
        path = f"feeds/flights/{key}.xml"
        name = flight_name(key, ticket_codes[key])
        about = f"Every step of flight {name} at Tehran Imam Khomeini Airport (IKA), {source}"
        write(path, f"Flight {name} at IKA", about, f"{site}/#flights?fn={key}", items)
        index["flights"].append({"key": key, "code": ticket_codes[key], "path": path})

    target = out / "feeds" / "index.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n"
    )
    written.append(target)
    return written
