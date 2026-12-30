from datetime import datetime, timedelta

import pytest

from ika_archive.cli import main
from ika_archive.freshness import is_fresh, recent_readings
from ika_archive.store import TEHRAN, Archive, tehran_day, timestamp

NOW = datetime(2026, 12, 20, 1, 0, tzinfo=TEHRAN)


def archive_read(tmp_path, now, *minutes_ago):
    archive = Archive(tmp_path)
    for minutes in sorted(minutes_ago, reverse=True):
        moment = now - timedelta(minutes=minutes)
        reading = {"at": timestamp(moment), "arrivals": 3, "departures": 2, "persian": True}
        archive.add_reading(tehran_day(moment), reading)
    return archive


def test_readings_are_counted_across_midnight(tmp_path):
    archive = archive_read(tmp_path, NOW, *range(5, 400, 10))
    assert recent_readings(archive, NOW) == (18, 18)


def test_an_hour_of_trouble_is_still_fresh(tmp_path):
    made, expected = recent_readings(archive_read(tmp_path, NOW, *range(65, 400, 10)), NOW)
    assert (made, expected) == (12, 18) and is_fresh(made, expected)


@pytest.mark.parametrize("minutes_ago", [(), (400,), (20, 170), range(105, 400, 10)])
def test_too_few_readings_are_not_fresh(tmp_path, minutes_ago):
    made, expected = recent_readings(archive_read(tmp_path, NOW, *minutes_ago), NOW)
    assert made == sum(minutes < 180 for minutes in minutes_ago)
    assert not is_fresh(made, expected)


def test_the_command_fails_without_recent_readings(tmp_path, capsys):
    now = datetime.now(TEHRAN)
    archive_read(tmp_path, now, 300)
    assert main(["--root", str(tmp_path), "fresh"]) == 1
    assert "::error::" in capsys.readouterr().err
    archive_read(tmp_path, now, *range(1, 180, 10))
    assert main(["--root", str(tmp_path), "fresh"]) == 0
