"""A synthetic archive for developing and testing the dashboard.

The real archive starts on 2026/12/09, so for weeks there is too little data to see whether the
dashboard's charts work. This module writes a made-up archive of any length in the same format,
by simulating the board and the poller: readings every 10 minutes with some skipped, flights that
appear on the board, get delayed, have their estimates revised, land or leave and drop off the board.

None of it is real. It is only ever written to a separate directory, never to this repository's
data directories::

    uv run python -m dashboard fake /tmp/ika-fake --days 45
    uv run python -m dashboard build --root /tmp/ika-fake --out /tmp/ika-fake/_site
"""

from __future__ import annotations

import bisect
import json
import random
from datetime import date, datetime, time, timedelta
from pathlib import Path

from ika_archive.flight import FIELDS
from ika_archive.store import TEHRAN, Archive, empty_day, timestamp

# code, English name, Persian name, IATA prefix, typical delay when late (minutes), chance of being late, cancel rate
AIRLINES = [
    ("IRA", "IRAN AIR", "ایران ایر", "IR", 70, 0.45, 0.010),
    ("IRM", "MAHAN AIR", "ماهان", "W5", 55, 0.40, 0.008),
    ("IRB", "IRAN AIRTOUR", "ایران ایرتور", "B9", 110, 0.60, 0.020),
    ("QSM", "Qeshm Air", "قشم ایر", "QB", 60, 0.45, 0.012),
    ("CPN", "CASPIAN AIRLINES", "کاسپین", "RV", 95, 0.55, 0.020),
    ("AXV", "AVA AIRLINES", "آوا", "AV", 45, 0.35, 0.010),
    ("VRH", "Varesh Airlines", "وارش", "VR", 80, 0.50, 0.015),
    ("SHI", "SEPEHRAN", "سپهران", "IS", 65, 0.50, 0.015),
    ("MRJ", "MERAJ AIR", "معراج", "JI", 75, 0.45, 0.012),
    ("TBN", "TABAN AIRLINES", "تابان", "HH", 90, 0.55, 0.025),
    ("IZG", "ZAGROS AIRLINES", "زاگرس", "ZV", 85, 0.50, 0.020),
    ("SHR", "SOROUSH AIR", "سروش", "SX", 50, 0.40, 0.010),
    ("THY", "TURKISH AIRLINES", "ترکیش", "TK", 30, 0.25, 0.004),
    ("QTR", "QATAR AIRWAYS", "قطر", "QR", 25, 0.20, 0.003),
    ("FDB", "FLYDUBAI", "فلای دبی", "FZ", 35, 0.30, 0.005),
]

# airport, Persian name, block time in minutes
AIRPORTS = {
    "Istanbul": ("استانبول", 210), "Dubai": ("دبی", 120), "Najaf": ("نجف", 110), "Baghdad": ("بغداد", 100),
    "Ankara": ("آنکارا", 180), "Doha": ("دوحه", 120), "Moscow": ("مسکو", 240), "Yerevan": ("ایروان", 80),
    "Tbilisi": ("تفلیس", 110), "Muscat": ("مسقط", 120), "Baku": ("باکو", 80), "Beirut": ("بیروت", 160),
    "Damascus": ("دمشق", 150), "Kabul": ("کابل", 130), "Antalya": ("آنتالیا", 200), "Van": ("وان", 90),
    "Kuala Lumpur": ("کوالالامپور", 420), "Guangzhou": ("گوانگجو", 480), "Almaty": ("آلماتی", 210),
}

