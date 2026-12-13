"""Which aircraft flew each flight, from the daily history of the adsb.lol receiver network.

The board does not say which aircraft flies a flight. Aircraft broadcast that themselves: their
ADS-B messages carry the transponder's address (``icao24``) and the flight number as callsign. No
open network has receivers near Tehran, but most flights to and from IKA are heard at the other end
of their route, so a flight is looked up by its callsign anywhere in the world around the time the board
gives for it. Nobody hears the flights to Iraq and Afghanistan either; ``sightings`` sees some of those,
and ``flightradar24`` and ``flightera`` know most of the rest. A flight without any of them gets no
aircraft: nothing here is guessed from a schedule or from the return flight.

adsb.lol publishes everything it heard on a UTC day as one tar file of about 3.5 GB, a few hours
after that day ends. It is read over HTTP without storing it. It starts with about 1 GB of heatmaps,
which are skipped, and then holds one gzipped JSON trace per aircraft (see "Trace JSONs" in
https://github.com/wiedehopf/readsb/blob/dev/README-json.md).

The result is kept apart from the board's day files, under ``aircraft/``, in both calendars::

    {"arrivals": {"27561": {"flight_number": "IRA718", "registration": "EP-IJC", "type": "A332",
                            "icao24": "732543", "tracked_from": ..., "tracked_to": ...,
                            "sources": ["adsb.lol"]}}, "departures": {...}}

``aircraft/sources`` lists the adsb.lol days that were read, one JSON object per line.
"""

from __future__ import annotations

import gzip
import io
import json
import os
import re
import tarfile
import time
import urllib.error
import urllib.request
from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .flight import Record
from .source import DEFAULT_USER_AGENT
from .stats import is_cancelled
from .store import (
    CALENDARS,
    GREGORIAN,
    TEHRAN,
    Archive,
    Day,
    date_key,
    empty_day,
    timestamp,
    write_text,
)

AIRCRAFT = "aircraft"
SOURCES = "sources"
ADSB_LOL = "adsb.lol"

RELEASE_URL = "https://api.github.com/repos/adsblol/globe_history_{year}/releases/tags/{tag}"
RELEASE_TAG = "v{day:%Y.%m.%d}-planes-readsb-{server}-0"

# The staging server's copy is used only when production has none by this many days after the day.
STAGING_AFTER = timedelta(days=2)

# Two positions further apart than this are not joined: the callsign may have changed in between.
MAX_GAP = 3600.0

# How far a tracked leg may be from the flight's time at IKA, in seconds. An arrival is heard before
# it lands and a departure after it leaves, at most one long flight away. The board's time can be
# off, mostly when a flight left the board before its actual time was shown, hence the slack.
MAX_FLIGHT = 14 * 3600.0
SLACK = 3 * 3600.0

Key = tuple[date, str, str]


class AircraftError(Exception):
    """The history of adsb.lol could not be read."""


@dataclass(frozen=True)
class Leg:
    """One aircraft heard with one callsign, from ``start`` to ``end`` (Unix time)."""

    callsign: str
    icao24: str
    registration: str | None
    type: str | None
    start: float
    end: float
    sources: tuple[str, ...] = (ADSB_LOL,)


# --- names -------------------------------------------------------------------------------------


def normal_callsign(text: str | None) -> str:
    """A callsign or flight number without padding: ``IRM076 `` and ``IRM76`` are the same flight."""
    return re.sub(r"^([A-Z]{3})0+(?=\d)", r"\1", (text or "").strip().upper())


def iranian_registration(icao24: str) -> str | None:
    """The registration of an Iranian aircraft from its transponder address, or ``None`` for others.

    Iran numbers its addresses by the three letters after ``EP-``, five bits each (A is 1), so
    ``732543`` is EP-IJC. This names the aircraft that adsb.lol's own database does not know.
    """
    try:
        value = int(icao24, 16) - 0x730000
    except ValueError:
        return None
    letters = (value >> 10, (value >> 5) & 31, value & 31)
    if not 0 <= value < 0x8000 or not all(1 <= letter <= 26 for letter in letters):
        return None
    return "EP-" + "".join(chr(ord("A") + letter - 1) for letter in letters)


# --- reading adsb.lol --------------------------------------------------------------------------


