import json
import xml.etree.ElementTree as ET
from datetime import date, datetime
from email.utils import parsedate_to_datetime

import pytest

from ika_archive.feeds import (
    Card,
    Item,
    card_description,
    card_title,
    description,
    flight_events,
    item_link,
    title,
    write_feeds,
)
from ika_archive.store import Archive

SCHEDULED = "2026-12-09T16:00:00"


def status(en):
    return {"en": en, "fa": None} if en else None


def flight(*steps, iata="IRB9700", **fields):
    """A stored flight that was first seen on time and then changed by each ``(HH:MM, {field: value})``."""
    state = {
        "flight_number": "IRB9700",
        "iata_code": iata,
        "airline": {"en": "IRAN AIRTOUR", "fa": "ایران ایرتور"},
        "airport": {"en": "Najaf", "fa": "نجف"},
        "terminal": {"en": "Salam", "fa": "سلام"},
        "scheduled": SCHEDULED,
        "estimated": None,
        "actual": None,
        "dispatch_status": status("On Time"),
        "remark": None,
        "gate": "2",
        **fields,
    }
    history = []
    for clock, changes in steps:
        changed = {name: [state[name], new] for name, new in changes.items()}
        history.append({"at": f"2026-12-09T{clock}:00+03:30", "changes": changed})
        state.update(changes)
    return {
        **state,
        "first_seen": "2026-12-09T08:00:00+03:30",
        "last_seen": None,
        "gone_at": None,
        "history": history,
    }


def kinds(*steps, direction="departures", **fields):
    return [event.kind for event in flight_events(direction, flight(*steps, **fields))]


def titles(*steps, direction="departures", **fields):
    record = flight(*steps, **fields)
    return [title(Item(event, direction, "1")) for event in flight_events(direction, record)]


def delayed(clock):
    return {"estimated": f"2026-12-09T{clock}:00", "dispatch_status": status("Delayed")}


# --- the events of one flight --------------------------------------------------------------------


def test_usual_departure():
    assert titles(
        ("13:00", {"remark": status("Check-in Now")}),
        ("15:00", {"remark": status("Check-in Gate")}),
        ("15:30", {"remark": status("Boarding")}),
        ("16:00", {"remark": status("Ready to Depart")}),
        ("16:10", {"actual": "2026-12-09T16:05:00", "dispatch_status": status("Departed"), "remark": None}),
    ) == [
        "IRB9700 to Najaf scheduled for 16:00",
        "IRB9700 to Najaf: check-in open",
        "IRB9700 to Najaf: boarding",
        "IRB9700 to Najaf departed 16:05",
    ]


def test_usual_arrival_ends_when_it_lands():
    assert titles(
        ("16:40", {"remark": status("Ready to Land"), **delayed("16:50")}),
        ("17:00", {"actual": "2026-12-09T16:55:00", "dispatch_status": status("Arrived"), "remark": status("Landed")}),
        ("17:20", {"remark": status("Passport Inspection")}),
        ("17:40", {"remark": None}),
        direction="arrivals",
    ) == [
        "IRB9700 from Najaf scheduled for 16:00",
        "IRB9700 from Najaf delayed 50m, now 16:50",
        "IRB9700 from Najaf landed 16:55, 55m late",
    ]


def test_small_revisions_are_left_out_until_they_add_up():
    assert titles(
        ("09:00", delayed("16:10")),
        ("10:00", delayed("17:30")),
        ("11:00", delayed("17:40")),
        ("12:00", delayed("17:45")),
        ("13:00", {"estimated": None, "dispatch_status": status("On Time")}),
    )[1:] == [
        "IRB9700 to Najaf delayed 1h 30m, now 17:30",
        "IRB9700 to Najaf delayed 1h 45m, now 17:45",
        "IRB9700 to Najaf back on schedule, 16:00",
    ]


def test_delay_without_a_new_time_is_said_once():
    late = {"dispatch_status": status("Delayed")}
    assert titles(("15:00", late), ("15:20", {"gate": "3"}), ("15:40", delayed("18:00")))[1:] == [
        "IRB9700 to Najaf delayed, no new time yet",
        "IRB9700 to Najaf moved to gate 3",
        "IRB9700 to Najaf delayed 2h, now 18:00",
    ]


