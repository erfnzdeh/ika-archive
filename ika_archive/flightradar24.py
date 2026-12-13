"""Which aircraft flew the flights adsb.lol did not hear, from Flightradar24's flight history.

Flightradar24 has receivers near Tehran and Najaf, so it hears most flights of the board, also those of
Caspian and Sepehran to Najaf that no other source names. Its website reads the recent flights of a flight
number from ``flight/list.json``, about a week back, and that address answers plain requests without a key.
Everything it returned agreed with the other sources: 61 of 61 flights of 9 to 13 December 2026.

It is asked the day after, only for flights that still have no aircraft, one number at a time and slowly.
If it refuses, the lookup stops; nothing here works around that. Its official API
(https://fr24api.flightradar24.com/) is the paid alternative.

Only flights that Flightradar24 tracked are used: they carry the callsign the aircraft broadcast and an
actual departure. Planned flights, which only name a type, are not.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable
from datetime import date
from typing import Any

from .aircraft import SLACK, Key, Leg, add_legs, distance, flight_moment, normal_callsign, without_aircraft
from .flight import Record
from .source import DEFAULT_USER_AGENT
from .store import Archive

FLIGHTRADAR24 = "flightradar24"
URL = "https://api.flightradar24.com/common/v1/flight/list.json"
IKA = "IKA"

DAYS = 3  # how many finished days are asked about
LIMIT = 60  # flights per answer, which is more than a week of a number that flies twice a day
PAUSE = 3.0  # seconds between queries

# Airlines that Flightradar24 lists under another code than the board's `iata_code`. Ava's AV is left out,
# since it is Avianca's code too.
CODES = {"CPN": "IV", "IZG": "ZO", "AXV": None}


class Flightradar24Error(Exception):
    """Flightradar24 did not answer with a list of flights."""


def query_numbers(record: Record) -> list[str]:
    """The flight numbers Flightradar24 may know a flight by. Some airlines only have their ICAO number."""
    number = normal_callsign(record.get("flight_number"))
    if number[:3] in CODES:
        code = CODES[number[:3]]
        iata = code + number[3:] if code else ""
    else:
        iata = re.sub(r"^([A-Z0-9]{2})0+(?=\d)", r"\1", record.get("iata_code") or "")
    return list(dict.fromkeys(item for item in (iata, number) if item))


def fetch(number: str, *, timeout: float = 30.0) -> list[dict[str, Any]]:
    """The recent flights with a number, newest first. Empty if Flightradar24 knows none."""
    time.sleep(PAUSE)
    query = urllib.parse.urlencode({"query": number, "fetchBy": "flight", "page": 1, "limit": LIMIT})
    agent = os.environ.get("IKA_ARCHIVE_USER_AGENT") or DEFAULT_USER_AGENT
    request = urllib.request.Request(f"{URL}?{query}", headers={"User-Agent": agent})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)["result"]["response"]["data"] or []
    except urllib.error.HTTPError as error:
        raise Flightradar24Error(f"HTTP {error.code}") from error
    except (OSError, ValueError) as error:
        raise Flightradar24Error(str(error)) from error
    except (KeyError, TypeError) as error:
        raise Flightradar24Error("no list of flights") from error


def _airport(flight: dict[str, Any], end: str) -> str | None:
    return (((flight.get("airport") or {}).get(end) or {}).get("code") or {}).get("iata")


def flown_leg(direction: str, record: Record, flight: dict[str, Any]) -> tuple[float, Leg] | None:
    """The leg of a flight of the board as Flightradar24 tracked it, and how far off its time at IKA is.

    ``None`` if it is another flight, or if it was not tracked.
    """
    arrival = direction == "arrivals"
    callsign = normal_callsign(flight["identification"].get("callsign"))
    aircraft, real = flight.get("aircraft") or {}, flight["time"]["real"]
    icao24, start = (aircraft.get("hex") or "").lower(), real.get("departure")
    moment = flight_moment(record)
    if callsign != normal_callsign(record["flight_number"]) or not icao24 or not start or moment is None:
        return None
    if _airport(flight, "destination" if arrival else "origin") not in (IKA, None):
        return None
    # Without an arrival, it was lost on the way. Then it is known from its departure only.
    end = real.get("arrival") or start
    leg = Leg(
        callsign,
        icao24,
        aircraft.get("registration") or None,
        (aircraft.get("model") or {}).get("code") or None,
        float(start),
        float(end),
        (FLIGHTRADAR24,),
    )
    gap = distance(direction, moment, leg)
    if gap is None or (real.get("arrival") or not arrival) and gap > SLACK:
        return None
    return gap, leg


def ask(archive: Archive, days: Iterable[date]) -> str:
    """Look up the flights of some days that have no aircraft. Returns what happened.

    What was found is stored even if Flightradar24 stops answering on the way.
    """
    missing = {key: record for day in days for key, record in without_aircraft(archive, day).items()}
    answers: dict[str, list[dict[str, Any]]] = {}
    legs: dict[Key, Leg] = {}
    new = 0
    try:
        for key, record in missing.items():
            for number in query_numbers(record):
                if number not in answers:
                    answers[number] = fetch(number)
                found = [flown_leg(key[1], record, flight) for flight in answers[number]]
                if near := [item for item in found if item]:
                    legs[key] = min(near, key=lambda item: item[0])[1]
                    break
    finally:
        for day in sorted({key[0] for key in legs}):
            new += add_legs(archive, day, [leg for key, leg in legs.items() if key[0] == day])
    return f"{len(missing)} flights without aircraft, {new} of them found with {len(answers)} queries"
