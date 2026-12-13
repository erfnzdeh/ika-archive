import io
import json
import urllib.error
from datetime import date, datetime

import pytest

from ika_archive import flightera
from ika_archive.aircraft import Leg, iranian_registration, load_aircraft, store
from ika_archive.flightera import (
    FlighteraError,
    ask,
    finished_days,
    flown_leg,
    iranian_address,
    query_dates,
    query_number,
)
from ika_archive.store import TEHRAN, Archive
from ika_archive.verify import verify

DAY = date(2026, 12, 12)


def flight(number, iata, scheduled, actual=None, status="Arrived"):
    return {
        "flight_number": number, "iata_code": iata, "airport": {"en": "Najaf", "fa": ""},
        "dispatch_status": {"en": status, "fa": ""}, "scheduled": f"2026-12-12T{scheduled}:00", "estimated": None,
        "actual": f"2026-12-12T{actual}:00" if actual else None,
        "first_seen": "2026-12-12T00:00:00+03:30", "last_seen": None, "gone_at": None, "history": [],
    }  # fmt: skip


def listed(left, landed, reg="EP-AJJ", origin="ORNI", to="OIIE", **other):
    """A flight as Flightera lists it, with UTC times of 12 December."""
    return {
        "status": "landed", "reg": reg, "model": "A320", "departure_icao": origin, "arrival_icao": to,
        "actual_departure_utc": f"2026-12-12T{left}:00Z", "actual_departure_is_estimated": False,
        "actual_arrival_utc": f"2026-12-12T{landed}:00Z", "actual_arrival_is_estimated": False, **other,
    }  # fmt: skip


RETURN = flight("MRJ4802", "JI4802", "19:00", "19:23")


@pytest.fixture
def archive(tmp_path):
    archive = Archive(tmp_path)
    arrivals = {"1": RETURN, "2": flight("CPN7919", "CPN7919", "17:30", "17:20")}
    departures = {
        "3": flight("MRJ4803", "JI4803", "09:00", "09:16"),
        "4": flight("IRA719", "IR719", "15:00", "15:40"),
        "5": flight("SHI7302", "IS7302", "15:15", status="Cancelled"),
    }
    archive.write_day(DAY, {"arrivals": arrivals, "departures": departures})
    store(archive, DAY, [leg("IRA719", "15:45", "18:00")], {"release": "test", "traces": 1})
    return archive


def leg(number, start, end):
    start, end = (datetime.fromisoformat(f"2026-12-12T{t}+03:30").timestamp() for t in (start, end))
    return Leg(number, "732543", "EP-IJC", "A332", start, end)


@pytest.fixture
def answers(monkeypatch):
    """Flightera's answers by flight number. Numbers it does not know are asked too, and noted."""
    known, asked = {}, []

    def fetch(key, number, day):
        asked.append((number, day))
        answer = known.get(number, [])
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(flightera, "fetch", fetch)
    known["asked"] = asked
    return known


def test_flightera_names_the_flights_nobody_heard(archive, answers):
    answers["JI4802"] = [listed("14:52", "15:54")]
    answers["JI4803"] = [listed("05:45", "07:01", origin="OIIE", to="ORNI")]
    assert ask(archive, "key", DAY) == "2026-12-12: 3 flights without aircraft, 2 of them found"
    aircraft = load_aircraft(archive, DAY)
    assert aircraft["arrivals"]["1"] == {
        "flight_number": "MRJ4802",
        "registration": "EP-AJJ",
        "type": "A320",
        "icao24": "73054a",
        "tracked_from": "2026-12-12T18:22:00+03:30",
        "tracked_to": "2026-12-12T19:24:00+03:30",
        "sources": ["flightera"],
    }
    assert aircraft["departures"]["3"]["registration"] == "EP-AJJ"
    assert aircraft["departures"]["4"]["sources"] == ["adsb.lol"]
    assert {number for number, _ in answers["asked"]} == {"JI4802", "JI4803", "IV7919"}  # not IR719 or IS7302
    assert verify(archive).errors == []

    answers["asked"].clear()
    assert ask(archive, "key", DAY) == "2026-12-12: 1 flights without aircraft, 0 of them found"


def test_what_was_found_is_kept_if_flightera_stops_answering(archive, answers):
    answers["JI4802"] = [listed("14:52", "15:54")]
    answers["JI4803"] = FlighteraError("HTTP 402")
    with pytest.raises(FlighteraError):
        ask(archive, "key", DAY)
    assert load_aircraft(archive, DAY)["arrivals"]["1"]["registration"] == "EP-AJJ"


@pytest.mark.parametrize(
    "other",
    [
        {"status": "unknown"},
        {"status": "sched"},
        {"reg": None},
        {"reg": "N743AV"},
        {"arrival_icao": "OIMM"},
        {"actual_arrival_utc": None},
        {"actual_arrival_is_estimated": True},
        {"actual_departure_is_estimated": True},
        {"actual_departure_utc": "2026-12-12T03:00:00Z", "actual_arrival_utc": "2026-12-12T04:00:00Z"},
        {"actual_departure_utc": "2026-12-12T16:30:00Z"},
    ],
)
def test_only_the_flight_that_landed_names_its_aircraft(other):
    assert flown_leg("arrivals", RETURN, listed("14:52", "15:54"))
    assert flown_leg("arrivals", RETURN, {**listed("14:52", "15:54"), **other}) is None


def test_numbers_and_dates_as_flightera_has_them():
    assert query_number(flight("CPN7919", "CPN7919", "17:30")) == "IV7919"
    assert query_number(flight("VRH6817", "VR6817", "10:30")) == "VRH6817"
    assert query_number(flight("IRM076", "W576", "10:30")) == "W576"
    assert query_number(flight("AXV9201", "AV9201", "10:30")) is None  # Avianca's number
    # Just after midnight in Tehran, a flight from Najaf left on the day before.
    assert query_dates("arrivals", flight("IRA5328", "IR5328", "00:15")) == [date(2026, 12, 11)]
    assert query_dates("arrivals", flight("IRM076", "W576", "08:15")) == [DAY, date(2026, 12, 11)]
    assert query_dates("departures", flight("IRA5329", "IR5329", "00:15")) == [DAY]


def test_addresses_of_iranian_aircraft():
    assert iranian_address("EP-IJC") == "732543"
    assert iranian_registration(iranian_address("EP-AJJ")) == "EP-AJJ"
    assert iranian_address("C5-SUA") is iranian_address(None) is None


def test_finished_days():
    assert finished_days(datetime(2026, 12, 13, 0, 10, tzinfo=TEHRAN)) == [date(2026, 12, 11), DAY]


def test_fetch(monkeypatch):
    monkeypatch.setattr(flightera.time, "sleep", lambda seconds: None)
    codes, requests = [], []

    def urlopen(request, timeout):
        requests.append(request)
        code = codes.pop(0)
        if code != 200:
            raise urllib.error.HTTPError(request.full_url, code, "", None, None)
        return io.BytesIO(json.dumps([{"flnr": "JI4802"}]).encode())

    monkeypatch.setattr(flightera.urllib.request, "urlopen", urlopen)
    codes[:] = [429, 200]
    assert flightera.fetch("secret", "JI4802", DAY) == [{"flnr": "JI4802"}]
    assert requests[0].full_url.endswith("?flnr=JI4802&date=2026-12-12")
    codes[:] = [404]
    assert flightera.fetch("secret", "JI4802", DAY) == []
    for refusal in ([402], [403], [429, 429, 429]):
        codes[:] = refusal
        with pytest.raises(FlighteraError):
            flightera.fetch("secret", "JI4802", DAY)
