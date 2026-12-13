import io
import json
import urllib.error
from datetime import date, datetime, timedelta

import pytest

from ika_archive import sightings
from ika_archive.aircraft import Leg, load_aircraft, store
from ika_archive.sightings import (
    allowance,
    live_path,
    load_live,
    look,
    match_sightings,
    record_sightings,
    waiting,
)
from ika_archive.store import TEHRAN, Archive
from ika_archive.verify import verify

DAY = date(2026, 12, 12)


def at(text):
    return datetime.fromisoformat(f"2026-12-12T{text}").replace(tzinfo=TEHRAN)


def flight(number, airport, scheduled, actual=None, status="On Time"):
    return {
        "flight_number": number, "airport": {"en": airport, "fa": ""}, "dispatch_status": {"en": status, "fa": ""},
        "scheduled": f"2026-12-12T{scheduled}:00", "estimated": None,
        "actual": f"2026-12-12T{actual}:00" if actual else None,
        "first_seen": "2026-12-12T00:00:00+03:30", "last_seen": None, "gone_at": None, "history": [],
    }  # fmt: skip


def heard(number, moment, icao24="731A65", registration="EP-FSE"):
    """An aircraft as AirLabs lists it."""
    return {
        "hex": icao24, "reg_number": registration, "flight_icao": number, "aircraft_icao": "B733",
        "updated": int(at(moment).timestamp()),
    }  # fmt: skip


@pytest.fixture
def archive(tmp_path):
    archive = Archive(tmp_path)
    departures = {
        "1": flight("SHI7302", "Najaf", "15:00", "15:21"),
        "2": flight("IRA719", "Istanbul", "15:00", "15:40"),
        "3": flight("CPN7900", "Najaf", "15:15"),
    }
    archive.write_day(DAY, {"arrivals": {"4": flight("CPN7919", "Najaf", "17:30", "17:20")}, "departures": departures})
    return archive


def numbers(archive, moment):
    flights = archive.load_day(DAY)
    return [flights[direction][flight_id]["flight_number"] for _, direction, flight_id in waiting(archive, at(moment))]


def test_flights_that_just_took_off_are_looked_for(archive):
    assert numbers(archive, "15:20") == []
    assert numbers(archive, "15:30") == ["SHI7302"]  # CPN7900 did not leave
    assert numbers(archive, "15:43") == ["SHI7302", "IRA719"]
    assert numbers(archive, "15:50") == ["IRA719"]  # AirLabs no longer lists SHI7302
    assert numbers(archive, "17:25") == []  # CPN7919 landed; AirLabs does not list arrivals by then


def test_a_flight_that_was_seen_is_not_looked_for_again(archive):
    seen = record_sightings(archive, [heard("SHI7302", "15:29"), heard("THY1", "15:29"), {"hex": "731A00"}], at("15:30"))
    assert seen == [{
        "flight_number": "SHI7302", "registration": "EP-FSE", "type": "B733", "icao24": "731a65",
        "at": "2026-12-12T15:29:00+03:30",
    }]  # fmt: skip
    assert numbers(archive, "15:40") == ["IRA719"]


def test_an_old_sighting_is_of_an_earlier_flight_with_that_number(archive):
    record_sightings(archive, [heard("SHI7302", "08:00")], at("08:01"))
    assert numbers(archive, "15:30") == ["SHI7302"]


def test_a_flight_that_is_not_listed_is_looked_for_twice(archive, monkeypatch):
    asked = []
    monkeypatch.setattr(sightings, "fetch", lambda key: asked.append(key) or [])
    assert look(archive, ["k"], at("12:00")) == "no flight to look for" and not asked
    for moment in ("15:22", "15:32", "15:38"):
        look(archive, ["k"], at(moment))
    assert len(asked) == len(load_live(archive, DAY)) == 2


def test_the_last_queries_of_a_day_are_for_the_blind_spots(archive, monkeypatch):
    asked = []
    monkeypatch.setattr(sightings, "fetch", lambda key: asked.append(key) or [])
    monkeypatch.setattr(sightings, "MONTHLY_LIMIT", 20 * sightings.RESERVE)  # 20 days are left
    assert "no query to spare" in look(archive, ["k"], at("15:50")) and not asked  # only IRA719 waits
    look(archive, ["k"], at("15:43"))  # SHI7302, to Najaf, waits too
    assert len(asked) == 1
    monkeypatch.setattr(sightings, "MONTHLY_LIMIT", 0)
    assert "no query to spare" in look(archive, ["k"], at("15:45")) and len(asked) == 1


