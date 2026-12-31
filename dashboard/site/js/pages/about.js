import { el, panel } from "../ui.js";
import { heading } from "./common.js";

export default function about(main, { data }) {
  main.append(heading("Methodology", "Where the numbers come from, how each one is defined, and what they cannot tell you."));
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
  main.append(
    panel(
      "Definitions",
      el("div", {
        class: "prose",
        html: `
<dl class="defs">
<dt>Scheduled time</dt><dd>The time printed on the board as scheduled, in Tehran local time (UTC+03:30; Iran has no daylight saving). Days, hours and weekdays always refer to it. A flight delayed past midnight stays on the day it was scheduled.</dd>
<dt>Delay</dt><dd>Minutes from the scheduled time to the flight's final time, taken in this order: (1) the <b>actual</b> time on the board; (2) the last <b>estimated</b> time the board showed; (3) zero, while the flight is on the board, if it shows neither time and calls the flight on time. A flight that left the board without any time has no delay and is not counted. Negative delays are early flights. The filter <i>Delay from: Actual times only</i> restricts every delay statistic to case (1).</dd>
<dt>Completed</dt><dd>A flight whose delay is final: it has left the board, or it has an actual time. Flights still waiting are excluded from delay statistics but counted as scheduled.</dd>
<dt>On time</dt><dd>Delay under ${s.on_time_minutes} minutes, the threshold used by airlines and regulators worldwide. Early flights are on time.</dd>
<dt>Cancelled / diverted</dt><dd>A flight whose status, remark or flight status mentions a cancellation or diversion. They have no delay. The cancellation rate is cancelled flights over cancelled plus completed flights.</dd>
<dt>Airline</dt><dd>The letters of the ICAO flight number (IRB9700 is IRB, Iran Airtour). Names are the most common English name the board used for that code.</dd>
<dt>Route</dt><dd>The other airport of the flight: the origin of an arrival or the destination of a departure.</dd>
<dt>Rolling window</dt><dd><i>Last N days</i> covers flights scheduled in the N &times; 24 hours before the last board reading, not calendar days.</dd>
<dt>Notice</dt><dd>For a delayed flight (15+ minutes): the time between the first reading that showed a delay (an estimate 15+ minutes late or the status Delayed) and the scheduled time. Negative means the delay first appeared after the scheduled time.</dd>
<dt>Revisions</dt><dd>How many times the estimated time changed while the flight was on the board.</dd>
<dt>Creep</dt><dd>Final delay minus the delay the board showed when the flight first appeared.</dd>
<dt>Estimate error</dt><dd>Actual time minus the last estimate shown before the actual time appeared.</dd>
<dt>Paired flights</dt><dd>Two flights by the same airline to and from the same airport whose numbers form a rotation pair, an even number and the next odd one (IRB9700 / IRB9701), the second within 24 hours of the first. Used to see how a delay carries over to the next leg.</dd>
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
<li><b>Percentiles</b> use linear interpolation between ordered values (the same rule in the archive's Python code and in this page).</li>
<li><b>On-time share intervals</b> are Wilson score 95% intervals, which behave well for small groups and for shares near 0% or 100%.</li>
<li><b>Median intervals</b> are distribution-free 95% intervals from order statistics (the binomial method). They are shown from 10 completed flights.</li>
<li><b>Changes between periods</b> use the two-sided <b>Mann-Whitney U test</b> (normal approximation with tie and continuity correction), which compares whole distributions without assuming a shape. Stars: * p &lt; 0.05, ** p &lt; 0.01, *** p &lt; 0.001. The effect size shown is the probability that a random flight from one group is later than one from the other.</li>
<li><b>Hour of day vs delay</b> uses Spearman's rank correlation.</li>
<li><b>Paired flights</b> are summarised with an ordinary least-squares line; its slope is the extra minutes on the second leg per minute on the first.</li>
<li>Groups with fewer than 10 completed flights are marked <i>low n</i>. With dozens of airlines and routes, some "significant" differences will appear by chance; treat single stars on small groups with care.</li>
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
<li><b>Readings are 10 minutes apart at best.</b> Times derived from readings (notice, time on the board) are accurate to about 10 minutes. GitHub sometimes delays or skips scheduled runs; see <a href="#quality">Data quality</a>.</li>
<li><b>The board is the only source.</b> Times are as IKAC published them. The board often drops departures without an actual time, so most departure delays come from the last estimate, which may differ from the real take-off or pushback time.</li>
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
