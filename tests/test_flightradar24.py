import io
import json
import urllib.error
from datetime import date, datetime

import pytest

from ika_archive import flightradar24
from ika_archive.aircraft import Leg, load_aircraft, store
from ika_archive.flightradar24 import Flightradar24Error, ask, flown_leg, query_numbers
from ika_archive.store import Archive
from ika_archive.verify import verify

DAY = date(2026, 12, 12)


def moment(text):
    return int(datetime.fromisoformat(f"2026-12-12T{text}:00+03:30").timestamp())


def flight(number, iata, scheduled, actual=None, status="Arrived"):
    return {
        "flight_number": number, "iata_code": iata, "airport": {"en": "Najaf", "fa": ""},
        "dispatch_status": {"en": status, "fa": ""}, "scheduled": f"2026-12-12T{scheduled}:00", "estimated": None,
        "actual": f"2026-12-12T{actual}:00" if actual else None,
        "first_seen": "2026-12-12T00:00:00+03:30", "last_seen": None, "gone_at": None, "history": [],
    }  # fmt: skip


def listed(callsign, left, landed, origin="NJF", to="IKA", reg="EP-DOA", icao24="7321E1"):
    """A flight as Flightradar24 lists it, with times in Tehran."""
    return {
        "identification": {"number": {"default": "IV7919"}, "callsign": callsign},
        "aircraft": {"registration": reg, "hex": icao24, "model": {"code": "B735"}},
        "airport": {
            "origin": {"code": {"iata": origin}} if origin else None,
            "destination": {"code": {"iata": to}} if to else None,
        },
        "time": {"real": {"departure": left and moment(left), "arrival": landed and moment(landed)}},
    }


PLANNED = {
    "identification": {"number": {"default": "IV7919"}, "callsign": None},
    "aircraft": {"model": {"code": "B735"}},
    "airport": {"origin": None, "destination": None},
    "time": {"real": {"departure": None, "arrival": None}},
}
RETURN = flight("CPN7919", "CPN7919", "17:30", "17:09")
OUT = flight("MRJ4803", "JI4803", "09:00", "09:16")


@pytest.fixture
def archive(tmp_path):
    archive = Archive(tmp_path)
    departures = {
        "2": OUT,
        "3": flight("IRA719", "IR719", "15:00", "15:40"),
        "4": flight("SHI7302", "IS7302", "15:15", status="Cancelled"),
    }
    archive.write_day(DAY, {"arrivals": {"1": RETURN}, "departures": departures})
    heard = Leg("IRA719", "732543", "EP-IJC", "A332", moment("15:45"), moment("18:00"))
    store(archive, DAY, [heard], {"release": "test", "traces": 1})
    return archive


@pytest.fixture
def answers(monkeypatch):
    """Flightradar24's answers by flight number, and the numbers it was asked about."""
    known, asked = {}, []

    def fetch(number):
        asked.append(number)
        if isinstance(answer := known.get(number, []), Exception):
            raise answer
        return answer

    monkeypatch.setattr(flightradar24, "fetch", fetch)
    known["asked"] = asked
    return known


def test_flightradar24_names_the_flights_nobody_heard(archive, answers):
    answers["IV7919"] = [PLANNED, listed("CPN7919", "16:08", "17:09")]
    answers["MRJ4803"] = [listed("MRJ4803", "09:14", "10:31", "IKA", "NJF", "EP-AJJ", "73054A")]
    assert ask(archive, [DAY]) == "2 flights without aircraft, 2 of them found with 3 queries"
    assert answers["asked"] == ["IV7919", "JI4803", "MRJ4803"]  # not IRA719, which was heard, or SHI7302
    aircraft = load_aircraft(archive, DAY)
    assert aircraft["arrivals"]["1"] == {
        "flight_number": "CPN7919",
        "registration": "EP-DOA",
        "type": "B735",
        "icao24": "7321e1",
        "tracked_from": "2026-12-12T16:08:00+03:30",
        "tracked_to": "2026-12-12T17:09:00+03:30",
        "sources": ["flightradar24"],
    }
    assert aircraft["departures"]["2"]["registration"] == "EP-AJJ"
    assert aircraft["departures"]["3"]["sources"] == ["adsb.lol"]
    assert verify(archive).errors == []


def test_what_was_found_is_kept_if_flightradar24_stops_answering(archive, answers):
    answers["IV7919"] = [listed("CPN7919", "16:08", "17:09")]
    answers["MRJ4803"] = Flightradar24Error("HTTP 403")
    with pytest.raises(Flightradar24Error):
        ask(archive, [DAY])
    # The days are gone through in order, arrivals first.
    assert list(load_aircraft(archive, DAY)["arrivals"]) == ["1"]


@pytest.mark.parametrize(
    "other",
    [
        PLANNED,
        listed("CPN7919", None, None),
        listed("AVA9201", "16:08", "17:09"),
        listed("CPN7919", "16:08", "17:09", icao24=None),
        listed("CPN7919", "16:08", "17:09", to="MHD"),
        listed("CPN7919", "08:00", "09:00"),  # the same number, earlier that day
        listed("CPN7919", "17:30", "18:30", origin="IKA", to="NJF"),
    ],
)
def test_only_the_tracked_flight_names_its_aircraft(other):
    assert flown_leg("arrivals", RETURN, listed("CPN7919", "16:08", "17:09"))
    assert flown_leg("arrivals", RETURN, other) is None


def test_a_flight_lost_on_the_way_is_known_from_its_departure():
    _, leg = flown_leg("arrivals", RETURN, listed("CPN7919", "16:08", None, to=None))
    assert leg.start == leg.end == moment("16:08")


def test_numbers_as_flightradar24_has_them():
    assert query_numbers(flight("CPN7919", "CPN7919", "17:30")) == ["IV7919", "CPN7919"]
    assert query_numbers(flight("IZG3020", "ZV3020", "17:30")) == ["ZO3020", "IZG3020"]
    assert query_numbers(flight("IRM098", "W5098", "17:30")) == ["W598", "IRM98"]
    assert query_numbers(flight("AXV9201", "AV9201", "17:30")) == ["AXV9201"]  # AV is Avianca's
    assert query_numbers(flight("MEH4180", "MEH4180", "17:30")) == ["MEH4180"]


def test_fetch(monkeypatch):
    monkeypatch.setattr(flightradar24.time, "sleep", lambda seconds: None)
    body = {"result": {"response": {"data": [PLANNED]}}}
    requests = []

    def urlopen(request, timeout):
        requests.append(request)
        if isinstance(body, int):
            raise urllib.error.HTTPError(request.full_url, body, "", None, None)
        return io.BytesIO(json.dumps(body).encode())

    monkeypatch.setattr(flightradar24.urllib.request, "urlopen", urlopen)
    assert flightradar24.fetch("IV7919") == [PLANNED]
    assert "query=IV7919&fetchBy=flight" in requests[0].full_url
    assert "Chrome" not in requests[0].get_header("User-agent")
    body = {"result": {"response": {"data": None}}}
    assert flightradar24.fetch("IV7919") == []
    for body in ({"errors": {}}, 403, 429):  # noqa: B007 (urlopen reads it)
        with pytest.raises(Flightradar24Error):
            flightradar24.fetch("IV7919")
