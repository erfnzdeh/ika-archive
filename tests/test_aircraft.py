import csv
import gzip
import io
import json
import tarfile
from datetime import date, datetime

import pytest

from ika_archive import aircraft
from ika_archive.aircraft import (
    AircraftError,
    Leg,
    RemoteFile,
    aircraft_path,
    iranian_registration,
    load_aircraft,
    load_sources,
    match,
    normal_callsign,
    pending_days,
    read_legs,
    store,
    trace_legs,
)  # fmt: skip
from ika_archive.build import artifacts
from ika_archive.store import TEHRAN, Archive
from ika_archive.verify import verify

DAY = date(2026, 12, 12)


def unix(text):
    return datetime.fromisoformat(f"2026-12-{text}").replace(tzinfo=TEHRAN).timestamp()


def leg(callsign, start, end, icao24="732543", registration="EP-IJC", type="A332"):
    return Leg(callsign, icao24, registration, type, unix(start), unix(end))


def flight(number, scheduled, actual=None):
    return {
        "flight_number": number, "scheduled": f"2026-12-{scheduled}:00", "estimated": None,
        "actual": f"2026-12-{actual}:00" if actual else None,
        "first_seen": "2026-12-12T00:00:00+03:30", "last_seen": None, "gone_at": None, "history": [],
    }  # fmt: skip


def make_archive(root, day=DAY, arrivals=None, departures=None):
    archive = Archive(root)
    archive.write_day(day, {"arrivals": arrivals or {}, "departures": departures or {}})
    return archive


def trace(icao24, points, **names):
    """A readsb trace. A point is (Tehran time, callsign or None)."""
    start = unix(points[0][0])
    rows = [
        [unix(at) - start, 40.0, 29.0, 35000, 450, 90, 0, 0, {"flight": f"{callsign:<8}"} if callsign else None]
        for at, callsign in points
    ]
    return {"icao": icao24, "timestamp": start, "trace": rows, **names}