def _request(url: str, headers: dict[str, str] | None = None, timeout: float = 60.0) -> Any:
    agent = os.environ.get("IKA_ARCHIVE_USER_AGENT") or DEFAULT_USER_AGENT
    return urllib.request.urlopen(
        urllib.request.Request(url, headers={"User-Agent": agent, **(headers or {})}), timeout=timeout
    )


def find_release(day: date, today: date) -> dict[str, Any] | None:
    """The adsb.lol release of a UTC day, or ``None`` if it is not published (yet)."""
    servers = ["prod"] + (["staging"] if today - day >= STAGING_AFTER else [])
    # The token only raises GitHub's rate limit, which the shared addresses of Actions runners use up.
    token = os.environ.get("GITHUB_TOKEN")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    for server in servers:
        tag = RELEASE_TAG.format(day=day, server=server)
        try:
            with _request(RELEASE_URL.format(year=day.year, tag=tag), headers) as response:
                release = json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                continue
            raise AircraftError(f"{tag}: HTTP {error.code}") from error
        except (OSError, ValueError) as error:
            raise AircraftError(f"{tag}: {error}") from error
        if release.get("assets"):
            return release
    return None


class RemoteFile(io.RawIOBase):
    """The parts of a split file as one seekable file, read over HTTP.

    A jump ahead starts a new request instead of downloading what is in between, and a connection
    that breaks is resumed where it stopped.
    """

    SKIP = 4 << 20
    RETRIES = 5

    def __init__(self, parts: list[tuple[str, int]], *, open_url: Any = _request, pause: float = 5.0) -> None:
        self.parts = parts
        self.size = sum(size for _, size in parts)
        self.position = 0
        self._open = open_url
        self._pause = pause
        self._response: Any = None
        self._at = 0  # where the open response is
        self._part_end = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        self.position = offset + {io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.size}[whence]
        return self.position

    def readinto(self, buffer: Any) -> int:
        failures = 0
        while self.position < self.size:
            try:
                self._connect()
                data = self._response.read(min(len(buffer), self._part_end - self._at))
                if not data:
                    raise OSError("the connection ended early")
            except AircraftError:
                raise
            except Exception as error:  # http.client raises its own errors next to OSError
                if isinstance(error, urllib.error.HTTPError) and error.code < 500:
                    raise AircraftError(f"download failed: HTTP {error.code}") from error
                self._disconnect()
                failures += 1
                if failures > self.RETRIES:
                    raise AircraftError(f"download failed at byte {self.position:,}: {error}") from error
                time.sleep(self._pause * failures)
                continue
            self._at += len(data)
            self.position = self._at
            buffer[: len(data)] = data
            return len(data)
        return 0

    def _connect(self) -> None:
        if self._response is not None and self._at <= self.position < self._part_end:
            if self.position - self._at <= self.SKIP:
                while self._at < self.position:
                    skipped = self._response.read(self.position - self._at)
                    if not skipped:
                        raise OSError("the connection ended early")
                    self._at += len(skipped)
                return
        self._disconnect()
        start = 0
        for url, size in self.parts:
            if self.position < start + size:
                offset = self.position - start
                self._response = self._open(url, {"Range": f"bytes={offset}-"} if offset else None)
                if offset and self._response.status != 206:
                    raise AircraftError("the server does not resume downloads")
                self._at = self.position
                self._part_end = start + size
                return
            start += size

    def _disconnect(self) -> None:
        if self._response is not None:
            self._response.close()
            self._response = None

    def close(self) -> None:
        self._disconnect()
        super().close()


_FLIGHT = re.compile(rb'"flight":\s*"([^"]*)"')


def read_legs(file: Any, wanted: set[str]) -> tuple[list[Leg], int]:
    """The legs flown under the wanted callsigns in a history tar, and how many traces it held."""
    legs: list[Leg] = []
    traces = 0
    try:
        with tarfile.open(fileobj=file, mode="r:") as tar:
            for member in tar:
                if not member.isfile() or "/trace_full_" not in member.name:
                    continue
                stream = tar.extractfile(member)
                body = stream.read() if stream else b""
                traces += 1
                if body[:2] == b"\x1f\x8b":
                    body = gzip.decompress(body)
                # Parsing every trace takes most of the time, and almost none has a wanted callsign.
                if any(normal_callsign(m.decode("ascii", "replace")) in wanted for m in _FLIGHT.findall(body)):
                    legs += [leg for leg in trace_legs(json.loads(body)) if leg.callsign in wanted]
    except (tarfile.TarError, EOFError, gzip.BadGzipFile, ValueError) as error:
        raise AircraftError(f"the history is damaged or its layout changed: {error}") from error
    if not traces:
        raise AircraftError("the history holds no traces; its layout may have changed")
    return legs, traces