ROTATIONS = {
    "IRA": [("Istanbul", "07:30"), ("Najaf", "09:15"), ("Dubai", "15:30"), ("Ankara", "19:30"), ("Guangzhou", "22:45")],
    "IRM": [("Dubai", "08:10"), ("Istanbul", "11:00"), ("Moscow", "20:20"), ("Kuala Lumpur", "21:00"), ("Damascus", "13:40")],
    "IRB": [("Ankara", "06:30"), ("Najaf", "16:00"), ("Istanbul", "16:30"), ("Antalya", "11:20")],
    "QSM": [("Dubai", "10:40"), ("Istanbul", "14:10"), ("Baghdad", "17:50")],
    "CPN": [("Najaf", "13:00"), ("Istanbul", "08:45"), ("Beirut", "18:15")],
    "AXV": [("Najaf", "20:00"), ("Baku", "09:30")],
    "VRH": [("Najaf", "18:45"), ("Yerevan", "12:30"), ("Van", "07:15")],
    "SHI": [("Najaf", "15:00"), ("Baghdad", "06:50"), ("Najaf", "21:10")],
    "MRJ": [("Najaf", "14:20"), ("Tbilisi", "10:05")],
    "TBN": [("Najaf", "15:50"), ("Istanbul", "05:40")],
    "IZG": [("Najaf", "20:05"), ("Istanbul", "09:55")],
    "SHR": [("Najaf", "17:30")],
    "THY": [("Istanbul", "04:05"), ("Istanbul", "15:20")],
    "QTR": [("Doha", "03:15"), ("Doha", "19:40")],
    "FDB": [("Dubai", "02:30"), ("Dubai", "12:45"), ("Muscat", "23:10")],
}

STATUS = {
    "On Time": "به‌ موقع", "Delayed": "تاخیر دارد", "Arrived": "نشست", "Departed": "پرواز کرد",
    "Cancelled": "لغو شد", "Diverted": "تغییر مسیر",
}
REMARK = {
    "Landed": "نشست", "Passport Inspection": "بازرسی گذرنامه", "Baggage Delivery": "تحویل بار",
    "Check-in Now": "پذیرش", "Check-in Gate": "پذیرش گیت خروج", "Boarding": "سوار شدن", "Gate Closed": "گیت بسته شد",
    "Final Call": "آخرین اخطار",
}


def _fmt(moment: datetime | None) -> str | None:
    return moment.strftime("%Y-%m-%dT%H:%M:%S") if moment else None


def _readings(start: datetime, end: datetime, rng: random.Random) -> list[datetime]:
    """Reading times every 10 minutes at minute 3, 13, ..., with GitHub's skipped and late runs."""
    times = []
    moment = start.replace(minute=3, second=0)
    outage_until = None
    while moment <= end:
        if outage_until and moment < outage_until:
            moment += timedelta(minutes=10)
            continue
        if rng.random() < 0.002:  # a few hours of nothing now and then
            outage_until = moment + timedelta(minutes=rng.choice([40, 70, 120, 180]))
        elif rng.random() > 0.06:  # most runs happen, a little late
            times.append(moment + timedelta(seconds=rng.randint(20, 240)))
        moment += timedelta(minutes=10)
    return times


def _bilingual(en: str | None, table: dict[str, str]) -> dict | None:
    return {"en": en, "fa": table.get(en, en)} if en else None


