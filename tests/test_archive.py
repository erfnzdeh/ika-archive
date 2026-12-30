import io
import json
import urllib.error
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from ika_archive import source
from ika_archive.build import aggregate, artifacts, changes_csv, flights_csv
from ika_archive.cli import main
from ika_archive.flight import make_record
from ika_archive.source import (
    FetchError,
    LayoutError,
    NoRecordsError,
    fetch_board,
    js_to_json,
    parse_response,
    parse_script,
)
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


class Response(io.BytesIO):
    status = 200


asked = []  # what the requests to the `site` were for


@pytest.fixture
def site(monkeypatch):
    """Answer requests for the board from a list, and collect the waits between them."""
    answers, waits = [], []

    def open_(request, timeout):
        asked.append("page" if request.full_url == source.PAGE_URL else "board")
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return Response(answer.encode())

    asked.clear()
    monkeypatch.setattr(source, "_open", open_)
    monkeypatch.setattr(source.time, "sleep", waits.append)
    return answers, waits


GOOD = json.dumps({"data": "<script>window.flightsJSON = { arrivals: [], departures: [] }</script>"})
EMPTY = json.dumps({"data": "", "itemsCount": 1})
# What ikac.ir answers in its bad spells, shortened.
NO_RECORDS = json.dumps({"data": "<div class='uk-alert'>\r\n <h2>هیچ رکوردی یافت نشد</h2></div>", "itemsCount": 1})
PAGE = "<html><script>window.flightsJSON = { arrivals: [ { id: '7' }, ], departures: [] }</script></html>"


def test_a_response_without_flights_is_asked_for_again(site, capsys):
    answers, waits = site
    answers += [EMPTY, GOOD]
    assert fetch_board("en") == {"arrivals": [], "departures": []}
    assert waits == [5.0]
    log = capsys.readouterr().err
    assert "attempt 1 of 3, en board: the response has no flightsJSON; HTTP 200" in log
    assert "itemsCount" in log


def test_flights_missing_every_time_is_a_layout_error(site, capsys):
    answers, waits = site
    answers += [EMPTY] * 3
    with pytest.raises(LayoutError, match="no flightsJSON"):
        fetch_board("en")
    assert waits == [5.0, 10.0] and not answers
    assert len(capsys.readouterr().err.splitlines()) == 3


def test_network_trouble_is_still_a_fetch_error(site):
    answers, _ = site
    answers += [EMPTY, urllib.error.URLError("down"), urllib.error.URLError("down")]
    with pytest.raises(FetchError, match="down"):
        fetch_board("en")


def test_no_records_is_not_a_layout_error():
    with pytest.raises(NoRecordsError):
        parse_response(NO_RECORDS)


def test_the_page_is_read_after_no_records(site, capsys):
    answers, _ = site
    answers += [NO_RECORDS, PAGE]
    assert fetch_board("en") == {"arrivals": [{"id": "7"}], "departures": []}
    assert asked == ["board", "page"]
    assert "read the en board from the page instead" in capsys.readouterr().err


def test_an_empty_page_after_no_records_is_not_an_empty_board(site):
    answers, _ = site
    answers += [NO_RECORDS, "<script>window.flightsJSON = { arrivals: [], departures: [] }</script>", NO_RECORDS]
    with pytest.raises(NoRecordsError):
        fetch_board("en")
    assert asked == ["board", "page", "board"]


def test_the_page_is_not_read_for_the_persian_board(site):
    answers, _ = site
    answers += [NO_RECORDS] * 3
    with pytest.raises(NoRecordsError):
        fetch_board("fa")
    assert asked == ["board"] * 3


def test_a_redirect_to_another_port_is_refused_and_named():
    request = source.urllib.request.Request("https://www.ikac.ir/a?b=c")
    redirect = source._SameSiteRedirects().redirect_request
    assert redirect(request, None, 302, "Found", {}, "https://www.ikac.ir/b").full_url == "https://www.ikac.ir/b"
    with pytest.raises(urllib.error.URLError, match=r"302 redirect to https://www\.ikac\.ir:8443/b>"):
        redirect(request, None, 302, "Found", {}, "https://www.ikac.ir:8443/b?token=secret")


@pytest.mark.parametrize("persian", [NoRecordsError(), LayoutError("changed")])
def test_poll_only_fails_for_the_persian_board_if_its_layout_changed(tmp_path, monkeypatch, persian):
    def fetch(lang, timeout):
        if lang == "fa":
            raise persian
        return board("en")

    monkeypatch.setattr(source, "fetch_board", fetch)
    assert main(["--root", str(tmp_path), "poll"]) == (1 if isinstance(persian, LayoutError) else 0)
    assert Archive(tmp_path).last_reading()["persian"] is False