def test_the_queries_left_are_spread_over_the_month(archive):
    assert allowance(archive, at("00:10"), limit=1000) == 50  # 20 days left
    record_sightings(archive, [], at("15:30"))
    assert allowance(archive, at("15:40"), limit=1000) == 49
    # What one day did not use goes to the days after it: 999 queries for 19 days.
    assert allowance(archive, at("15:40") + timedelta(days=1), limit=1000) == 52
    assert allowance(archive, at("15:40") + timedelta(days=20), limit=1000) == 1000 // 31


def test_sightings_name_the_aircraft_next_to_what_adsb_lol_heard(archive):
    record_sightings(archive, [heard("SHI7302", "15:29"), heard("IRA719", "15:29", "732543", "EP-IJC")], at("15:30"))
    assert match_sightings(archive, DAY) == 2
    assert match_sightings(archive, DAY) == 0
    track = Leg("IRA719", "732543", "EP-IJC", "A332", at("16:30").timestamp(), at("18:00").timestamp())
    store(archive, DAY, [track], {"release": "a", "traces": 5})
    departures = load_aircraft(archive, DAY)["departures"]
    assert departures["1"]["registration"] == "EP-FSE" and departures["1"]["sources"] == ["airlabs"]
    assert departures["2"]["sources"] == ["adsb.lol", "airlabs"]
    assert departures["2"]["tracked_to"] == "2026-12-12T18:00:00+03:30"
    assert "3" not in departures
    assert verify(archive).errors == []


def test_verify_notices_a_damaged_live_file(archive):
    record_sightings(archive, [heard("SHI7302", "15:29")], at("15:30"))
    with live_path(archive, DAY).open("a") as file:
        file.write("{broken\n")
    assert any("aircraft/live/2026/12/12" in error for error in verify(archive).errors)


def answers(monkeypatch, by_key):
    """AirLabs, answering each key with its own body. Returns the keys it was asked with."""
    asked = []

    def urlopen(request, timeout):
        key = request.full_url.split("api_key=")[1].split("&")[0]
        asked.append(key)
        if isinstance(by_key[key], Exception):
            raise by_key[key]
        return io.BytesIO(json.dumps(by_key[key]).encode())

    monkeypatch.setattr(sightings.urllib.request, "urlopen", urlopen)
    return asked


USED_UP = {"error": {"message": "Month limit exceeded", "code": "month_limit_exceeded"}}


def test_the_second_key_takes_over_when_the_first_is_refused(archive, monkeypatch, capsys):
    asked = answers(monkeypatch, {"first": USED_UP, "second": {"response": [heard("SHI7302", "15:29")]}})
    assert "SHI7302 EP-FSE" in look(archive, ["first", "second"], at("15:30"))
    assert asked == ["first", "second"]
    printed = capsys.readouterr().out
    assert "refused key 1 of 2: Month limit" in printed and "first" not in printed


def test_the_second_key_is_left_alone_while_the_first_works(archive, monkeypatch):
    asked = answers(monkeypatch, {"first": {"response": []}, "second": USED_UP})
    look(archive, ["first", "second"], at("15:30"))
    assert asked == ["first"]


def test_an_error_does_not_show_the_keys(archive, monkeypatch):
    refused = urllib.error.HTTPError("https://airlabs.co/?api_key=second", 429, "Too Many Requests", None, None)
    answers(monkeypatch, {"first": USED_UP, "second": refused})
    with pytest.raises(sightings.AirLabsError) as error:
        look(archive, ["first", "second"], at("15:30"))
    assert str(error.value) == "no key works: HTTP 429"
    assert load_live(archive, DAY) == []


def test_a_network_failure_does_not_use_the_second_key(archive, monkeypatch):
    asked = answers(monkeypatch, {"first": OSError("no route"), "second": {"response": []}})
    with pytest.raises(sightings.AirLabsError):
        look(archive, ["first", "second"], at("15:30"))
    assert asked == ["first"]