class Flight:
    """One flight: its fixed fields and the timed events that change what the board shows."""

    def __init__(self, direction, flight_id, number, airline, airport, scheduled, rng, day_factor):
        code, name, name_fa, iata, late_mean, late_chance, cancel_rate = airline
        self.direction = direction
        self.id = str(flight_id)
        self.scheduled = scheduled
        self.base = {
            "flight_number": f"{code}{number}",
            "iata_code": f"{iata}{number}",
            "airline": {"en": name, "fa": name_fa},
            "airport": {"en": airport, "fa": AIRPORTS[airport][0]},
            "airport_two": None,
            "terminal": {"en": "Salam", "fa": "سلام"} if airport in ("Najaf", "Baghdad") else {"en": "One", "fa": "یک"},
            "scheduled": _fmt(scheduled),
            "flight_status": "Operational",
            "type": "operational",
        }
        if direction == "arrivals":
            self.base["belt"] = str(rng.randint(1, 7))
        else:
            self.base["gate"] = str(rng.randint(1, 14))
            self.base["check_in_text"] = f"{(c := rng.randint(100, 150))}-{c + 2}"
            self.base["chute_text"] = str(rng.randint(1, 20))
            self.base["check_in_start"] = _fmt(scheduled - timedelta(hours=3))
            self.base["check_in_end"] = _fmt(scheduled - timedelta(hours=1))
            self.base["gate_end"] = None

        self.first_seen = scheduled - timedelta(hours=rng.uniform(8, 20))
        self.events: list[tuple[datetime, dict]] = []
        state = {"estimated": None, "actual": None, "dispatch_status": "On Time", "remark": None}
        self.initial = dict(state)

        hour_factor = 0.6 + scheduled.hour / 16
        if rng.random() < cancel_rate * day_factor:
            when = scheduled - timedelta(minutes=rng.randint(-60, 600))
            self.events.append((max(when, self.first_seen + timedelta(minutes=5)), {"dispatch_status": "Cancelled"}))
            self.leave = scheduled + timedelta(hours=rng.uniform(1, 4))
            return

        if rng.random() < late_chance * min(day_factor, 2.5) * hour_factor:
            delay = int(rng.expovariate(1 / (late_mean * day_factor * hour_factor))) + 15
        else:
            delay = rng.randint(-12, 14)
        delay = min(delay, 900)

        if delay >= 15:
            # The delay is announced in steps: part of it first, the rest in later revisions.
            steps = rng.choice([1, 1, 1, 2, 2, 3, 4])
            notice = rng.uniform(-30, 300)
            shown = 0
            for step in range(steps):
                share = delay if step == steps - 1 else int(delay * rng.uniform(0.3, 0.8))
                shown = max(shown + 5, share) if step < steps - 1 else delay
                when = scheduled - timedelta(minutes=notice) + timedelta(minutes=step * rng.uniform(20, 90))
                when = max(when, self.first_seen + timedelta(minutes=1))
                est = scheduled + timedelta(minutes=round(shown / 5) * 5)
                self.events.append((when, {"estimated": _fmt(est), "dispatch_status": "Delayed"}))
            estimated_final = scheduled + timedelta(minutes=round(delay / 5) * 5)
        else:
            estimated_final = None
            if abs(delay) >= 5 and rng.random() < 0.4:
                est = scheduled + timedelta(minutes=round(delay / 5) * 5)
                self.events.append((scheduled - timedelta(minutes=rng.uniform(20, 120)), {"estimated": _fmt(est)}))
                estimated_final = est

        actual = scheduled + timedelta(minutes=delay + rng.randint(-4, 4))
        if direction == "arrivals":
            if rng.random() < 0.003:
                self.events.append((actual - timedelta(minutes=30), {"dispatch_status": "Diverted"}))
                self.leave = actual + timedelta(minutes=30)
                return
            if rng.random() < 0.85:
                self.events.append((actual, {"actual": _fmt(actual), "dispatch_status": "Arrived", "remark": "Landed"}))
            else:
                self.events.append((actual, {"dispatch_status": "Arrived", "remark": "Landed"}))
            self.events.append((actual + timedelta(minutes=12), {"remark": "Passport Inspection"}))
            self.events.append((actual + timedelta(minutes=35), {"remark": "Baggage Delivery"}))
            self.leave = actual + timedelta(minutes=rng.uniform(45, 80))
        else:
            planned = estimated_final or scheduled
            self.events.append((planned - timedelta(hours=3), {"remark": "Check-in Now"}))
            self.events.append((planned - timedelta(minutes=70), {"remark": "Check-in Gate"}))
            self.events.append((planned - timedelta(minutes=40), {"remark": "Boarding"}))
            self.events.append((planned - timedelta(minutes=15), {"remark": "Gate Closed"}))
            if rng.random() < 0.3:
                self.events.append((actual, {"actual": _fmt(actual), "dispatch_status": "Departed", "remark": None}))
                self.leave = actual + timedelta(minutes=rng.uniform(5, 30))
            else:
                self.leave = actual + timedelta(minutes=rng.uniform(-5, 10))
        self.events.sort(key=lambda event: event[0])

    def state_at(self, moment: datetime) -> dict:
        state = dict(self.initial)
        for when, changes in self.events:
            if when > moment:
                break
            state.update(changes)
        return state

    def record(self, readings: list[datetime], now: datetime) -> dict | None:
        """The stored record as the poller would have built it from the readings."""
        start = bisect.bisect_left(readings, self.first_seen)
        visible = [r for r in readings[start:] if r < self.leave and r <= now]
        if not visible:
            return None
        history = []
        previous = None
        for reading in visible:
            current = self._row(self.state_at(reading))
            if previous is not None:
                changes = {k: [previous.get(k), current.get(k)] for k in current if previous.get(k) != current.get(k)}
                if changes:
                    history.append({"at": timestamp(reading.replace(tzinfo=TEHRAN)), "changes": changes})
            previous = current
        after = bisect.bisect_right(readings, visible[-1])
        self.span = (start, after)  # indices of the readings that showed the flight
        gone = readings[after] if after < len(readings) and readings[after] <= now else None
        return {
            **previous,
            "first_seen": timestamp(visible[0].replace(tzinfo=TEHRAN)),
            "last_seen": timestamp(visible[-1].replace(tzinfo=TEHRAN)) if gone else None,
            "gone_at": timestamp(gone.replace(tzinfo=TEHRAN)) if gone else None,
            "history": history,
        }

    def _row(self, state: dict) -> dict:
        row = {}
        for name in FIELDS[self.direction]:
            if name == "dispatch_status":
                row[name] = _bilingual(state["dispatch_status"], STATUS)
            elif name == "remark":
                row[name] = _bilingual(state["remark"], REMARK)
            elif name in ("estimated", "actual"):
                row[name] = state[name]
            else:
                row[name] = self.base.get(name)
        return row


