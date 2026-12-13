"""Which aircraft flew the flights nobody else heard, from Flightera.

Flightera (https://www.flightera.net/en/data/docs) keeps the aircraft and the actual times of past flights,
also for some to and from Iraq and Afghanistan, which adsb.lol cannot hear (see ``aircraft``). It knows
those of Iran Air, Meraj, Mahan and, on some days, Qeshm. It does not know Caspian's, and lists Sepehran's
mostly without an aircraft. Where it names an aircraft it was right: all 34 flights of 9 to 13 December
2026 that adsb.lol had heard too, and 13 to or from Najaf and Kabul that were compared by hand with
Flightradar24.

It is asked the day after, for the flights that still have no aircraft, one query each. A free key allows
1,000 credits a month, one query a second and 7 days of history. A query costs one credit, or none if
Flightera does not know the flight.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from typing import Any

from .aircraft import SLACK, Leg, add_legs, flight_moment, load_aircraft, normal_callsign
from .flight import Record
from .source import DEFAULT_USER_AGENT
from .stats import is_cancelled
from .store import TEHRAN, Archive

FLIGHTERA = "flightera"
URL = "https://www.flightera.net/dapi/v1/flight/info"
IKA = "OIIE"

DAYS = 2  # how many finished days are asked about, so a flight gets another chance the day after
PAUSE = 1.2  # seconds between queries
TRIES = 3

# Airlines that Flightera lists under another code than the board's `iata_code`. Ava's AV is left out: it
# is Avianca's code too, and Flightera only knows Avianca's flights.
CODES = {"CPN": "IV", "VRH": "VRH", "AXV": None}


class FlighteraError(Exception):
    """Flightera did not answer, or not to this key."""


def query_number(record: Record) -> str | None:
    """The flight number Flightera knows a flight by."""
    number = normal_callsign(record.get("flight_number"))
    if number[:3] in CODES:
        code = CODES[number[:3]]
        return code + number[3:] if code else None
    return record.get("iata_code") or None


def query_dates(direction: str, record: Record) -> list[date]:
    """The dates a flight may have left on, the likeliest first. Flightera goes by the day of departure."""
    scheduled = datetime.fromisoformat(record["scheduled"])
    if direction == "departures":
        return [scheduled.date()]
    return list(dict.fromkeys((scheduled - timedelta(hours=hours)).date() for hours in (2, 10)))


def fetch(key: str, number: str, day: date, *, timeout: float = 30.0) -> list[dict[str, Any]]:
    """The flights with a number that left on a day. Empty if Flightera knows none."""
    query = urllib.parse.urlencode({"flnr": number, "date": day.isoformat()})
    agent = os.environ.get("IKA_ARCHIVE_USER_AGENT") or DEFAULT_USER_AGENT
    request = urllib.request.Request(f"{URL}?{query}", headers={"X-Api-Key": key, "User-Agent": agent})
    for attempt in range(1, TRIES + 1):
        time.sleep(PAUSE * attempt)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                answer = json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return []
            if error.code == 429 and attempt < TRIES:
                continue
            raise FlighteraError(f"HTTP {error.code}") from error
        except (OSError, ValueError) as error:
            raise FlighteraError(str(error)) from error
        if not isinstance(answer, list):
            raise FlighteraError("no list of flights")
        return answer
    raise AssertionError("unreachable")


def iranian_address(registration: str | None) -> str | None:
    """The transponder address of an Iranian aircraft: the reverse of ``iranian_registration``."""
    if not re.fullmatch(r"EP-[A-Z]{3}", registration or ""):
        return None
    first, second, third = (ord(letter) - ord("A") + 1 for letter in registration[3:])
    return f"{0x730000 + (first << 10) + (second << 5) + third:06x}"


def flown_leg(direction: str, record: Record, flight: dict[str, Any]) -> Leg | None:
    """The leg of a flight of the board as Flightera lists it, or ``None`` if it is not that flight.

    Only a flight that landed, with times that were not estimated, names the aircraft that flew it.
    Flightera gives no transponder address, so this works for Iranian aircraft only.
    """
    side = "arrival" if direction == "arrivals" else "departure"
    icao24 = iranian_address(flight.get("reg"))
    if flight.get("status") != "landed" or flight.get(f"{side}_icao") != IKA or not icao24:
        return None
    moments = {}
    for name in ("departure", "arrival"):
        text = flight.get(f"actual_{name}_utc")
        if not text or flight.get(f"actual_{name}_is_estimated"):
            return None
        moments[name] = datetime.fromisoformat(text).replace(tzinfo=timezone.utc).timestamp()
    moment = flight_moment(record)
    if moment is None or abs(moments[side] - moment) > SLACK or moments["departure"] > moments["arrival"]:
        return None
    return Leg(
        normal_callsign(record["flight_number"]),
        icao24,
        flight["reg"],
        flight.get("model") or None,
        moments["departure"],
        moments["arrival"],
        (FLIGHTERA,),
    )


def ask(archive: Archive, key: str, day: date) -> str:
    """Look up the flights of a day that have no aircraft. Returns what happened.

    What was found is stored even if Flightera stops answering on the way, such as when the credits run out.
    """
    flights = archive.load_day(day) if archive.day_path(day).is_file() else {}
    known = load_aircraft(archive, day)
    answers: dict[tuple[str, date], list[dict[str, Any]]] = {}
    legs: list[Leg] = []
    asked = 0
    try:
        for direction, entries in flights.items():
            for flight_id, record in entries.items():
                number = query_number(record)
                if flight_id in known[direction] or is_cancelled(record) or not number or not record.get("scheduled"):
                    continue
                asked += 1
                for departed in query_dates(direction, record):
                    if (number, departed) not in answers:
                        answers[number, departed] = fetch(key, number, departed)
                    found = [flown_leg(direction, record, flight) for flight in answers[number, departed]]
                    if leg := next(filter(None, found), None):
                        legs.append(leg)
                        break
    finally:
        new = add_legs(archive, day, legs) if legs else 0
    return f"{day}: {asked} flights without aircraft, {new} of them found"


def finished_days(now: datetime) -> list[date]:
    today = now.astimezone(TEHRAN).date()
    return [today - timedelta(days=offset) for offset in range(DAYS, 0, -1)]
