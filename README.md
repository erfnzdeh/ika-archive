# IKA Flight Board Archive

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25013375.svg)](https://doi.org/10.5281/zenodo.25013375)
[![Board readings](https://github.com/erfnzdeh/ika-archive/actions/workflows/poll.yml/badge.svg?branch=main)](https://github.com/erfnzdeh/ika-archive/actions/workflows/poll.yml)
[![Last reading](https://img.shields.io/github/last-commit/erfnzdeh/ika-archive?path=readings&label=last%20reading)](https://github.com/erfnzdeh/ika-archive/commits/main/readings)
[![Tests](https://github.com/erfnzdeh/ika-archive/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/erfnzdeh/ika-archive/actions/workflows/tests.yml)
[![All airports on Hugging Face](https://img.shields.io/badge/Hugging%20Face-all%20airports-FFD21E?logo=huggingface)](https://huggingface.co/datasets/P14H/iran-flight-boards)
[![All airports on Kaggle](https://img.shields.io/badge/Kaggle-all%20airports-20BEFF?logo=kaggle)](https://www.kaggle.com/datasets/erfanzadeh/iran-flight-boards)
[![Board data: CC BY 4.0](https://img.shields.io/badge/board%20data-CC%20BY%204.0-lightgrey)](LICENSE-DATA.md)
[![Code: MIT](https://img.shields.io/badge/code-MIT-blue)](LICENSE)

This repository archives the flight board of Imam Khomeini International Airport (IKA, OIIE) in Tehran, as published
on the [ikac.ir flight list](https://www.ikac.ir/fa-IR/airport.ikac/5257/page/%D9%84%DB%8C%D8%B3%D8%AA-%D9%BE%D8%B1%D9%88%D8%A7%D8%B2-%D9%87%D8%A7).
A GitHub Actions workflow reads the board every 10 minutes and commits every change.

The board only shows today's flights that are not done yet, and the site keeps no history: a flight disappears once it
has left or its passengers are out, and there is no way to ask for an earlier day. This repository is that history.

**Dashboard:** delay statistics computed from the archive (by airline, route, hour and flight number, how delays
carry over from flight to flight, how far the board can be trusted, a live board and more) are published at
[airpor.ir](https://airpor.ir/) and updated after every reading. See
[`dashboard/`](dashboard).

**RSS:** [airpor.ir/feed.xml](https://airpor.ir/feed.xml) has every delay, cancellation and time change, and
[airpor.ir/feeds/listed.xml](https://airpor.ir/feeds/listed.xml) has every newly listed flight.
[airpor.ir/feeds/live.xml](https://airpor.ir/feeds/live.xml) has one item for each disrupted flight that changes
with the flight, for bots that edit their posts (it runs the Telegram channel
[@IKA_Board](https://t.me/IKA_Board)). There is also a
feed for each flight number (`https://airpor.ir/feeds/flights/IRB9700.xml`), airline and airport; find them on the
[RSS Feeds page](https://airpor.ir/#feeds).

## Table of Contents

- [Structure](#structure)
    * [`{year}/{month}/{day}` file model](#yearmonthday-file-model)
    * [`full` file model](#full-file-model)
    * [History](#history)
    * [Readings](#readings)
    * [Aircraft](#aircraft)
- [Files](#files)
- [Usage](#usage)
- [Backups](#backups)
- [Caveats](#caveats)
- [Citation](#citation)
- [Development](#development)
- [License](#license)

## Structure

The repository has two data directories, `gregorian` and `jalali`. A day file is the same in both; only its path
differs. The `readings` directory logs every reading of the board, and the `aircraft` directory says which aircraft
flew each flight, both in the same two calendars.

```text
├── gregorian
│   └── {year}
│       └── {month}
│           ├── full -> every day in that month
│           └── {day}
├── jalali
│   └── {year}
│       └── {month}
│           ├── full -> every day in that month
│           └── {day}
├── readings
│   ├── gregorian
│   │   └── {year}/{month}/{day} -> every reading made on that day
│   └── jalali
│       └── {year}/{month}/{day}
├── aircraft
│   ├── gregorian
│   │   └── {year}/{month}/{day} -> the aircraft of that day's flights
│   ├── jalali
│   │   └── {year}/{month}/{day}
│   ├── live/{year}/{month}/{day} -> what AirLabs saw in the air that day
│   └── sources -> the adsb.lol days that were read
├── ika_archive -> the scripts that update and back up the archive (see Development)
├── dashboard -> the delay statistics website (see dashboard/README.md)
└── tests
```

> The archive starts on 2026/12/09 (1405/09/18). There are no yearly `full` files: a year of flights would pass
> GitHub's 100 MB limit for one file. Use the release files for longer spans.

### `{year}/{month}/{day}` file model

A day file holds the flights **scheduled** on that day, keyed by the board's flight `id`. A flight delayed past
midnight stays in the day it was scheduled for.

```text
{
  "arrivals": {
    "{id}": {
      "flight_number": <string>,           // ICAO-style, e.g. "IRB9791"
      "iata_code": <string>,               // IATA-style, e.g. "B99791"
      "airline": {"en": <string>, "fa": <string>},
      "airport": {"en": <string>, "fa": <string>},   // where the flight comes from
      "terminal": {"en": <string>, "fa": <string>},  // "One" / "یک", "Salam" / "سلام"
      "scheduled": <datetime>,
      "estimated": <datetime>,
      "actual": <datetime>,
      "dispatch_status": {"en": <string>, "fa": <string>},  // "On Time", "Delayed", "Arrived", ...
      "remark": {"en": <string>, "fa": <string>},           // "Landed", "Passport Inspection", ...
      "flight_status": <string>,           // "Operational"
      "type": <string>,                    // "operational"
      "belt": <string>,                    // baggage belt
      "first_seen": <timestamp>,
      "last_seen": <timestamp>,            // null while the flight is on the board
      "gone_at": <timestamp>,              // null while the flight is on the board
      "history": [<change>, ...]
    }
  },
  "departures": {
    "{id}": {
      ...the same fields, without "belt", and "airport" is the destination, plus:
      "airport_two": {"en": <string>, "fa": <string>},     // a second destination, when there is one
      "gate": <string>,
      "check_in_text": <string>,           // check-in counters, e.g. "138-140"
      "chute_text": <string>,              // baggage chute
      "check_in_start": <datetime>,
      "check_in_end": <datetime>,
      "gate_end": <datetime>
    }
  }
}
```

- Every `<datetime>` is Tehran local time without an offset, as the board gives it: `2026-12-09T15:00:00`. The board
  splits each one into a date and a time; the archive joins them.
- `first_seen`, `last_seen` and `gone_at` are readings of the board, as Tehran time with its offset:
  `2026-12-09T15:01:19+03:30`. `first_seen` is the first reading that showed the flight. While the flight is on the
  board, `last_seen` and `gone_at` are `null`. At the first reading that no longer shows it, `gone_at` is set to that
  reading and `last_seen` to the reading before it, so the flight left the board between the two. Some flights of
  2026/12/09 (1405/09/18) left the board before the readings log started and keep the `last_seen` they had.
- An empty value is `null`. A name has `null` for a language the board left empty.
- Fields the board adds in the future are kept as they come, after the known ones.

### `full` file model

Every month directory has a `full` file with every day of that month (so far, for the current month). It is written
without whitespace.

```text
{
  "{date}": <day file>
}
```

`{date}` is `YYYY/MM/DD` in the directory's calendar.

### History

Each time a reading differs from the stored state of a flight, the difference is appended to its `history`:

```json
{
  "at": "2026-12-09T15:41:02+03:30",
  "changes": {
    "estimated": ["2026-12-09T16:10:00", "2026-12-09T16:25:00"],
    "dispatch_status": [{"en": "On Time", "fa": "به‌ موقع"}, {"en": "Delayed", "fa": "تاخیر دارد"}]
  }
}
```

Each change is `[old, new]`, so the state of a flight at any reading can be rebuilt from its current state going back,
or from its first state going forward. A flight that comes back to the board after it was marked as gone gets a change
that sets `last_seen` and `gone_at` back to `null`.

### Readings

`readings/{calendar}/{year}/{month}/{day}` lists every successful reading of the board made on that day (Tehran time),
oldest first, one JSON object per line:

```json
{"at": "2026-12-09T15:04:28+03:30", "arrivals": 23, "departures": 12, "persian": true}
```

`arrivals` and `departures` count the flights on the board at that reading, and `persian` says whether the Persian
board was read too. The file shows how often the board was really read, so the gaps GitHub leaves between scheduled
runs can be measured, and its last line says how fresh the archive is.

A reading that shows less than half of the flights of the reading before it is not trusted to mark the missing
flights as gone, since ikac.ir may have answered with part of the board. They get their `last_seen`, and `gone_at` stays
`null` until the next reading: if that does not show them either, `gone_at` is set to the first reading without them.

### Aircraft

The board does not say which aircraft flies a flight, so tail numbers come from networks that receive the signals
aircraft broadcast: the daily history of [adsb.lol](https://www.adsb.lol/), and [AirLabs](https://airlabs.co/) for some
of the departures adsb.lol does not hear. Flights that still have no aircraft the day after are looked up in
the flight history of [Flightradar24](https://www.flightradar24.com/), and then in [Flightera](https://www.flightera.net/).
`aircraft/{calendar}/{year}/{month}/{day}` has the same keys as the day file:

```text
{
  "arrivals": {
    "{id}": {
      "flight_number": <string>,
      "registration": <string>,            // the tail number, e.g. "EP-IJC"; null if unknown
      "type": <string>,                    // ICAO type code, e.g. "A332"; null if unknown
      "icao24": <string>,                  // the transponder's address, e.g. "732543"
      "tracked_from": <timestamp>,         // when the aircraft was heard with this flight number
      "tracked_to": <timestamp>,
      "sources": [<string>]                // who named it: "adsb.lol", "airlabs", "flightradar24", "flightera"
    }
  },
  "departures": {...}
}
```

- **A flight that is missing was not heard.** adsb.lol has no receivers near Tehran, so it recognizes a flight at the
  other end of its route. On 2026/12/12 that worked for every Istanbul flight and for none to or from Najaf or Kabul:
  about 6 in 10 flights overall.
- **Flights to and from Iraq and Afghanistan** mostly come from Flightradar24, which has receivers near Tehran and
  Najaf. From 2026/12/09 to 2026/12/13 it raised the Najaf flights with an aircraft from 13 to 66 of 85, and those to
  Kabul from 4 to 8 of 9. It is asked once a day about the flights of the last three days that still have none, and
  Flightera after it. Only flights they tracked or saw land are used, not planned aircraft.
- AirLabs hears some aircraft for a few minutes after they leave Tehran. On the evening of 2026/12/13 it listed 4 of 8
  departures, one of two to Najaf, and none of the 6 arrivals. So it is only asked about departures: after the first
  reading of the board that says a flight took off, and once more if it did not list the flight. A free key allows
  1,000 queries a month, and flights to Iraq and Afghanistan go first. What it saw is in
  `aircraft/live/{year}/{month}/{day}` (Gregorian), one line per query.
- A flight is matched by the callsign its aircraft broadcast (the board's `flight_number`) near the time on the board.
  Nothing is guessed from the schedule or from the return flight.
- adsb.lol does not know the registration of every Iranian aircraft. Iranian transponder addresses encode the letters
  after `EP-`, so those are worked out from `icao24`.
- A day is added the morning after, when adsb.lol has published it.
- To run this in a fork, add an [AirLabs key](https://airlabs.co/signup) as the repository secret `AIRLABS_KEY`.
  Without it, only adsb.lol is used. `AIRLABS_KEY_2` is optional and takes over when the first key is refused.
  A [Flightera key](https://www.flightera.net/en/data/docs) goes in `FLIGHTERA_KEY`; its free plan is enough.

## Files

Every night (after 00:15 Tehran time) the daily workflow publishes these release files:

- `flights.csv`: one row per flight, in its last state, with English and Persian names in separate columns
- `changes.csv`: one row per changed value (`direction, id, date, flight_number, at, field, from, to`)
- `aircraft.csv`: one row per flight whose aircraft is known (`direction, id, date, flight_number, registration,
  aircraft_type, icao24, tracked_from, tracked_to, sources`; several `sources` are separated by `;`). The newest day's
  aircraft follow a day later. It is a file of its own because it has [other licenses](LICENSE-DATA.md). Until
  2026/12/31 its first columns were in `flights.csv`
- `{calendar}_all.min.json`: every day, keyed by date
- `{calendar}_31days.min.json`: the last 31 days
- `{calendar}_7days.min.json`: the last 7 days

This archive and those of [38 other airports in Iran](https://github.com/airpor-ir) are also one dataset, as CSV and
Parquet, on [Hugging Face](https://huggingface.co/datasets/P14H/iran-flight-boards) and
[Kaggle](https://www.kaggle.com/datasets/erfanzadeh/iran-flight-boards).

`{calendar}` is `gregorian` or `jalali`. Only the 10 newest releases are kept, so always ask for the latest one:

```bash
curl -Ls https://github.com/erfnzdeh/ika-archive/releases/latest/download/flights.csv
```

The same files are on the `data` branch, which always has a single commit. Use it if the release links give you CORS
errors:

```text
https://raw.githubusercontent.com/erfnzdeh/ika-archive/data/flights.csv
https://cdn.jsdelivr.net/gh/erfnzdeh/ika-archive@data/gregorian_7days.min.json
```

## Usage

```bash
# == Bash + jq: today's delayed departures ==
curl -s https://raw.githubusercontent.com/erfnzdeh/ika-archive/main/gregorian/2026/12/09 |
  jq '.departures[] | select(.dispatch_status.en == "Delayed") | {flight_number, airport: .airport.en, scheduled, estimated}'
```

```python
# == Python: one day ==
import requests

day = requests.get('https://raw.githubusercontent.com/erfnzdeh/ika-archive/main/jalali/1405/09/18').json()
for flight_id, flight in day['arrivals'].items():
    print(flight['flight_number'], flight['airport']['fa'], flight['scheduled'], flight['actual'])
```

```python
# == pandas: every flight so far ==
import pandas as pd

flights = pd.read_csv('https://github.com/erfnzdeh/ika-archive/releases/latest/download/flights.csv',
                      parse_dates=['scheduled', 'estimated', 'actual'])
flights['delay'] = flights['actual'] - flights['scheduled']

# With the aircraft:
aircraft = pd.read_csv('https://github.com/erfnzdeh/ika-archive/releases/latest/download/aircraft.csv')
flights = flights.merge(aircraft.drop(columns='flight_number'), how='left', on=['date', 'direction', 'id'])
```

## Backups

`backup.yml` keeps copies of the archive outside GitHub, so it outlives the repository or the account:

| Where | When | What |
|---|---|---|
| [Software Heritage](https://archive.softwareheritage.org/browse/origin/?origin_url=https://github.com/erfnzdeh/ika-archive) | weekly | the git repository with its full history (a "Save Code Now" request) |
| [Internet Archive](https://archive.org/search?query=identifier%3Aika-flight-board-archive-%2A) | weekly | a snapshot as its own item, `ika-flight-board-archive-{YYYYMMDD}`, plus Wayback Machine captures of the dashboard and the `data` branch files |
| Zenodo | monthly | the same snapshot as a new version of one record, so every version shares one concept DOI |

A snapshot holds `ika-archive.zip` (the repository), `ika-archive.bundle` (a git bundle with the full history:
`git clone ika-archive.bundle`), the release files, `SHA256SUMS` and `snapshot.json` (date, commit, sizes and hashes).
Zenodo versions are permanent, so they are kept monthly. A target whose secrets are not set is skipped with a warning
on the run's summary page. Run the workflow by hand from the Actions tab to back up now, to one target or all.

To set it up, add these in **Settings > Secrets and variables > Actions**:

- **Software Heritage** works without anything. A `SWH_TOKEN` secret (an API token from
  [archive.softwareheritage.org](https://archive.softwareheritage.org/oidc/profile/)) raises the rate limit.
- **Internet Archive**: the `IA_ACCESS_KEY` and `IA_SECRET_KEY` secrets, from
  [archive.org/account/s3.php](https://archive.org/account/s3.php). The `IA_ITEM_PREFIX` (default
  `ika-flight-board-archive`) and `IA_COLLECTION` (default `opensource_media`) variables change where items go.
- **Zenodo**: a `ZENODO_TOKEN` secret, a personal access token with the `deposit:write` and `deposit:actions` scopes
  from [zenodo.org/account/settings/applications](https://zenodo.org/account/settings/applications/). Then make the
  first version once: run the workflow by hand with target `zenodo` and `zenodo_create` ticked. It publishes a record
  from [`.zenodo.json`](.zenodo.json) and prints its id; save that id as the `ZENODO_DEPOSITION_ID` variable, and
  every later run publishes a new version of that record, with the metadata `.zenodo.json` has by then. To try it first, set the `ZENODO_URL` variable to
  `https://sandbox.zenodo.org` with a sandbox token.

The same steps run locally, with the secrets as environment variables:

```bash
uv run python -m ika_archive backup snapshot           # write the snapshot to backup/
uv run python -m ika_archive backup software-heritage
uv run python -m ika_archive backup internet-archive   # needs IA_ACCESS_KEY and IA_SECRET_KEY
uv run python -m ika_archive backup zenodo             # needs ZENODO_TOKEN and ZENODO_DEPOSITION_ID (or --create)
```

## Caveats

- **Readings are 10 minutes apart at best.** GitHub only starts a few of the scheduled runs a day, so a Cloudflare
  Worker ([`trigger/`](trigger)) starts the workflow every 10 minutes. `watch.yml` fails if the board was hardly read in the last three hours. A
  change that comes and goes between two readings is not recorded, and a flight that appears and leaves the board
  between readings is missed. The `readings` files show when the board was really read.
- **A missed day cannot be filled in.** The board only has today. `verify` lists days with no flights.
- **The data is what the board shows.** Times are as published by IKAC, and `actual` is often empty for flights that
  left the board quickly.
- **The board's `id`** is IKAC's number for the flight on the board; it is not a flight number and may not be unique
  across years.

## Citation

> Erfanzadeh, P. (2026). *IKA Flight Board Archive* [Data set]. Zenodo. https://doi.org/10.5281/zenodo.25013375

That DOI stands for all versions. For work that others should be able to repeat, cite the DOI of the monthly version you
used, which Zenodo lists on [the same page](https://doi.org/10.5281/zenodo.25013375). GitHub's "Cite this repository"
button reads [`CITATION.cff`](CITATION.cff).

## Development

The archive is maintained by the `ika_archive` package, run with [uv](https://docs.astral.sh/uv/):

```bash
uv sync
uv run python -m ika_archive poll                          # read the board once and update the day files
uv run python -m ika_archive poll --count 6 --interval 600 # six readings, 10 minutes apart
uv run python -m ika_archive aggregate                     # rewrite the monthly full files
uv run python -m ika_archive aircraft                      # look up the aircraft of every day not read yet (2.5 GB each)
AIRLABS_KEY=... uv run python -m ika_archive look            # ask AirLabs, if a flight just took off
FLIGHTERA_KEY=... uv run python -m ika_archive flightera     # ask Flightera about flights without aircraft
uv run python -m ika_archive flightradar24                 # the same at Flightradar24, which needs no key
uv run python -m ika_archive verify                        # check the day files and that both calendars agree
uv run python -m ika_archive fresh                         # fail if the board was hardly read in the last hours
uv run python -m ika_archive artifacts                     # write the release files to artifact/
uv run python -m ika_archive stats                         # write the delay statistics to stats/
uv run python -m ika_archive backup snapshot               # write a backup snapshot to backup/ (see Backups)
uv run pytest
```

The board is read from the endpoint the ikac.ir page itself uses
(`/fa-IR/airport.ikac/5257/16027/Modules/ModuleViewer/Render?lang={en|fa}`). It answers with JSON whose `data` field
is a `<script>` holding a JavaScript object literal; `ika_archive/source.py` converts it to JSON. If the
flights are missing from the answer, `poll` logs the start of it and asks again, up to three times in all. ikac.ir has
spells of answering "no records found" while the board is full; the second attempt then reads the English board from the
HTML of the page itself. If the flights are still missing, or the layout changed, `poll` exits with an error instead of
storing bad data. A reading without the Persian board, or without a flight on it, keeps the Persian names stored before
as long as the English ones are the same.

**The trigger.** GitHub starts many scheduled runs hours late or not at all, so the Cloudflare Worker `ika-poll-trigger` in
[`trigger/`](trigger) starts all of them. It runs every minute, and [`timetable.js`](trigger/src/timetable.js) says what is
due. Only `poll.yml` and `watch.yml` have a schedule on GitHub as well, in case the Worker stops. Its `GITHUB_TOKEN`
secret is a fine-grained token of this repository with **Actions: Read and write**. After a change, run `npm install` and
`npx cf deploy` in that directory; `node --test trigger/trigger.test.mjs` runs its tests.

Set `IKA_ARCHIVE_USER_AGENT` to change the User-Agent sent to ikac.ir.

## License

- **Code:** [MIT](LICENSE).
- **Flight board data:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The flights are published by Imam
  Khomeini Airport City Company (IKAC); the license covers this compilation of them.
- **Aircraft data** (the `aircraft` directory and `aircraft.csv`): **not CC BY**. It has the terms of its sources:
  [adsb.lol](https://www.adsb.lol/) under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/), and
  [AirLabs](https://airlabs.co/), [Flightradar24](https://www.flightradar24.com/) and
  [Flightera](https://www.flightera.net/) under their own terms. The `sources` of each aircraft say which.

[`LICENSE-DATA.md`](LICENSE-DATA.md) has the details.