def trace_legs(trace: dict[str, Any]) -> Iterator[Leg]:
    """Split the trace of one aircraft into the legs it flew, one per callsign.

    A trace lists positions, and only some of them carry the callsign, which holds until the next
    one that does or until the aircraft was out of sight for a while.
    """
    icao24 = trace["icao"].lower()
    registration = trace.get("r") or iranian_registration(icao24)
    callsign, start, end = "", 0.0, 0.0

    def leg() -> Leg:
        return Leg(callsign, icao24, registration, trace.get("t") or None, start, end)

    for point in trace["trace"]:
        moment = trace["timestamp"] + point[0]
        details = point[8] if len(point) > 8 and isinstance(point[8], dict) else {}
        heard = normal_callsign(details.get("flight"))
        if callsign and (moment - end > MAX_GAP or (heard and heard != callsign)):
            yield leg()
            callsign = ""
        if heard and not callsign:
            callsign, start = heard, moment
        end = moment
    if callsign:
        yield leg()


# --- matching ----------------------------------------------------------------------------------


def flight_moment(record: Record) -> float | None:
    """When a flight was at IKA (Unix time), by the best time the board gave."""
    for name in ("actual", "estimated", "scheduled"):
        try:
            return datetime.fromisoformat(record[name]).replace(tzinfo=TEHRAN).timestamp()
        except (KeyError, TypeError, ValueError):
            continue
    return None


def distance(direction: str, moment: float, leg: Leg) -> float | None:
    """The time between a flight at IKA and a leg, or ``None`` if they cannot be the same flight."""
    if direction == "arrivals":
        possible = leg.start >= moment - MAX_FLIGHT and leg.end <= moment + SLACK
        return abs(moment - leg.end) if possible else None
    possible = leg.end <= moment + MAX_FLIGHT and leg.start >= moment - SLACK
    return abs(leg.start - moment) if possible else None


def match(flights: dict[Key, Record], legs: Iterable[Leg]) -> dict[Key, Leg]:
    """The aircraft of each flight that was heard.

    Some numbers fly twice a day, so a leg goes to the nearest flight with its number. If two
    aircraft are left for one flight, the nearest one is taken.
    """
    by_number: dict[str, list[tuple[Key, float]]] = defaultdict(list)
    for key, record in flights.items():
        moment = flight_moment(record)
        if moment is not None and record.get("flight_number"):
            by_number[normal_callsign(record["flight_number"])].append((key, moment))

    heard: dict[Key, list[tuple[float, Leg]]] = defaultdict(list)
    for leg in legs:
        near = [
            (gap, key) for key, moment in by_number.get(leg.callsign, [])
            if (gap := distance(key[1], moment, leg)) is not None
        ]  # fmt: skip
        if near:
            gap, key = min(near)
            heard[key].append((gap, leg))

    found = {}
    for key, candidates in heard.items():
        nearest = min(candidates, key=lambda item: item[0])[1]
        same = [leg for _, leg in candidates if leg.icao24 == nearest.icao24]
        found[key] = Leg(
            nearest.callsign,
            nearest.icao24,
            next((leg.registration for leg in same if leg.registration), None),
            next((leg.type for leg in same if leg.type), None),
            min(leg.start for leg in same),
            max(leg.end for leg in same),
            tuple(sorted({source for leg in same for source in leg.sources})),
        )
    return found


# --- files -------------------------------------------------------------------------------------


def aircraft_path(archive: Archive, day: date, calendar: str = GREGORIAN) -> Path:
    return archive.root / AIRCRAFT / calendar / date_key(day, calendar)


def load_aircraft(archive: Archive, day: date) -> Day:
    """The aircraft of a day's flights, keyed like its day file. Flights nobody heard are missing."""
    path = aircraft_path(archive, day)
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else empty_day()


def load_sources(archive: Archive) -> list[dict[str, Any]]:
    path = archive.root / AIRCRAFT / SOURCES
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def _record(flight: Record, leg: Leg) -> Record:
    return {
        "flight_number": flight["flight_number"],
        "registration": leg.registration,
        "type": leg.type,
        "icao24": leg.icao24,
        "tracked_from": timestamp(datetime.fromtimestamp(leg.start, timezone.utc)),
        "tracked_to": timestamp(datetime.fromtimestamp(leg.end, timezone.utc)),
        "sources": list(leg.sources),
    }


