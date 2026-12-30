import json
from datetime import date, datetime

import pytest

from ika_archive.stats import (
    BOARD_LEADS,
    airline_code,
    board_said,
    build_facts,
    describe,
    flight_fact,
    iter_facts,
    quantile,
    readings_summary,
    snapshots,
)
from ika_archive.aircraft import aircraft_path
from ika_archive.store import Archive, empty_day, write_text

NOW = datetime(2026, 12, 9, 18, 0)


def status(en):
    return {"en": en, "fa": None}


def record(**fields):
    base = {
        "flight_number": "IRB9700",
        "iata_code": "B99700",
        "airline": {"en": "IRAN AIRTOUR", "fa": "ایران ایرتور"},
        "airport": {"en": "Najaf", "fa": "نجف"},
        "terminal": {"en": "Salam", "fa": "سلام"},
        "scheduled": "2026-12-09T16:00:00",
        "estimated": None,
        "actual": None,
        "dispatch_status": status("On Time"),
        "remark": None,
        "first_seen": "2026-12-09T08:03:10+03:30",
        "last_seen": None,
        "gone_at": None,
        "history": [],
    }
    base.update(fields)
    return base


def fact(**fields):
    return flight_fact("departures", "1", record(**fields), NOW)


# --- the delay of one flight -------------------------------------------------------------------


def test_actual_time_wins_over_the_estimate():
    f = fact(estimated="2026-12-09T17:00:00", actual="2026-12-09T17:10:00", gone_at="2026-12-09T17:23:00+03:30")
    assert (f.delay, f.basis, f.state, f.final) == (70, "actual", "done", True)


def test_last_estimate_is_used_without_an_actual_time():
    f = fact(estimated="2026-12-09T18:45:00", dispatch_status=status("Delayed"), gone_at="2026-12-09T18:53:00+03:30")
    assert (f.delay, f.basis, f.final) == (165, "estimated", True)


def test_on_time_status_without_times_is_an_expected_delay_of_zero():
    f = fact()
    assert (f.state, f.delay, f.basis, f.final) == ("live", 0, "status", False)


@pytest.mark.parametrize("gone_at", ["2026-12-09T13:01:00+03:30", "2026-12-09T16:13:00+03:30"])
def test_a_flight_that_left_the_board_without_times_is_not_counted_as_on_time(gone_at):
    f = fact(gone_at=gone_at)
    assert (f.state, f.delay, f.basis, f.final, f.on_time) == ("done", None, None, False, False)
    counts = describe([f])
    assert (counts["flights"], counts["final"], counts["on_time"]) == (1, 0, None)


def test_delayed_status_without_times_has_no_delay():
    f = fact(dispatch_status=status("Delayed"), gone_at="2026-12-09T16:13:00+03:30")
    assert f.delay is None and not f.final


def test_flight_on_the_board_has_a_delay_that_is_not_final_yet():
    f = fact(estimated="2026-12-09T19:00:00", dispatch_status=status("Delayed"))
    assert (f.state, f.delay, f.final) == ("live", 180, False)


def test_an_arrival_with_an_actual_time_is_final_while_still_on_the_board():
    f = flight_fact("arrivals", "1", record(actual="2026-12-09T15:50:00", dispatch_status=status("Arrived")), NOW)
    assert (f.state, f.delay, f.final) == ("live", -10, True)


def test_cancelled_and_diverted_flights_have_no_delay():
    cancelled = fact(dispatch_status=status("Cancelled"), estimated="2026-12-09T19:00:00")
    diverted = fact(remark=status("Diverted to Shiraz"))
    assert (cancelled.state, cancelled.delay) == ("cancelled", None)
    assert (diverted.state, diverted.delay) == ("diverted", None)


def test_old_flight_never_marked_gone_is_unresolved():
    f = fact(scheduled="2026-12-01T16:00:00")
    assert f.state == "unresolved" and not f.final


def test_flight_without_a_schedule_is_skipped():
    assert fact(scheduled=None) is None


# --- what the history says -----------------------------------------------------------------------


DELAYED_TWICE = dict(
    estimated="2026-12-09T18:00:00",
    actual="2026-12-09T18:20:00",
    dispatch_status=status("Departed"),
    remark=status("Check-in Now"),
    gone_at="2026-12-09T18:33:00+03:30",
    history=[
        {
            "at": "2026-12-09T12:13:00+03:30",
            "changes": {"estimated": [None, "2026-12-09T17:00:00"], "dispatch_status": [status("On Time"), status("Delayed")]},
        },
        {"at": "2026-12-09T13:03:00+03:30", "changes": {"remark": [None, status("Check-in Now")]}},
        {"at": "2026-12-09T15:23:00+03:30", "changes": {"estimated": ["2026-12-09T17:00:00", "2026-12-09T18:00:00"]}},
        {
            "at": "2026-12-09T18:23:00+03:30",
            "changes": {"actual": [None, "2026-12-09T18:20:00"], "dispatch_status": [status("Delayed"), status("Departed")]},
        },
    ],
)


def test_snapshots_rebuild_every_state_from_the_history():
    states = snapshots(record(**DELAYED_TWICE))
    assert [moment.strftime("%H:%M") for moment, _ in states] == ["08:03", "12:13", "13:03", "15:23", "18:23"]
    assert states[0][1]["estimated"] is None and states[0][1]["dispatch_status"]["en"] == "On Time"
    assert states[1][1]["estimated"] == "2026-12-09T17:00:00"
    assert states[-1][1]["actual"] == "2026-12-09T18:20:00"


