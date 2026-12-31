import json
import re
from datetime import datetime

import pytest

from dashboard.build import build_site
from dashboard.fake_archive import generate
from ika_archive.stats import FACT_COLUMNS


# --- the whole site ------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    root = tmp_path_factory.mktemp("fake")
    archive = generate(root, days=20, end=datetime(2026, 12, 9, 15, 33))
    out = root / "_site"
    build_site(archive, out)
    return out


def test_site_has_its_pages_and_data(site):
    assert (site / "index.html").is_file()
    assert {path.name for path in (site / "data").iterdir()} == {"facts.json", "summary.json", "live.json"}
    assert not list(site.rglob("*.test.mjs"))


def test_the_page_describes_the_dataset_for_search_engines(site):
    page = (site / "index.html").read_text(encoding="utf-8")
    (text,) = re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, re.S)
    dataset = json.loads(text)
    assert dataset["@type"] == "Dataset" and 50 <= len(dataset["description"]) <= 5000  # Google's limits
    # The license given here does not cover the aircraft.
    assert "/by/4.0/" in dataset["license"] and "aircraft" not in text


def test_facts_are_consistent(site):
    facts = json.loads((site / "data" / "facts.json").read_text(encoding="utf-8"))
    assert facts["columns"] == list(FACT_COLUMNS)
    assert facts["rows"] and all(len(row) == len(FACT_COLUMNS) for row in facts["rows"])
    column = {name: index for index, name in enumerate(FACT_COLUMNS)}
    states = facts["categories"]["state"]
    for row in facts["rows"]:
        state = states[row[column["state"]]]
        if state in ("cancelled", "diverted"):
            assert row[column["delay"]] is None
        if row[column["final"]]:
            assert row[column["delay"]] is not None
        assert row[column["seen"]] <= facts["now"]
    assert facts["now"] == pytest.approx(90 * 1440 + 15 * 60 + 30, abs=10)


def test_summary_matches_the_facts(site):
    facts = json.loads((site / "data" / "facts.json").read_text(encoding="utf-8"))
    summary = json.loads((site / "data" / "summary.json").read_text(encoding="utf-8"))
    assert sum(day["all"]["flights"] for day in summary["daily"]) == len(facts["rows"]) == summary["archive"]["flights"]
    assert sum(airline["all"]["flights"] for airline in summary["airlines"]) == len(facts["rows"])
    assert summary["readings"] and summary["archive"]["last_reading"]["at"].startswith("2026-12-09T15:")
    assert summary["airline_names"]["IRB"]["name"] == "Iran Airtour"


def test_live_board_lists_flights_on_the_board(site):
    live = json.loads((site / "data" / "live.json").read_text(encoding="utf-8"))
    assert live["flights"]
    for flight in live["flights"]:
        assert flight["timeline"] and flight["timeline"][0]["at"] == flight["first_seen"]
        assert flight["state"] != "unresolved"


def test_feeds_are_built_with_the_site(site):
    index = json.loads((site / "feeds" / "index.json").read_text(encoding="utf-8"))
    live = json.loads((site / "data" / "live.json").read_text(encoding="utf-8"))
    assert {flight["flight_number"] for flight in live["flights"]} <= {entry["key"] for entry in index["flights"]}
    assert "<item>" in (site / "feed.xml").read_text(encoding="utf-8")
    assert 'href="feed.xml"' in (site / "index.html").read_text(encoding="utf-8")