def _leg(record: Record) -> Leg:
    start, end = (datetime.fromisoformat(record[name]).timestamp() for name in ("tracked_from", "tracked_to"))
    number = normal_callsign(record["flight_number"])
    return Leg(number, record["icao24"], record["registration"], record["type"], start, end, tuple(record["sources"]))


def _flights_around(archive: Archive, day: date) -> tuple[list[date], dict[Key, Record]]:
    """The flights that can be heard on a UTC day. Tehran is ahead of UTC, and flights run late."""
    days = [day + timedelta(days=offset) for offset in (-1, 0, 1)]
    days = [item for item in days if archive.day_path(item).is_file()]
    flights = {}
    for item in days:
        for direction, entries in archive.load_day(item).items():
            for flight_id, record in entries.items():
                flights[item, direction, flight_id] = record
    return days, flights


def add_legs(archive: Archive, day: date, legs: list[Leg]) -> int:
    """Add the legs heard on a day to the aircraft files. Returns how many flights are new.

    A flight around midnight UTC is heard on two days, so what is stored is matched again together
    with the new legs. That also uses the final times of flights that were still running late.
    """
    days, flights = _flights_around(archive, day)
    stored = {item: load_aircraft(archive, item) for item in days}
    known = [_leg(record) for content in stored.values() for entries in content.values() for record in entries.values()]
    before = len(known)
    found = match(flights, known + legs)
    for item in days:
        content = empty_day()
        for key, flight in flights.items():
            if key[0] == item and key in found:
                content[key[1]][key[2]] = _record(flight, found[key])
        if content != stored[item]:
            text = json.dumps(content, indent=2, ensure_ascii=False) + "\n"
            for calendar in CALENDARS:
                write_text(aircraft_path(archive, item, calendar), text)
    return len(found) - before


def without_aircraft(archive: Archive, day: date) -> dict[Key, Record]:
    """The flights of a day that were not cancelled and that nobody named an aircraft for yet."""
    if not archive.day_path(day).is_file():
        return {}
    known = load_aircraft(archive, day)
    return {
        (day, direction, flight_id): record
        for direction, entries in archive.load_day(day).items()
        for flight_id, record in entries.items()
        if flight_id not in known[direction] and record.get("flight_number") and not is_cancelled(record)
    }


def finished_days(now: datetime, count: int) -> list[date]:
    """The last days in Tehran that are over, oldest first."""
    today = now.astimezone(TEHRAN).date()
    return [today - timedelta(days=offset) for offset in range(count, 0, -1)]


def store(archive: Archive, day: date, legs: list[Leg], source: dict[str, Any]) -> int:
    """Add the legs adsb.lol heard on a UTC day, and note that the day was read."""
    new = add_legs(archive, day, legs)
    sources = [entry for entry in load_sources(archive) if entry["day"] != day.isoformat()]
    sources.append({"day": day.isoformat(), **source})
    sources.sort(key=lambda entry: entry["day"])
    write_text(archive.root / AIRCRAFT / SOURCES, "".join(json.dumps(entry) + "\n" for entry in sources))
    return new


def pending_days(archive: Archive, today: date) -> list[date]:
    """The finished UTC days since the archive starts that were not read yet, oldest first."""
    days = archive.days()
    if not days:
        return []
    done = {entry["day"] for entry in load_sources(archive)}
    span = (days[0] + timedelta(days=offset) for offset in range((today - days[0]).days))
    return [day for day in span if day.isoformat() not in done]


def update(archive: Archive, day: date, today: date) -> str | None:
    """Read one UTC day of adsb.lol. Returns what it found, or ``None`` if it is not published."""
    release = find_release(day, today)
    if release is None:
        return None
    _, flights = _flights_around(archive, day)
    wanted = {normal_callsign(record["flight_number"]) for record in flights.values() if record.get("flight_number")}
    parts = [(asset["browser_download_url"], asset["size"]) for asset in sorted(release["assets"], key=lambda a: a["name"])]
    with io.BufferedReader(RemoteFile(parts), 1 << 20) as file:
        legs, traces = read_legs(file, wanted)
    new = store(archive, day, legs, {"release": release["tag_name"], "traces": traces})
    return f"{release['tag_name']}: {traces:,} aircraft, {len(legs)} legs of our flights, {new} flights newly matched"
