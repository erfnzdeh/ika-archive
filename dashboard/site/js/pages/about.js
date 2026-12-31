import { el, panel } from "../ui.js";
import { heading } from "./common.js";
import { qualityPanels } from "./quality.js";

export default function about(main, { data }) {
  main.append(heading("Data and methods", "Where the numbers come from, how complete they are, how each one is defined, and what they cannot tell you."));
  const s = data.summary;
  main.append(
    panel(
      "Source",
      el("div", {
        class: "prose",
        html: `
<p>Imam Khomeini Airport City Company (IKAC) publishes a flight board on <a href="https://www.ikac.ir/">ikac.ir</a> showing today's arrivals and departures that are not done yet. The site keeps no history: a flight disappears once it has left or its passengers are out. A GitHub Actions job reads the board (in English and in Persian) every 10 minutes and stores every change in the <a href="https://github.com/erfnzdeh/ika-archive">ika-archive</a> repository. This dashboard is built from that archive after every reading.</p>
<p>The archive started on <b>${s.archive.first_day || "n/a"}</b> and holds <b>${s.archive.flights.toLocaleString("en-US")}</b> flights over ${s.archive.days} days. The flight-level views cover the last ${data.windowDays} days; monthly and all-time figures cover the whole archive.</p>`,
      }),
    ),
  );
  main.append(...qualityPanels(data));
  main.append(
    panel(
      "Definitions",
      el("div", {
        class: "prose",
        html: `
<dl class="defs">
<dt>Scheduled time</dt><dd>The time printed on the board as scheduled, in Tehran local time (UTC+03:30; Iran has no daylight saving). Days, hours and weekdays always refer to it. A flight delayed past midnight stays on the day it was scheduled.</dd>
<dt>Delay</dt><dd>Minutes from the scheduled time to the flight's final time, taken in this order: (1) the <b>actual</b> time on the board; (2) the last <b>estimated</b> time the board showed; (3) zero, while the flight is on the board, if it shows neither time and calls the flight on time. A flight that left the board without any time has no delay and is not counted. Negative delays are early flights.</dd>
<dt>Completed</dt><dd>A flight whose delay is final: it has an actual time, or it left the board with an estimated one.</dd>
<dt>On time</dt><dd>Delay under ${s.on_time_minutes} minutes, the threshold used by airlines and regulators worldwide. Early flights are on time.</dd>
<dt>Typical delay</dt><dd>The median: half of the flights were later, half were not.</dd>
<dt>Worst 1 in 10</dt><dd>The 90th percentile: one flight in ten was at least this late.</dd>
<dt>Allow for</dt><dd>The 80th percentile: 4 in 5 flights were at most this late.</dd>
<dt>Cancelled / diverted</dt><dd>A flight whose status, remark or flight status mentions a cancellation or diversion. They have no delay. The cancellation rate is cancelled flights over cancelled plus completed flights.</dd>
<dt>Airline</dt><dd>The letters of the ICAO flight number (IRB9700 is IRB, Iran Airtour). Names are the most common English name the board used for that code.</dd>
<dt>Period</dt><dd><i>Last N days</i> covers flights scheduled in the N &times; 24 hours before the last board reading, not calendar days.</dd>
<dt>What the board said</dt><dd>The delay it showed at the last reading at least 6, 3, 1 or 0 hours before the scheduled time. Flights not yet listed, or already landed or gone by then, are left out. A flight called delayed without a new time counts as 15 minutes late.</dd>
<dt>Aircraft</dt><dd>The tail number, from networks that receive the signals aircraft broadcast (adsb.lol, AirLabs, Flightradar24, Flightera). It is looked up the day after. Flights nobody heard have none.</dd>
<dt>Turnaround</dt><dd>From the final time of an arrival to that of the next flight of the same aircraft, if that is a departure due within 24 hours. If a flight in between has no known aircraft, the turnaround looks longer than it was.</dd>
<dt>Trip out and back</dt><dd>A departure and an arrival of the same airline from the same city within 24 hours, whose numbers are an even one and the next odd one (IRB9700 / IRB9701).</dd>
<dt>Likely time</dt><dd>On the Live Board: the board's own time once it shows 15 minutes of delay or more. Before that, for a return, the delay its outbound flight left with, less the median this flight number made up on earlier trips; for others, the median delay of the flight number. It takes at least 5 earlier flights. The outbound flight also overrules a delay shown by the board if it points to 30 minutes more.</dd>
</dl>`,
      }),
    ),
  );
  main.append(
    panel(
      "Statistics",
      el("div", {
        class: "prose",
        html: `
<p>Flight delays are heavily skewed: most flights are a little late and a few are hours late. The dashboard therefore leads with the <b>median</b> (the middle flight) and percentiles, and shows the mean alongside it. A mean well above the median means a few very long delays.</p>
<ul>
<li><b>On-time share intervals</b> are Wilson score 95% intervals, which behave well for small groups and for shares near 0% or 100%.</li>
<li><b>Median intervals</b> are distribution-free 95% intervals from order statistics (the binomial method). They are shown from 10 completed flights.</li>
<li><b>What a delay depends on</b> is &epsilon;&sup2; of a Kruskal-Wallis test: the share of the variation in the ranks of the delays that a grouping accounts for, corrected for the number of groups. It describes the flights in the archive; it does not prove a cause.</li>
<li><b>Same routes comparison</b>: the difference in on-time share between an airline and all others within each route and direction, pooled with Mantel-Haenszel weights. Only routes where the others have 10 flights or more count.</li>
<li><b>The Likely time</b> is checked by going back through the archive and giving it only what was known an hour before each flight.</li>
<li>Groups with fewer than 10 completed flights are marked <i>low n</i>. With many airlines and routes, some differences will appear by chance.</li>
</ul>`,
      }),
    ),
  );
  main.append(
    panel(
      "Caveats",
      el("div", {
        class: "prose",
        html: `
<ul>
<li><b>Readings are 10 minutes apart at best.</b> Times derived from readings (notice, time on the board) are accurate to about 10 minutes.</li>
<li><b>The board is the only source of times.</b> They are as IKAC published them. Whether <i>actual</i> means at the gate or on the runway is not stated; if departures are timed at take-off, taxiing is part of their delay.</li>
<li><b>The board shows the day's remaining flights only.</b> A flight that appeared and left between two readings is missing from the archive.</li>
<li><b>Not official statistics.</b> These figures are not published or endorsed by IKAC, the airlines or the Civil Aviation Organization.</li>
</ul>`,
      }),
    ),
  );
  main.append(
    panel(
      "Data downloads",
      el("div", {
        class: "prose",
        html: `
<ul>
<li>Every flight in its last state: <a href="https://github.com/erfnzdeh/ika-archive/releases/latest/download/flights.csv">flights.csv</a>; every recorded change: <a href="https://github.com/erfnzdeh/ika-archive/releases/latest/download/changes.csv">changes.csv</a>; the aircraft that flew them: <a href="https://github.com/erfnzdeh/ika-archive/releases/latest/download/aircraft.csv">aircraft.csv</a> (updated nightly).</li>
<li>The files behind this page: <a href="data/facts.json">facts.json</a> (one row per flight, last ${data.windowDays} days), <a href="data/summary.json">summary.json</a> (daily, monthly and airline summaries, readings log), <a href="data/live.json">live.json</a> (the current board).</li>
<li>The raw archive, its format and the code: <a href="https://github.com/erfnzdeh/ika-archive">github.com/erfnzdeh/ika-archive</a>.</li>
<li>To cite the data: <a href="https://doi.org/10.5281/zenodo.25013375">doi.org/10.5281/zenodo.25013375</a>. The flights are under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>; the aircraft have <a href="https://github.com/erfnzdeh/ika-archive/blob/main/LICENSE-DATA.md">the terms of their sources</a>.</li>
</ul>
<p class="muted">Data built ${data.generatedAt.replace("T", " ")} Tehran time.</p>`,
      }),
    ),
  );
}
