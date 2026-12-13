"""Which aircraft flies a flight right now, from AirLabs, for the routes adsb.lol cannot hear.

Nobody feeds adsb.lol from Iraq or Afghanistan, so its history (see ``aircraft``) misses the flights
to and from there. AirLabs (https://airlabs.co/docs/flights) hears some aircraft near Tehran, but it has
no history, it loses them after a few minutes to the west, and it drops them about 15 minutes after it
last heard them. So it is asked right after the first reading of the board that says a flight took off,
which is nearly always within 10 minutes, and once more if it did not list the flight.

This is a supplement, not full coverage: on the evening of 2026-12-13 it listed 4 of 8 departures, one
of two to Najaf. It listed none of 6 arrivals after they landed, so it is not asked about those.

One query returns every aircraft that Iranian airlines have in the air. A free key allows 1,000 queries
a month. They are spread over the days left in the month, and each day keeps some for the flights only
AirLabs can hear; the rest go to flights of other routes, some of which adsb.lol misses too. With more
than one key, the next one is used when AirLabs refuses the one before it, such as when its month is
used up.

Every query adds a line to ``aircraft/live/{year}/{month}/{day}``, with all flights of the board it saw::

    {"at": "2026-12-13T15:33:02+03:30", "seen": [{"flight_number": "SHI7302", "registration": "EP-FSE",
     "type": "B733", "icao24": "731a65", "at": "2026-12-13T15:32:40+03:30"}]}

The ``aircraft`` command matches them to flights together with what adsb.lol heard.
"""

from __future__ import annotations

import calendar
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from .aircraft import (
    AIRCRAFT,
    Key,
    Leg,
    add_legs,
    iranian_registration,
    normal_callsign,
)
from .source import DEFAULT_USER_AGENT
from .store import (
    GREGORIAN,
    TEHRAN,
    Archive,
    date_key,
    dated_files,
    tehran_day,
    timestamp,
    write_text,
)

LIVE = "live"
AIRLABS = "airlabs"
URL = "https://airlabs.co/api/v9/flights"
FIELDS = "hex,reg_number,flight_icao,aircraft_icao,updated"

# The board's names of the airports whose flights adsb.lol does not hear.
BLIND_SPOTS = {"Najaf", "Baghdad", "Basra", "Erbil", "Sulaymaniyah", "Kabul", "Herat", "Mazar-i-Sharif"}

MONTHLY_LIMIT = 950  # for each key, of 1,000, which leaves some for trying things by hand
RESERVE = 25  # queries of a day that only flights of the blind spots may use

# How long after a flight took off AirLabs may still list it, and how often it is asked.
LISTED = timedelta(minutes=25)
TRIES = 2
# A sighting belongs to a flight if it is at most this much older than its take-off.
BEFORE = timedelta(hours=2)


class AirLabsError(Exception):
    """AirLabs did not answer with a list of flights."""


class KeyRefused(AirLabsError):
    """AirLabs answered, but not to this key: it is used up, expired or unknown."""


def live_path(archive: Archive, day: date) -> Path:
    return archive.root / AIRCRAFT / LIVE / date_key(day, GREGORIAN)


def load_live(archive: Archive, day: date) -> list[dict[str, Any]]:
    path = live_path(archive, day)
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def live_legs(archive: Archive, day: date) -> list[Leg]:
    """What AirLabs saw on a Tehran day. A sighting is a leg of a single moment."""
    legs = []
    for line in load_live(archive, day):
        for seen in line["seen"]:
            at = datetime.fromisoformat(seen["at"]).timestamp()
            number = normal_callsign(seen["flight_number"])
            legs.append(Leg(number, seen["icao24"], seen["registration"], seen["type"], at, at, (AIRLABS,)))
    return legs


def waiting(archive: Archive, now: datetime) -> list[Key]:
    """The flights that just took off and that AirLabs may list but was not seen to."""
    today = tehran_day(now)
    days = [day for day in (today - timedelta(days=1), today) if archive.day_path(day).is_file()]
    asked = [datetime.fromisoformat(line["at"]) for day in days for line in load_live(archive, day)]
    seen = {(leg.callsign, leg.start) for day in days for leg in live_legs(archive, day)}
    found = []
    for day in days:
        for flight_id, record in archive.load_day(day)["departures"].items():
            if not record.get("actual") or not record.get("flight_number"):
                continue
            moment = datetime.fromisoformat(record["actual"]).replace(tzinfo=TEHRAN)
            if not timedelta(0) <= now - moment <= LISTED:
                continue
            number, since = normal_callsign(record["flight_number"]), (moment - BEFORE).timestamp()
            if any(callsign == number and at >= since for callsign, at in seen):
                continue
            if sum(at >= moment for at in asked) < TRIES:
                found.append((day, "departures", flight_id))
    return found