def test_losing_the_estimate_is_not_being_back_on_time():
    assert kinds(("09:00", delayed("18:00")), ("10:00", {"estimated": None})) == ["listed", "delayed"]


def test_flight_first_seen_delayed():
    assert kinds(estimated="2026-12-09T18:00:00", dispatch_status=status("Delayed")) == ["delayed"]


def test_rescheduled():
    assert titles(("09:00", {"scheduled": "2026-12-09T15:10:00"}))[1:] == [
        "IRB9700 to Najaf rescheduled to 15:10, was 16:00"
    ]


def test_new_time_with_the_date_of_the_day_before():
    wrong = {"estimated": "2026-12-09T06:00:00", "dispatch_status": status("Early")}
    right = {"estimated": "2026-12-10T06:00:00", "dispatch_status": status("Delayed")}
    assert titles(("22:00", wrong), ("23:00", right), scheduled="2026-12-10T03:40:00") == [
        "IRB9700 to Najaf scheduled for Thu 10 Dec 03:40",
        "IRB9700 to Najaf delayed 2h 20m, now Thu 10 Dec 06:00",
    ]


def test_cancelled_then_reinstated():
    assert titles(
        ("09:00", {"dispatch_status": status("Cancelled"), "gate": None}),
        ("10:00", {"remark": status("Check-in Now")}),
        ("11:00", {**delayed("18:00"), "gate": "2"}),
    )[1:] == [
        "IRB9700 to Najaf cancelled, was due 16:00",
        "IRB9700 to Najaf no longer cancelled or diverted, now 18:00",
    ]


def test_gate_that_goes_blank_is_not_a_change():
    assert kinds(("09:00", {"gate": None}), ("10:00", {"gate": "2"}), ("11:00", {"gate": "5"})) == ["listed", "gate"]


def test_leaving_the_board_is_not_an_event():
    record = {**flight(), "last_seen": "2026-12-09T10:00:00+03:30", "gone_at": "2026-12-09T18:00:00+03:30"}
    assert [event.kind for event in flight_events("departures", record)] == ["listed"]


def test_events_never_depend_on_later_readings():
    steps = [
        ("09:00", delayed("16:10")),
        ("10:00", delayed("17:30")),
        ("11:00", {"gate": "4"}),
        ("12:00", {"dispatch_status": status("Cancelled")}),
        ("13:00", delayed("19:00")),
        ("14:00", {"remark": status("Boarding")}),
        ("19:10", {"actual": "2026-12-09T19:05:00", "dispatch_status": status("Departed")}),
    ]
    every = flight_events("departures", flight(*steps))
    assert len(every) == 7
    for count in range(len(steps)):
        before = flight_events("departures", flight(*steps[:count]))
        assert before == every[: len(before)]


# --- the files -----------------------------------------------------------------------------------


@pytest.fixture
def archive(tmp_path):
    archive = Archive(tmp_path)
    night = flight(scheduled="2026-12-09T23:00:00", flight_number="QSM1 & <2>", airport=status("Mazar-i-Sharif"))
    archive.write_day(
        date(2026, 12, 9),
        {
            "arrivals": {"2": night},
            "departures": {
                "1": flight(("09:00", delayed("18:00")), ("13:00", {"remark": status("Check-in Now")}), iata="B99700")
            },
        },
    )
    return archive


def items(path):
    return ET.parse(path).getroot().findall("channel/item")