def test_revisions_creep_notice_and_estimate_error():
    f = fact(**DELAYED_TWICE)
    assert f.delay == 140 and f.basis == "actual"
    assert f.revisions == 2
    assert f.first_delay == 0  # first shown on time
    assert f.max_delay == 140
    assert f.notice == 227  # the delay first showed at 12:13 for a 16:00 flight
    assert f.flipped
    assert f.estimate_error == 20  # landed 18:20 against the last estimate of 18:00


def test_delay_known_from_the_first_reading_has_notice_from_first_seen():
    f = fact(estimated="2026-12-09T17:30:00", dispatch_status=status("Delayed"), gone_at="2026-12-09T17:43:00+03:30")
    assert f.notice == 477 and not f.flipped and f.revisions == 0 and f.first_delay == 90


def test_delay_announced_after_the_scheduled_time_has_negative_notice():
    f = fact(
        estimated="2026-12-09T17:00:00",
        dispatch_status=status("Delayed"),
        gone_at="2026-12-09T17:13:00+03:30",
        history=[
            {
                "at": "2026-12-09T16:23:00+03:30",
                "changes": {"estimated": [None, "2026-12-09T17:00:00"], "dispatch_status": [status("On Time"), status("Delayed")]},
            }
        ],
    )
    assert f.notice == -23 and f.flipped


# --- aggregates ----------------------------------------------------------------------------------


def test_quantile_interpolates_like_the_dashboard():
    assert quantile([], 0.5) is None
    assert quantile([5], 0.9) == 5
    assert quantile([1, 2, 3, 4], 0.5) == 2.5
    assert quantile([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 1000], 0.9) == 90


def test_describe_counts_only_final_delays():
    facts = [
        fact(actual="2026-12-09T16:00:00", gone_at="2026-12-09T16:13:00+03:30"),  # 0
        fact(estimated="2026-12-09T17:00:00", gone_at="2026-12-09T17:13:00+03:30"),  # 60
        fact(estimated="2026-12-09T16:20:00", gone_at="2026-12-09T16:33:00+03:30"),  # 20
        fact(estimated="2026-12-09T19:00:00"),  # still on the board
        fact(dispatch_status=status("Cancelled")),
    ]
    summary = describe(facts)
    assert summary["flights"] == 5 and summary["final"] == 3 and summary["cancelled"] == 1
    assert summary["median"] == 20 and summary["mean"] == pytest.approx(26.7)
    assert summary["on_time"] == pytest.approx(33.3) and summary["over_60"] == pytest.approx(33.3)
    assert summary["cancel_rate"] == 25.0


@pytest.mark.parametrize(
    "number, iata, code",
    [("IRB9791", "B99791", "IRB"), ("IR712", "IR712", "IR"), (None, "W5112", "W5"), ("", "", "?")],
)
def test_airline_code(number, iata, code):
    assert airline_code({"flight_number": number, "iata_code": iata}) == code


def test_readings_summary_measures_gaps(tmp_path):
    archive = Archive(tmp_path)
    for at in ("10:03:20", "10:13:40", "10:43:10", "10:53:30"):
        archive.add_reading(date(2026, 12, 9), {"at": f"2026-12-09T{at}+03:30", "arrivals": 3, "departures": 2, "persian": True})
    day = readings_summary(archive)["days"][0]
    assert day["readings"] == 4 and day["max_gap"] == 30 and day["gaps"] == 1 and day["missed"] == 2
    assert day["gap_list"] == [["10:13", 30]] and day["board_max"] == 5


# --- what the board said, and the aircraft -----------------------------------------------------


def test_board_said_is_the_last_state_before_the_lead():
    delayed = record(
        estimated="2026-12-09T17:30:00",
        dispatch_status=status("Delayed"),
        history=[
            {
                "at": "2026-12-09T14:01:00+03:30",
                "changes": {"estimated": [None, "2026-12-09T17:30:00"], "dispatch_status": [status("On Time"), status("Delayed")]},
            }
        ],
    )
    scheduled = datetime(2026, 12, 9, 16, 0)
    said = [board_said(snapshots(delayed), scheduled, lead) for lead in (600, 180, 60)]
    assert said == [None, 0, 90]


def test_board_said_nothing_once_the_flight_has_landed_and_just_late_without_a_time():
    scheduled = datetime(2026, 12, 9, 16, 0)
    assert board_said(snapshots(record(actual="2026-12-09T15:40:00")), scheduled, 0) is None
    assert board_said(snapshots(record(dispatch_status=status("Delayed"))), scheduled, 0) == 15


def test_facts_name_the_aircraft_when_it_is_known(tmp_path):
    archive = Archive(tmp_path)
    day = date(2026, 12, 9)
    archive.write_day(day, {"arrivals": {}, "departures": {"1": record(), "2": record(flight_number="IRB9702")}})
    aircraft = empty_day()
    aircraft["departures"]["1"] = {"flight_number": "IRB9700", "registration": "EP-MDT", "type": "A306"}
    write_text(aircraft_path(archive, day), json.dumps(aircraft))
    facts = build_facts(list(iter_facts(archive, NOW)), NOW)
    column = {name: index for index, name in enumerate(facts["columns"])}
    tails = [row[column["reg"]] for row in facts["rows"]]
    assert sorted(tails, key=str) == [0, None]
    assert facts["categories"]["reg"] == ["EP-MDT"] and facts["categories"]["type"] == ["A306"]


def test_what_the_board_said_is_empty_until_the_moment_has_come():
    # NOW is 18:00: three hours before a flight at 19:30 has passed, one hour before has not.
    f = fact(scheduled="2026-12-09T19:30:00")
    assert dict(zip(BOARD_LEADS, f.said)) == {360: 0, 180: 0, 60: None, 0: None}