def test_the_logged_response_is_short_and_has_no_addresses(site, capsys):
    answers, _ = site
    answers += ["<p>Blocked: 203.0.113.7, 2001:db8::7:1\n::error::at 10:20:30</p>" + "x" * 5000, GOOD]
    fetch_board("en")
    log = capsys.readouterr().err
    assert "203.0.113.7" not in log and "2001:db8" not in log and log.count("[IP]") == 2
    assert "10:20:30" in log
    assert len(log.splitlines()) == 1 and len(log) < 700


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
    assert entry["first_seen"] == "2026-12-09T14:32:00+03:30"
    assert entry["last_seen"] is None and entry["gone_at"] is None
    assert entry["history"] == []
    readings = tmp_path / "readings/gregorian/2026/12/09"
    assert readings.read_text() == (tmp_path / "readings/jalali/1405/09/18").read_text()
    assert archive.load_readings(date(2026, 12, 9)) == [
        {"at": "2026-12-09T14:32:00+03:30", "arrivals": 23, "departures": 12, "persian": True}
    ]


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
    assert entry["last_seen"] is None and entry["gone_at"] is None
    (event,) = entry["history"]
    assert event["at"] == "2026-12-09T14:40:00+03:30"
    assert event["changes"]["actual"] == [None, "2026-12-09T16:20:00"]
    assert event["changes"]["dispatch_status"][1]["en"] == "Arrived"