def in_blind_spot(archive: Archive, key: Key) -> bool:
    day, direction, flight_id = key
    airport = archive.load_day(day)[direction][flight_id].get("airport") or {}
    return airport.get("en") in BLIND_SPOTS


def allowance(archive: Archive, now: datetime, limit: int) -> int:
    """How many queries may still be made today if the rest of the month gets as many per day."""
    today = tehran_day(now)
    base = archive.root / AIRCRAFT / LIVE
    month = [day for day in dated_files(base, GREGORIAN) if (day.year, day.month) == (today.year, today.month)]
    used = {day: len(load_live(archive, day)) for day in month}
    used_today = used.pop(today, 0)
    days_left = calendar.monthrange(today.year, today.month)[1] - today.day + 1
    return (limit - sum(used.values())) // days_left - used_today


def fetch(key: str, *, timeout: float = 30.0) -> list[dict[str, Any]]:
    """Every aircraft that Iranian airlines have in the air."""
    query = urllib.parse.urlencode({"api_key": key, "flag": "IR", "_fields": FIELDS})
    agent = os.environ.get("IKA_ARCHIVE_USER_AGENT") or DEFAULT_USER_AGENT
    request = urllib.request.Request(f"{URL}?{query}", headers={"User-Agent": agent})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            answer = json.load(response)
    except urllib.error.HTTPError as error:
        refused = error.code in (401, 402, 403, 429)
        raise (KeyRefused if refused else AirLabsError)(f"HTTP {error.code}") from error
    except (OSError, ValueError) as error:
        raise AirLabsError(str(error)) from error
    flights = answer.get("response") if isinstance(answer, dict) else None
    if not isinstance(flights, list):
        # With HTTP status 200, such as {"error": {"message": "Unknown api_key", "code": "unknown_api_key"}}.
        error = answer.get("error") if isinstance(answer, dict) else None
        if isinstance(error, dict):
            raise KeyRefused(str(error.get("message") or error.get("code")))
        raise AirLabsError("no list of flights")
    return flights


def fetch_with(keys: list[str]) -> list[dict[str, Any]]:
    """The answer to the first key that AirLabs accepts."""
    for number, key in enumerate(keys, 1):
        try:
            return fetch(key)
        except KeyRefused as error:
            print(f"AirLabs refused key {number} of {len(keys)}: {error}", flush=True)
            refusal = error
    raise AirLabsError(f"no key works: {refusal}")


def record_sightings(archive: Archive, answer: list[dict[str, Any]], now: datetime) -> list[dict[str, Any]]:
    """Store what one query saw of the board's flights."""
    today = tehran_day(now)
    board = {
        normal_callsign(record["flight_number"]): record["flight_number"]
        for day in (today - timedelta(days=1), today, today + timedelta(days=1))
        if archive.day_path(day).is_file()
        for entries in archive.load_day(day).values()
        for record in entries.values()
        if record.get("flight_number")
    }
    seen = []
    for item in answer:
        number = board.get(normal_callsign(item.get("flight_icao")))
        if not number or not item.get("hex") or not item.get("updated"):
            continue
        icao24 = item["hex"].lower()
        seen.append({
            "flight_number": number,
            "registration": item.get("reg_number") or iranian_registration(icao24),
            "type": item.get("aircraft_icao") or None,
            "icao24": icao24,
            "at": timestamp(datetime.fromtimestamp(item["updated"], TEHRAN)),
        })  # fmt: skip
    seen.sort(key=lambda entry: entry["flight_number"])
    lines = [*load_live(archive, today), {"at": timestamp(now), "seen": seen}]
    write_text(live_path(archive, today), "".join(json.dumps(line) + "\n" for line in lines))
    return seen


def look(archive: Archive, keys: list[str], now: datetime) -> str:
    """Ask AirLabs if a flight just took off. Returns what happened."""
    flights = waiting(archive, now)
    if not flights:
        return "no flight to look for"
    left = allowance(archive, now, MONTHLY_LIMIT * len(keys))
    if left <= (0 if any(in_blind_spot(archive, key) for key in flights) else RESERVE):
        return f"{len(flights)} flights to look for, but no query to spare ({left} left today)"
    seen = record_sightings(archive, fetch_with(keys), now)
    names = ", ".join(f"{entry['flight_number']} {entry['registration']}" for entry in seen) or "none"
    return f"{len(flights)} flights to look for; seen: {names}; {left - 1} queries left today"


def match_sightings(archive: Archive, today: date, days: int = 4) -> int:
    """Give the flights of the last days the aircraft AirLabs saw. Returns how many flights are new."""
    new = 0
    for offset in range(days - 1, -1, -1):
        day = today - timedelta(days=offset)
        if legs := live_legs(archive, day):
            new += add_legs(archive, day, legs)
    return new
