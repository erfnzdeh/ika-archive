# IKA Delay Dashboard

A static website with delay statistics for Imam Khomeini International Airport, built from this repository's archive
of the airport's flight board. It is published on GitHub Pages at
[airpor.ir](https://airpor.ir/) and rebuilt after every reading of the board
(about every 10 minutes).

## Pages

- **Overview**: the at-a-glance figures, delay by rolling window (last 24 hours, 3, 7, 14, 30 and 90 days) with
  confidence intervals and a test against the previous window, daily trend, on-time share, delay distribution,
  longest delays and a monthly summary.
- **Airlines**: a league table (on-time share, median, mean, P90, cancellations, estimate revisions, notice, change
  against the previous window, 30-day sparkline), a matrix of every airline across the rolling windows, box plots,
  cumulative distributions, a daily chart per airline, and airline by hour and by weekday heatmaps.
- **Time of Day**: median delay by scheduled hour for the last 3, 7 and 30 days, delay spread and volume by hour, a
  weekday by hour heatmap (the week starts on Saturday), and rank-based tests of whether the hour matters.
- **Routes**: delays by origin or destination, terminal comparison, and a route by airline heatmap.
- **Flight Numbers**: the record of any flight number, the most and least reliable flights, and how a delay carries
  over between paired flights (IRB9700 out, IRB9701 back).
- **Announcements**: how much notice passengers get of a delay, how often the estimate changes, how far the final delay
  ends up from the first one shown, and how accurate the last estimate is.
- **Live Board**: the board at the last reading, with every change the archive saw for each flight.
- **Day View**: a timeline of every flight on one day.
- **RSS Feeds**: the feed of all disruptions, the feed of newly listed flights, and the feeds of each flight number, airline and airport.
- **Data Quality**: readings per day, gaps, how each delay was measured, and the status values the board uses.
- **Methodology**: definitions, statistical methods and caveats.

Every page except Live Board, RSS Feeds, Data Quality and Methodology follows the filter bar: period, direction,
terminal, airline, and whether to use only flights with an actual time. The state is kept in the URL, so a filtered view
can be linked to.

## RSS feeds

[`ika_archive/feeds.py`](../ika_archive/feeds.py) turns the history of the flights into RSS 2.0 feeds:

| Feed | Items |
|---|---|
| `feed.xml` | disruptions at the airport: delays, earlier times, reschedulings, cancellations, diversions |
| `feeds/listed.xml` | every flight once, when it first appears on the board (about 65 a day, mostly in the evening) |
| `feeds/live.xml` | one item for each disrupted flight, changed as the flight changes until it departs or lands: its status, times and history, in HTML. For bots that edit their posts, such as a Telegram channel's; a feed reader shows each item once |
| `feeds/airlines/{code}.xml` | the disruptions of one airline, by ICAO code (`IRB`) |
| `feeds/airports/{name}.xml` | the disruptions of flights to and from one airport (`istanbul`, `mazar-i-sharif`) |
| `feeds/flights/{flight number}.xml` | one flight number (`IRB9700`): its disruptions, plus listed, check-in open, boarding, gate changes, departed or landed |

`feeds/index.json` lists them. Like the data files, they are built into the Pages deployment and never committed.

- **Only news makes an item.** The board changes over 300 times a day, mostly routine remarks. A time change is an item
  when the expected time is 15 minutes or more from the one last announced.
- **An item never changes.** Readers show an item once per `guid`, so each one is decided only from what the board had
  shown by that reading, and its text is what the board said then. Its `guid` is the flight and the reading. Changing
  the rules in `flight_events` can add items to the past 14 days, which subscribers then see as new.
- **Every item has its own link.** Some readers compare links and drop what follows the `#`, so the link carries an
  `?item=` query that the site ignores.
- **Both codes are named.** The board's flight number (`IRA718`) names the feed; the code on the ticket (`IR718`) is in
  the titles and in the lookup of the RSS Feeds page.
- **Categories** are the kind of event, the direction, the airline and the airport, for readers that can filter.
- **One item for each flight and reading.** If several things changed, the most important one is the title and the others
  are in the text.
- **Short stages are left out.** "Ready to Land", "Passport Inspection" and the like last 10 to 30 minutes. The board is
  read every 10 minutes, GitHub Pages caches files for another 10, and readers poll on their own schedule.
- **Leaving the board is not an item**, since a gap between readings looks the same.
- Feeds go back 14 days, up to 200 items, which is about three days of `feeds/listed.xml`. A flight number, airline or
  airport with nothing recent keeps an empty feed, so its address keeps working.

## How it is built

The numbers are computed in Python by [`ika_archive/stats.py`](../ika_archive/stats.py), which reduces the day files
to three JSON files:

- `facts.json`: one row per flight of the last 90 days, with its delay, how the delay was measured, estimate
  revisions, notice and so on. The browser filters and aggregates these rows.
- `summary.json`: daily, monthly and per-airline aggregates of the whole archive, and the readings log per day.
- `live.json`: the flights on the board, with every revision of their estimate.

The rules that decide a flight's delay are documented in that module and on the Methodology page.
`python -m ika_archive stats` writes the same files on their own.

The site itself is plain HTML, CSS and JavaScript modules in [`site/`](site), with no build step and no third-party
libraries: charts are drawn as SVG by [`site/js/charts.js`](site/js/charts.js), and the statistics used in the browser
(percentiles, Wilson intervals, median confidence intervals, Mann-Whitney U, Spearman, least squares) are in
[`site/js/stats.js`](site/js/stats.js). Nothing is loaded from a CDN, so the page works wherever GitHub Pages does.

`python -m dashboard build` copies `site/` to `_site/` and writes the data files to `_site/data/`. The
[Dashboard workflow](../.github/workflows/pages.yml) runs it after every reading and deploys `_site/` to GitHub Pages.
The data files are never committed.

## Development

```bash
uv run python -m dashboard build                        # build _site/ from this repository's archive
python3 -m http.server 8000 -d _site                    # then open http://localhost:8000
```

The real archive starts on 2026/12/09, so for a while most charts have little to show. To see them with weeks of data,
build from a synthetic archive. It simulates the board and the poller (readings every 10 minutes with some skipped,
delays announced and revised, flights leaving the board) and writes the same file format. It is made up, and the
command refuses to write it inside this repository:

```bash
uv run python -m dashboard fake /tmp/ika-fake --days 45
uv run python -m dashboard build --root /tmp/ika-fake --out /tmp/ika-fake/_site
python3 -m http.server 8000 -d /tmp/ika-fake/_site
```

Tests:

```bash
uv run pytest                     # includes dashboard/tests, which build the site from a synthetic archive
node --test dashboard/site/js/stats.test.mjs   # the browser statistics library
```

GitHub Pages must be set to deploy from GitHub Actions (Settings, Pages, Source: GitHub Actions) for the workflow to
publish.