def test_unchanged_reading_only_adds_a_reading(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    day_file = tmp_path / "gregorian/2026/12/09"
    before = day_file.read_text()
    summary = observe(archive, board("en"), board("fa"), at(11, 10))
    assert summary.changed == summary.new == summary.gone == 0
    assert day_file.read_text() == before
    assert [r["at"] for r in archive.load_readings(date(2026, 12, 9))] == [
        "2026-12-09T14:30:00+03:30",
        "2026-12-09T14:40:00+03:30",
    ]


def without(rows, flight_id):
    return {direction: [r for r in rows[direction] if r["id"] != flight_id] for direction in rows}


def test_flight_leaving_the_board_gets_last_seen_and_gone_at(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    observe(archive, board("en"), board("fa"), at(11, 10))
    summary = observe(archive, without(board("en"), "27561"), without(board("fa"), "27561"), at(11, 20))
    assert summary.gone == 1
    entry = archive.load_day(date(2026, 12, 9))["arrivals"]["27561"]
    assert entry["last_seen"] == "2026-12-09T14:40:00+03:30"
    assert entry["gone_at"] == "2026-12-09T14:50:00+03:30"
    assert entry["history"] == []
    assert list(entry)[-4:] == ["first_seen", "last_seen", "gone_at", "history"]

    summary = observe(archive, without(board("en"), "27561"), None, at(11, 30))
    assert summary.gone == 0
    assert archive.load_day(date(2026, 12, 9))["arrivals"]["27561"]["gone_at"] == "2026-12-09T14:50:00+03:30"


def test_flight_back_on_the_board_is_recorded_in_history(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    observe(archive, without(board("en"), "27561"), None, at(11, 10))
    summary = observe(archive, board("en"), board("fa"), at(11, 20))
    assert summary.returned == 1 and summary.changed == 0
    entry = archive.load_day(date(2026, 12, 9))["arrivals"]["27561"]
    assert entry["last_seen"] is None and entry["gone_at"] is None
    (event,) = entry["history"]
    assert event == {
        "at": "2026-12-09T14:50:00+03:30",
        "changes": {
            "last_seen": ["2026-12-09T14:30:00+03:30", None],
            "gone_at": ["2026-12-09T14:40:00+03:30", None],
        },
    }


def test_a_shrunk_board_does_not_mark_flights_gone(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    en = board("en")
    tiny = {"arrivals": en["arrivals"][:2], "departures": []}
    summary = observe(archive, tiny, None, at(11, 10))
    assert summary.shrunk and summary.gone == 0
    # The next reading is compared with the shrunk one, so the missing flights are marked then.
    summary = observe(archive, tiny, None, at(11, 20))
    assert not summary.shrunk and summary.gone == 33
    entry = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert entry["last_seen"] == "2026-12-09T14:30:00+03:30"
    assert entry["gone_at"] == "2026-12-09T14:40:00+03:30"


def test_last_seen_is_right_after_a_long_gap_and_a_shrunk_board(tmp_path):
    archive = Archive(tmp_path)
    en = board("en")
    observe(archive, en, board("fa"), at(11))
    tiny = {"arrivals": en["arrivals"][:2], "departures": []}
    observe(archive, tiny, None, at(16))
    missing = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert (missing["last_seen"], missing["gone_at"]) == ("2026-12-09T14:30:00+03:30", None)
    assert verify(archive).ok

    # One of the two flights that were still there leaves at the next reading.
    observe(archive, {"arrivals": en["arrivals"][:1], "departures": []}, None, at(16, 10))
    day = archive.load_day(date(2026, 12, 9))
    missing, left = day["departures"]["29078"], day["arrivals"][en["arrivals"][1]["id"]]
    assert (missing["last_seen"], missing["gone_at"]) == ("2026-12-09T14:30:00+03:30", "2026-12-09T19:30:00+03:30")
    assert (left["last_seen"], left["gone_at"]) == ("2026-12-09T19:30:00+03:30", "2026-12-09T19:40:00+03:30")


def test_flights_missing_from_one_shrunk_board_only_leave_no_trace(tmp_path):
    archive = Archive(tmp_path)
    en, fa = board("en"), board("fa")
    observe(archive, en, fa, at(11))
    before = archive.load_day(date(2026, 12, 9))
    observe(archive, {"arrivals": en["arrivals"][:2], "departures": []}, None, at(11, 10))
    summary = observe(archive, en, fa, at(11, 20))
    assert summary.changed == summary.returned == summary.gone == 0
    assert archive.load_day(date(2026, 12, 9)) == before


def test_flight_stored_before_the_readings_log_keeps_its_last_seen(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    day = archive.load_day(date(2026, 12, 9))
    for entries in day.values():
        for flight_id, entry in entries.items():
            del entry["gone_at"]
            entry["last_seen"] = "2026-12-09T14:35:00+03:30"
    archive.write_day(date(2026, 12, 9), day)
    for calendar in ("gregorian", "jalali"):
        archive.readings_path(date(2026, 12, 9), calendar).unlink()

    observe(archive, without(board("en"), "27561"), board("fa"), at(11, 10))
    day = archive.load_day(date(2026, 12, 9))
    assert day["arrivals"]["27561"]["last_seen"] == "2026-12-09T14:35:00+03:30"
    assert day["arrivals"]["27561"]["gone_at"] == "2026-12-09T14:40:00+03:30"
    still_there = day["departures"]["29078"]
    assert still_there["last_seen"] is None and still_there["gone_at"] is None
    assert verify(archive).ok


def test_missing_persian_board_keeps_persian_names(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    summary = observe(archive, board("en"), None, at(11, 10))
    assert summary.changed == 0
    entry = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert entry["airline"] == {"en": "SEPEHRAN", "fa": "سپهران"}


def test_a_flight_missing_from_the_persian_board_only_keeps_its_persian_names(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    summary = observe(archive, board("en"), without(board("fa"), "29078"), at(11, 10))
    assert summary.changed == 0
    entry = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert entry["airline"] == {"en": "SEPEHRAN", "fa": "سپهران"} and entry["history"] == []


def test_a_persian_name_is_not_kept_next_to_a_new_english_one(tmp_path):
    archive = Archive(tmp_path)
    en = board("en")
    observe(archive, en, board("fa"), at(11))
    next(row for row in en["departures"] if row["id"] == "29078")["dispatch_status"] = "Departed"
    observe(archive, en, None, at(11, 10))
    entry = archive.load_day(date(2026, 12, 9))["departures"]["29078"]
    assert entry["dispatch_status"] == {"en": "Departed", "fa": None}
    assert entry["airline"] == {"en": "SEPEHRAN", "fa": "سپهران"}


def test_flights_stay_in_their_scheduled_day(tmp_path):
    archive = Archive(tmp_path)
    en = {"arrivals": [{"id": "5", "scheduled_date": "2026-12-08", "scheduled_time": "23:50:00"}], "departures": []}
    observe(archive, en, None, at(21))  # 00:30 on 2026-12-10 in Tehran
    assert archive.days() == [date(2026, 12, 8)]
    assert archive.reading_days() == [date(2026, 12, 10)]
    summary = observe(archive, {"arrivals": [], "departures": []}, None, at(21, 10))
    assert summary.gone == 1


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
    assert flights[0].endswith(",first_seen,last_seen,gone_at,changes,registration,aircraft_type,icao24")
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


def test_verify_checks_the_readings(tmp_path):
    archive = Archive(tmp_path)
    observe(archive, board("en"), board("fa"), at(11))
    observe(archive, board("en"), board("fa"), at(11, 10))
    report = verify(archive)
    assert report.ok and report.readings == 2

    path = archive.readings_path(date(2026, 12, 9))
    lines = path.read_text().splitlines()
    path.write_text("\n".join(reversed(lines)) + "\n")
    errors = verify(archive).errors
    assert any("differs from readings/jalali/1405/09/18" in e for e in errors)
    assert any("not after the reading before it" in e for e in errors)