def test_files(archive, tmp_path):
    out = tmp_path / "_site"
    now = datetime(2026, 12, 9, 15, 0)
    written = write_feeds(archive, out, now)
    index = json.loads((out / "feeds" / "index.json").read_text(encoding="utf-8"))
    listed = [entry["path"] for entries in index.values() for entry in entries]
    assert {path.relative_to(out).as_posix() for path in written} == {
        "feed.xml", "feeds/listed.xml", "feeds/live.xml", "feeds/index.json", *listed,
    }  # fmt: skip
    assert (out / "feeds/airports/mazar-i-sharif.xml").is_file()

    assert {"key": "IRB9700", "code": "B99700", "path": "feeds/flights/IRB9700.xml"} in index["flights"]
    assert [item.findtext("category") for item in items(out / "feeds/flights/IRB9700.xml")] == [
        "check-in", "delayed", "listed",
    ]  # fmt: skip
    for name in ("feed.xml", "feeds/airlines/IRB.xml", "feeds/airports/najaf.xml"):
        (item,) = items(out / name)
        assert item.findtext("guid") == "departures/1/2026-12-09T09:00:00"
        assert parsedate_to_datetime(item.findtext("pubDate")) == datetime.fromisoformat("2026-12-09T09:00:00+03:30")
        assert item.findtext("link") == "https://airpor.ir/?item=departures-1-20261209T090000#flights?fn=IRB9700"
        assert [node.text for node in item.findall("category")] == ["delayed", "departures", "Iran Airtour", "Najaf"]
        assert "Now expected 18:00, 2h late" in item.findtext("description")


def test_listed_feed_has_the_first_reading_of_every_flight(archive, tmp_path):
    late = {"estimated": "2026-12-10T18:00:00", "dispatch_status": status("Delayed")}
    archive.write_day(
        date(2026, 12, 10),
        {
            "arrivals": {},
            "departures": {
                "3": flight(("09:00", {"gate": "5"}), scheduled="2026-12-10T16:00:00", **late),
                "4": flight(scheduled="2026-12-10T17:00:00", dispatch_status=status("Cancelled")),
            },
        },
    )
    write_feeds(archive, tmp_path / "_site", datetime(2026, 12, 9, 15, 0))
    found = {item.findtext("guid"): item.findtext("title") for item in items(tmp_path / "_site/feeds/listed.xml")}
    assert found == {
        "arrivals/2/2026-12-09T08:00:00": "QSM1 & <2> (IRB9700) from Mazar-i-Sharif scheduled for 23:00",
        "departures/1/2026-12-09T08:00:00": "IRB9700 (B99700) to Najaf scheduled for 16:00",
        "departures/3/2026-12-09T08:00:00": "IRB9700 to Najaf delayed 2h, now Thu 10 Dec 18:00",
        "departures/4/2026-12-09T08:00:00": "IRB9700 to Najaf cancelled, was due Thu 10 Dec 17:00",
    }


def test_old_items_go_but_the_feed_stays(archive, tmp_path):
    out = tmp_path / "_site"
    write_feeds(archive, out, datetime(2027, 1, 9))
    assert items(out / "feed.xml") == items(out / "feeds/flights/IRB9700.xml") == []


def test_empty_archive(tmp_path):
    write_feeds(Archive(tmp_path), tmp_path / "_site", datetime(2026, 12, 9))
    assert items(tmp_path / "_site" / "feed.xml") == []


def test_description_names_the_previous_time():
    record = flight(("09:00", delayed("17:00")), ("10:00", delayed("18:00")), iata="B99700")
    event = flight_events("departures", record)[-1]
    assert description(Item(event, "departures", "1")) == (
        "Iran Airtour B99700, terminal Salam, gate 2. Scheduled to depart Wed 9 Dec 16:00. "
        "Now expected 18:00, 2h late. Previously announced for 17:00. Seen on the board at 10:00 Tehran time."
    )


def test_both_codes_of_a_flight_are_named():
    assert titles(iata="B99700") == ["IRB9700 (B99700) to Najaf scheduled for 16:00"]


def test_item_keeps_what_the_board_said_at_the_time():
    before = [("09:00", delayed("18:00"))]
    names = {"airline": status("OTHER AIR"), "airport": status("Mashhad"), "iata_code": "XX1"}
    later = {"terminal": status("One"), "gate": "9", **names}

    def text(*steps):
        items = [Item(event, "departures", "1") for event in flight_events("departures", flight(*steps))]
        return [(title(item), description(item), item.airline_name, item.airport) for item in items][:2]

    assert text(*before) == text(*before, ("10:00", later))