def history(*traces):
    """A day of adsb.lol: heatmaps first, then one gzipped trace per aircraft."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as tar:
        files = {"./heatmap/00.bin.ttf": b"\0" * 5000}
        files |= {f"./traces/00/trace_full_{t['icao']}.json": gzip.compress(json.dumps(t).encode()) for t in traces}
        for name, body in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(body)
            tar.addfile(info, io.BytesIO(body))
    return buffer.getvalue()


# --- names -------------------------------------------------------------------------------------


# Addresses and registrations as adsb.lol's own database pairs them.
@pytest.mark.parametrize(
    "icao24, registration",
    [("732543", "EP-IJC"), ("73348d", "EP-MDM"), ("736838", "EP-ZAX"), ("735048", "EP-TBH"), ("731a32", "EP-FQR")],
)
def test_iranian_addresses_spell_the_registration(icao24, registration):
    assert iranian_registration(icao24) == registration


@pytest.mark.parametrize("icao24", ["70c0ff", "738000", "730000", "72ffff", "73341f", "~12345", ""])
def test_other_addresses_have_no_iranian_registration(icao24):
    assert iranian_registration(icao24) is None


def test_callsigns_ignore_padding():
    assert normal_callsign("IRM076  ") == normal_callsign("IRM76") == "IRM76"
    assert normal_callsign(None) == ""


# --- traces ------------------------------------------------------------------------------------


def test_a_trace_is_split_by_callsign_and_by_silence():
    points = [
        ("12T10:00", None), ("12T10:05", "IRA719"), ("12T10:30", None), ("12T11:00", "IRA718"), ("12T11:20", None),
        ("12T20:00", None), ("12T20:05", "IRA718"),
    ]  # fmt: skip
    assert list(trace_legs(trace("732543", points, r="EP-IJC", t="A332"))) == [
        leg("IRA719", "12T10:05", "12T10:30"),
        leg("IRA718", "12T11:00", "12T11:20"),
        leg("IRA718", "12T20:05", "12T20:05"),
    ]


def test_read_legs_keeps_the_wanted_callsigns():
    body = history(
        trace("733494", [("12T10:00", "IRB9790"), ("12T10:10", None)]),
        trace("4b1234", [("12T10:00", "THY1"), ("12T10:10", None)], r="TC-XXX", t="A321"),
    )
    legs, traces = read_legs(io.BytesIO(body), {"IRB9790"})
    assert traces == 2
    # adsb.lol does not know this aircraft, so its registration comes from its address.
    assert legs == [leg("IRB9790", "12T10:00", "12T10:10", "733494", "EP-MDT", None)]


@pytest.mark.parametrize("body", [history(), b"not a tar" * 200, history(trace("733494", [("12T10:00", "X")]))[:6000]])
def test_a_damaged_history_is_an_error(body):
    with pytest.raises(AircraftError):
        read_legs(io.BytesIO(body), {"IRB9790"})


# --- matching ----------------------------------------------------------------------------------


def test_arrivals_are_heard_before_and_departures_after():
    key = (DAY, "arrivals", "1")
    flights = {key: flight("IRA718", "12T14:35", "12T17:53")}
    assert match(flights, [leg("IRA718", "12T15:29", "12T16:20")])[key].registration == "EP-IJC"
    assert match(flights, [leg("IRA718", "12T22:00", "12T23:00")]) == {}
    assert match(flights, [leg("IRA718", "11T15:29", "11T16:20")]) == {}

    key = (DAY, "departures", "2")
    flights = {key: flight("IRA719", "12T06:30", "12T08:41")}
    assert match(flights, [leg("IRA719", "12T10:49", "12T11:30")])[key].registration == "EP-IJC"
    assert match(flights, [leg("IRA719", "12T02:00", "12T03:00")]) == {}


def test_a_number_that_flies_twice_a_day_is_matched_by_time():
    first, second = (DAY, "arrivals", "1"), (DAY, "arrivals", "2")
    flights = {first: flight("IRA5328", "12T00:15", "12T05:29"), second: flight("IRA5328", "12T12:45", "12T12:53")}
    late = leg("IRA5328", "12T11:50", "12T12:10", "732544", "EP-IJD")
    assert match(flights, [late]) == {second: late}
    early = leg("IRA5328", "12T04:00", "12T04:40")
    assert match(flights, [late, early]) == {first: early, second: late}


def test_the_nearest_aircraft_wins_and_its_legs_are_joined():
    key = (DAY, "arrivals", "1")
    flights = {key: flight("IRA718", "12T14:35", "12T17:53")}
    other = leg("IRA718", "12T06:00", "12T07:00", "732544", "EP-IJD")
    legs = [leg("IRA718", "12T14:30", "12T15:00"), other, leg("IRA718", "12T16:30", "12T17:00")]
    assert match(flights, legs) == {key: leg("IRA718", "12T14:30", "12T17:00")}


# --- files -------------------------------------------------------------------------------------


def test_store_writes_both_calendars_and_adds_to_what_is_known(tmp_path):
    archive = make_archive(
        tmp_path,
        arrivals={"1": flight("IRA718", "12T14:35", "12T17:53")},
        departures={"2": flight("IRA769", "12T20:30", "12T20:59"), "3": flight("CPN7900", "12T17:00", "12T17:12")},
    )
    heard = [leg("IRA718", "12T15:29", "12T16:20"), leg("IRA769", "12T23:05", "13T00:10")]
    assert store(archive, DAY, heard, {"release": "a", "traces": 5}) == 2
    assert load_aircraft(archive, DAY)["arrivals"]["1"] == {
        "flight_number": "IRA718", "registration": "EP-IJC", "type": "A332", "icao24": "732543",
        "tracked_from": "2026-12-12T15:29:00+03:30", "tracked_to": "2026-12-12T16:20:00+03:30",
        "sources": ["adsb.lol"],
    }  # fmt: skip
    assert "3" not in load_aircraft(archive, DAY)["departures"]
    assert aircraft_path(archive, DAY).read_text() == (tmp_path / "aircraft/jalali/1405/09/21").read_text()

    # The same flight heard on the next UTC day: its track grows and nothing is lost.
    assert store(archive, date(2026, 12, 13), [leg("IRA769", "13T00:40", "13T01:00")], {"release": "b", "traces": 6}) == 0
    content = load_aircraft(archive, DAY)
    assert content["departures"]["2"]["tracked_to"] == "2026-12-13T01:00:00+03:30" and "1" in content["arrivals"]
    assert [entry["day"] for entry in load_sources(archive)] == ["2026-12-12", "2026-12-13"]
    assert verify(archive).errors == []


def test_verify_notices_aircraft_of_unknown_flights(tmp_path):
    archive = make_archive(tmp_path, arrivals={"1": flight("IRA718", "12T14:35", "12T17:53")})
    store(archive, DAY, [leg("IRA718", "12T15:29", "12T16:20")], {"release": "a", "traces": 5})
    archive.write_day(DAY, {"arrivals": {}, "departures": {}})
    report = verify(archive)
    assert any("not a flight of that day" in warning for warning in report.warnings)
    assert report.errors == []  # an error would keep poll.yml from storing the board


def test_pending_days_are_the_finished_days_not_read_yet(tmp_path):
    archive = make_archive(tmp_path)
    archive.write_day(date(2026, 12, 14), {"arrivals": {}, "departures": {}})
    store(archive, date(2026, 12, 13), [], {"release": "a", "traces": 5})
    assert pending_days(archive, date(2026, 12, 15)) == [DAY, date(2026, 12, 14)]
    assert pending_days(Archive(tmp_path / "empty"), date(2026, 12, 15)) == []


def test_aircraft_csv_names_the_aircraft_and_its_sources(tmp_path):
    archive = make_archive(tmp_path, arrivals={"1": flight("IRA718", "12T14:35", "12T17:53")})
    store(archive, DAY, [leg("IRA718", "12T15:29", "12T16:20")], {"release": "a", "traces": 5})
    artifacts(archive, tmp_path / "out")
    (row,) = csv.DictReader((tmp_path / "out/aircraft.csv").open())
    assert (row["direction"], row["id"], row["date"], row["flight_number"]) == ("arrivals", "1", "2026-12-12", "IRA718")
    assert (row["registration"], row["aircraft_type"], row["icao24"]) == ("EP-IJC", "A332", "732543")
    assert row["sources"] == "adsb.lol"
    # flights.csv only has what the board says.
    assert "EP-IJC" not in (tmp_path / "out/flights.csv").read_text()


# --- download ----------------------------------------------------------------------------------


class Server:
    """Serves the parts of a file and breaks every connection after ``breaks_after`` bytes."""

    def __init__(self, parts, breaks_after=None):
        self.parts, self.breaks_after, self.sent, self.requests = parts, breaks_after, 0, []

    def __call__(self, url, headers=None):
        offset = int((headers or {}).get("Range", "bytes=0-")[6:-1])
        self.requests.append((url, offset))
        server, body = self, io.BytesIO(self.parts[url][offset:][: self.breaks_after])

        class Response:
            status = 206 if offset else 200

            def read(self, size):
                data = body.read(size)
                server.sent += len(data)
                return data

            def close(self):
                pass

        return Response()


def remote(server):
    return RemoteFile([(url, len(body)) for url, body in server.parts.items()], open_url=server, pause=0)


def test_a_split_file_survives_broken_connections():
    body = bytes(range(256)) * 40
    server = Server({"a": body[:6000], "b": body[6000:]}, breaks_after=2500)
    assert io.BufferedReader(remote(server), 1000).read() == body
    assert server.requests == [("a", 0), ("a", 2500), ("a", 5000), ("b", 0), ("b", 2500)]


def test_the_heatmaps_are_not_downloaded(monkeypatch):
    monkeypatch.setattr(RemoteFile, "SKIP", 100)
    body = history(trace("733494", [("12T10:00", "IRB9790"), ("12T10:10", None)]))
    server = Server({"a": body})
    legs, _ = read_legs(io.BufferedReader(remote(server), 512), {"IRB9790"})
    assert len(legs) == 1
    assert server.sent < len(body) - 4000


def test_a_server_that_stays_down_is_an_error():
    def down(url, headers=None):
        raise OSError("no route")

    with pytest.raises(AircraftError):
        RemoteFile([("a", 10)], open_url=down, pause=0).read(5)


def test_a_day_that_is_not_published_is_left_for_later(tmp_path, monkeypatch):
    monkeypatch.setattr(aircraft, "find_release", lambda day, today: None)
    archive = make_archive(tmp_path)
    assert aircraft.update(archive, DAY, DAY) is None
    assert load_sources(archive) == []
