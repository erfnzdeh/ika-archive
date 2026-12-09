import json
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from ika_archive.build import aggregate, artifacts, changes_csv, flights_csv
from ika_archive.flight import make_record
from ika_archive.source import LayoutError, js_to_json, parse_response, parse_script
from ika_archive.store import Archive, date_key, observe, parse_key
from ika_archive.verify import verify

FIXTURES = Path(__file__).parent / "fixtures"


def board(lang):
    return parse_response((FIXTURES / f"board_{lang}.json").read_text(encoding="utf-8"))


def at(hour, minute=0):
    # 2026-12-09 in Tehran (UTC+03:30).
    return datetime(2026, 12, 9, hour, minute, tzinfo=timezone.utc)


# --- source ------------------------------------------------------------------------------------


def test_js_to_json_handles_the_board_syntax():
    literal = "{ a: 'it\\'s', b: [ { c: \"x\", d: 12, }, ], e: null, f: true, }"
    assert json.loads(js_to_json(literal)) == {"a": "it's", "b": [{"c": "x", "d": 12}], "e": None, "f": True}


def test_js_to_json_keeps_braces_and_commas_inside_strings():
    assert json.loads(js_to_json("{ a: '{x, ]}', }")) == {"a": "{x, ]}"}


def test_parse_real_boards():
    en, fa = board("en"), board("fa")
    assert len(en["arrivals"]) == 23 and len(en["departures"]) == 12
    assert {row["id"] for row in en["arrivals"]} == {row["id"] for row in fa["arrivals"]}
    first = en["arrivals"][0]
    assert first["id"] == "27561" and first["airline"] == "IRAN AIRTOUR"


def test_empty_board_is_not_an_error():
    script = "<script>\n window.flightsJSON = { \r\narrivals: [\n],\ndepartures: [\n]\r\n }\n</script>"
    assert parse_script(script) == {"arrivals": [], "departures": []}


@pytest.mark.parametrize(
    "body",
    [
        "not json",
        json.dumps({"itemsCount": 1}),
        json.dumps({"data": "<div>nothing here</div>"}),
        json.dumps({"data": "<script>window.flightsJSON = { arrivals: [] }</script>"}),
        json.dumps({"data": "<script>window.flightsJSON = { arrivals: [ { airline: 'X' } ], departures: [] }</script>"}),
    ],
)
def test_layout_changes_are_reported(body):
    with pytest.raises(LayoutError):
        parse_response(body)


# --- records -----------------------------------------------------------------------------------


def test_record_merges_languages_and_joins_times():
    en = {row["id"]: row for row in board("en")["departures"]}
    fa = {row["id"]: row for row in board("fa")["departures"]}
    record = make_record("departures", en["29078"], fa["29078"])
    assert record["airline"] == {"en": "SEPEHRAN", "fa": "سپهران"}
    assert record["scheduled"] == "2026-12-09T15:00:00"
    assert record["estimated"] is None
    assert record["gate"] == "2" and record["check_in_text"] == "138-140"
    assert record["airport_two"] is None
    assert "scheduled_date" not in record and "id" not in record


def test_record_keeps_fields_it_does_not_know():
    record = make_record("arrivals", {"id": "1", "scheduled_date": "2026-12-09", "new_thing": "x"}, None)
    assert record["new_thing"] == "x"


# --- store -------------------------------------------------------------------------------------


def test_date_keys_round_trip_in_both_calendars():
    day = date(2026, 12, 9)
    assert date_key(day, "jalali") == "1405/09/18"
    for calendar in ("gregorian", "jalali"):
        assert parse_key(date_key(day, calendar), calendar) == day