def generate(root: Path, days: int = 45, end: datetime | None = None, seed: int = 1405) -> Archive:
    """Write a synthetic archive of ``days`` days ending at ``end`` (naive Tehran time) to ``root``."""
    rng = random.Random(seed)
    end = end or datetime(2026, 12, 9, 15, 33)
    first = end.date() - timedelta(days=days - 1)
    readings = _readings(datetime.combine(first, time()) - timedelta(hours=1), end, rng)
    archive = Archive(root)
    contents: dict[date, dict] = {}
    flight_id = 27000
    on_board = {"arrivals": [0] * (len(readings) + 1), "departures": [0] * (len(readings) + 1)}
    day = first
    while day <= end.date() + timedelta(days=1):
        bad = rng.random() < 0.12  # a bad weather or fuel shortage day now and then
        day_factor = rng.uniform(1.8, 3.2) if bad else rng.uniform(0.6, 1.25)
        for airline in AIRLINES:
            for index, (airport, clock) in enumerate(ROTATIONS[airline[0]]):
                # Some routes do not fly every day.
                if index >= 2 and (day.toordinal() + index) % 7 in (2, 5):
                    continue
                number = 700 + 20 * AIRLINES.index(airline) + 2 * index
                hour, minute = map(int, clock.split(":"))
                departure = datetime.combine(day, time(hour, minute))
                block = AIRPORTS[airport][1]
                arrival = departure + timedelta(minutes=2 * block + rng.choice([60, 75, 90]))
                arrival = arrival.replace(minute=arrival.minute - arrival.minute % 5)
                for direction, scheduled, offset in (("departures", departure, 0), ("arrivals", arrival, 1)):
                    flight_id += 1
                    flight = Flight(direction, flight_id, number + offset, airline, airport, scheduled, rng, day_factor)
                    record = flight.record(readings, end)
                    if record is None:
                        continue
                    on_board[direction][flight.span[0]] += 1
                    on_board[direction][flight.span[1]] -= 1
                    content = contents.setdefault(scheduled.date(), empty_day())
                    content[direction][flight.id] = record
        day += timedelta(days=1)

    for day, content in contents.items():
        archive.write_day(day, content)
    by_day: dict[date, list[str]] = {}
    counts = {"arrivals": 0, "departures": 0}
    for index, reading in enumerate(readings):
        for direction in counts:
            counts[direction] += on_board[direction][index]
        moment = reading.replace(tzinfo=TEHRAN)
        by_day.setdefault(reading.date(), []).append(
            json.dumps({"at": timestamp(moment), **counts, "persian": rng.random() > 0.01})
        )
    for day, lines in by_day.items():
        for calendar in ("gregorian", "jalali"):
            path = archive.readings_path(day, calendar)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return archive