def test_each_item_has_its_own_link_before_the_fragment():
    record = flight(("09:00", delayed("17:00")), ("10:00", delayed("18:00")))
    items = [Item(event, "departures", "1") for event in flight_events("departures", record)]
    links = [item_link(item, "https://airpor.ir") for item in items]
    assert len({link.split("#")[0] for link in links}) == len(links) == 3


def test_milestone_in_the_same_reading_as_a_delay_is_in_the_text():
    record = flight(("13:00", {"remark": status("Check-in Now"), **delayed("18:00")}))
    event = flight_events("departures", record)[-1]
    assert event.kind == "delayed"
    assert "Check-in is open." in description(Item(event, "departures", "1"))


# --- live cards ----------------------------------------------------------------------------------


def card(*steps, direction="departures", **fields):
    return Card(direction, "1", tuple(flight_events(direction, flight(*steps, **fields))))


def test_card_title_follows_the_flight():
    steps = [("09:00", delayed("18:00")), ("13:00", {"remark": status("Check-in Now")})]
    assert card_title(card(*steps[:1], iata="B99700")) == "🟠 B99700 IKA → Najaf · delayed 2h"
    assert card_title(card(*steps, iata="B99700")) == "🟠 B99700 IKA → Najaf · delayed 2h, check-in open"
    departed = ("18:10", {"actual": "2026-12-09T18:05:00", "dispatch_status": status("Departed"), "remark": None})
    assert card_title(card(*steps, departed)) == "🛫 IRB9700 IKA → Najaf · departed 18:05, 2h 5m late"
    assert card_title(card(("09:00", {"dispatch_status": status("Delayed")}), direction="arrivals")) == (
        "🟠 IRB9700 Najaf → IKA · delayed, no new time yet"
    )
    assert card_title(card(("09:00", delayed("15:30")))) == "🔵 IRB9700 IKA → Najaf · 30m earlier"
    back = ("10:00", {"estimated": "2026-12-09T16:00:00", "dispatch_status": status("On Time")})
    assert card_title(card(("09:00", delayed("18:00")), back)) == "🟢 IRB9700 IKA → Najaf · back on schedule"
    cancelled = ("10:00", {"dispatch_status": status("Cancelled")})
    assert card_title(card(("09:00", delayed("18:00")), cancelled)) == "🔴 IRB9700 IKA → Najaf · cancelled"


def test_card_description_strikes_the_old_time_and_lists_the_history():
    text = card_description(card(("09:00", delayed("17:00")), ("10:00", {"gate": "5"}), ("11:00", delayed("01:30"))))
    assert text == (
        "<p>Departure Wed 9 Dec · <s>16:00</s> → <b>Thu 01:30</b><br>Iran Airtour · Terminal Salam · Gate 5</p>"
        "<blockquote><code>08:00</code> Listed for 16:00<br><code>09:00</code> 🟠 Delayed to 17:00<br>"
        "<code>10:00</code> Gate 5, was 2<br><code>11:00</code> 🟠 Delayed to Thu 01:30</blockquote>"
    )


def test_card_escapes_what_the_board_says():
    text = card_description(card(("09:00", delayed("17:00")), airline=status("A & <B>")))
    assert "A &amp; &lt;B&gt;" in text and "<B>" not in text


def test_live_feed_has_one_item_for_each_disrupted_flight(archive, tmp_path):
    out = tmp_path / "_site"
    write_feeds(archive, out, datetime(2026, 12, 9, 15, 0))
    (item,) = items(out / "feeds/live.xml")
    assert item.findtext("guid") == "departures/1"
    assert item.findtext("title") == "🟠 B99700 IKA → Najaf · delayed 2h, check-in open"
    assert parsedate_to_datetime(item.findtext("pubDate")) == datetime.fromisoformat("2026-12-09T13:00:00+03:30")
    assert item.findtext("link") == "https://airpor.ir/?item=departures-1#flights?fn=IRB9700"
    assert [node.text for node in item.findall("category")] == ["delayed", "departures", "Iran Airtour", "Najaf"]
    assert "<s>16:00</s> → <b>18:00</b>" in item.findtext("description")