def test_observe_writes_both_calendars(tmp_path):
    archive = Archive(tmp_path)
    summary = observe(archive, board("en"), board("fa"), at(11, 2))
    assert summary.new == 35 and summary.changed == 0
    gregorian = tmp_path / "gregorian/2026/12/09"
    assert gregorian.read_text() == (tmp_path / "jalali/1405/09/18").read_text()
    day = json.loads(gregorian.read_text())
    entry = day["arrivals"]["27561"]
    assert entry["first_seen"] == entry["last_seen"] == "2026-12-09T14:32:00+03:30"
    assert entry["history"] == []


def test_observe_records_changes_in_history(tmp_path):
    archive = Archive(tmp_path)
    en, fa = board("en"), board("fa")
    observe(archive, en, fa, at(11))
    for rows in (en, fa):
        row = next(r for r in rows["arrivals"] if r["id"] == "27561")
        row["actual_date"], row["actual_time"] = "2026-12-09", "16:20:00"
    en_row = next(r for r in en["arrivals"] if r["id"] == "27561")
    en_row["dispatch_status"] = "Arrived"

    summary = observe(archive, en, fa, at(11, 10))
    assert summary.changed == 1 and summary.new == 0
    entry = archive.load_day(date(2026, 12, 9))["arrivals"]["27561"]
    assert entry["actual"] == "2026-12-09T16:20:00"
    assert entry["first_seen"] == "2026-12-09T14:30:00+03:30"
    assert entry["last_seen"] == "2026-12-09T14:40:00+03:30"
    (event,) = entry["history"]
    assert event["at"] == "2026-12-09T14:40:00+03:30"
    assert event["changes"]["actual"] == [None, "2026-12-09T16:20:00"]
    assert event["changes"]["dispatch_status"][1]["en"] == "Arrived"


def test_unchanged_reading_only_moves_last_seen(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    summary = observe(archive, board("en"), board("fa"), at(11, 10))
    assert summary.changed == 0 and summary.new == 0
    entry = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert entry["history"] == [] and entry["last_seen"] == "2026-12-09T14:40:00+03:30"


def test_missing_persian_board_keeps_persian_names(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    summary = observe(archive, board("en"), None, at(11, 10))
    assert summary.changed == 0
    entry = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert entry["airline"] == {"en": "SEPEHRAN", "fa": "سپهران"}


def test_flights_stay_in_their_scheduled_day(tmp_path):
    archive = Archive(tmp_path)
    en = {"arrivals": [{"id": "5", "scheduled_date": "2026-12-08", "scheduled_time": "23:50:00"}], "departures": []}
    observe(archive, en, None, at(21))  # 00:30 on 2026-12-10 in Tehran
    assert archive.days() == [date(2026, 12, 8)]


# --- build and verify --------------------------------------------------------------------------


def test_aggregate_and_artifacts(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    written = aggregate(archive)
    assert {p.relative_to(tmp_path).as_posix() for p in written} == {"gregorian/2026/12/full", "jalali/1405/09/full"}
    full = json.loads((tmp_path / "jalali/1405/09/full").read_text())
    assert list(full) == ["1405/09/18"]
    assert aggregate(archive) == []

    files = {p.name for p in artifacts(archive, tmp_path / "artifact")}
    assert {"flights.csv", "changes.csv", "gregorian_7days.min.json", "jalali_31days.min.json"} <= files


def test_csv_exports(tmp_path):
    archive = Archive(tmp_path)
    en = board("en")
    observe(archive, en, board("fa"), at(11))
    next(r for r in en["arrivals"] if r["id"] == "27561")["belt"] = "4"
    observe(archive, en, None, at(11, 10))
    days = list(archive.iter_days())

    flights = flights_csv(days).splitlines()
    assert len(flights) == 36
    assert flights[0].startswith("direction,id,date,date_jalali,flight_number")
    changes = changes_csv(days).splitlines()
    assert changes[1].endswith(",belt,3,4")


def test_verify_accepts_a_fresh_archive_and_catches_a_bad_mirror(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    assert verify(archive).ok
    (tmp_path / "jalali/1405/09/18").write_text("{}")
    report = verify(archive)
    assert not report.ok and "differs" in report.errors[0]
