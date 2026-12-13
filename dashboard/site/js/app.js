// The dashboard: loads the data, draws the tabs and the filter bar, and renders the current page.

import { releaseCharts } from "./charts.js";
import { WINDOWS, load, stamp } from "./data.js";
import { el, h, hideTip, installTooltips, selectControl } from "./ui.js";

import airlines from "./pages/airlines.js";
import about from "./pages/about.js";
import board from "./pages/board.js";
import day from "./pages/day.js";
import feeds from "./pages/feeds.js";
import flights from "./pages/flights.js";
import hours from "./pages/hours.js";
import live from "./pages/live.js";
import overview from "./pages/overview.js";
import quality from "./pages/quality.js";
import routes from "./pages/routes.js";

// filters: which global filters a page uses.
const PAGES = [
  { id: "overview", title: "Overview", module: overview, filters: ["w", "dir", "term", "al", "basis"] },
  { id: "airlines", title: "Airlines", module: airlines, filters: ["w", "dir", "term", "basis"] },
  { id: "hours", title: "Time of Day", module: hours, filters: ["w", "dir", "term", "al", "basis"] },
  { id: "routes", title: "Routes", module: routes, filters: ["w", "dir", "term", "al", "basis"] },
  { id: "flights", title: "Flight Numbers", module: flights, filters: ["w", "dir", "term", "al", "basis"] },
  { id: "board", title: "Announcements", module: board, filters: ["w", "dir", "term", "al"] },
  { id: "live", title: "Live Board", module: live, filters: [] },
  { id: "day", title: "Day View", module: day, filters: ["dir", "term", "al", "basis"] },
  { id: "feeds", title: "RSS Feeds", module: feeds, filters: [] },
  { id: "quality", title: "Data Quality", module: quality, filters: [] },
  { id: "about", title: "Methodology", module: about, filters: [] },
];

const DEFAULTS = { w: "7", dir: "all", term: "all", al: "all", basis: "all" };

let data = null;

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [id, query = ""] = raw.split("?");
  const params = Object.fromEntries(new URLSearchParams(query));
  const page = PAGES.find((p) => p.id === id) || PAGES[0];
  return { page, params };
}

function hashFor(id, params) {
  const kept = Object.entries(params).filter(([k, v]) => v !== undefined && v !== null && v !== "" && DEFAULTS[k] !== v);
  const query = new URLSearchParams(kept).toString();
  return `#${id}${query ? `?${query}` : ""}`;
}

export function go(id, params = {}) {
  location.hash = hashFor(id, params);
}

function renderTabs(current) {
  const tabs = document.getElementById("tabs");
  const { params } = parseHash();
  // Carry the shared filters across tabs, drop page-specific parameters.
  const shared = Object.fromEntries(Object.entries(params).filter(([k]) => k in DEFAULTS));
  tabs.innerHTML = PAGES.map(
    (p) => `<a href="${hashFor(p.id, shared)}" class="${p === current ? "active" : ""}">${h(p.title)}</a>`,
  ).join("");
}

function renderFilters(page, filters, params) {
  const bar = document.getElementById("filters");
  bar.innerHTML = "";
  const set = (key) => (value) => go(page.id, { ...params, [key]: value });
  const used = (key) => page.filters.includes(key);
  if (!page.filters.length) {
    bar.append(el("span", { class: "filter-note" }, "This page has its own controls."));
    return;
  }
  const controls = [
    ["w", selectControl("Period:", WINDOWS.map(([d, label]) => [String(d), label]), filters.w, set("w"))],
    [
      "dir",
      selectControl("Direction:", [["all", "Arrivals and departures"], ["arr", "Arrivals"], ["dep", "Departures"]], filters.dir, set("dir")),
    ],
    ["term", selectControl("Terminal:", [["all", "All terminals"], ...data.terminals.map((t) => [t, t])], filters.term, set("term"))],
    [
      "al",
      selectControl(
        "Airline:",
        [["all", "All airlines"], ...data.airlineCodes.map((c) => [c, `${data.airlineName(c)} (${c})`]).sort((a, b) => a[1].localeCompare(b[1]))],
        filters.al,
        set("al"),
      ),
    ],
    [
      "basis",
      selectControl("Delay from:", [["all", "Best available time"], ["actual", "Actual times only"]], filters.basis, set("basis")),
    ],
  ];
  for (const [key, control] of controls) {
    if (!used(key)) {
      control.classList.add("disabled");
      control.querySelector("select").disabled = true;
      control.title = "Not used on this page";
    }
    bar.append(control);
  }
  const reset = el("button", { type: "button", onclick: () => go(page.id, {}) }, "Reset");
  bar.append(reset);
}

function renderFreshness() {
  const box = document.getElementById("freshness");
  const last = data.summary.archive.last_reading;
  const generated = data.generatedAt;
  // Tehran has no daylight saving: local time is UTC+03:30 all year.
  const atText = last ? last.at : `${generated}+03:30`;
  const ageMin = (Date.now() - Date.parse(atText)) / 60000;
  const cls = ageMin < 30 ? "fresh" : ageMin < 180 ? "stale" : "old";
  const label = ageMin < 30 ? "UP TO DATE" : ageMin < 180 ? "DELAYED" : "STALE";
  const ago = ageMin < 90 ? `${Math.max(0, Math.round(ageMin))} min ago` : ageMin < 48 * 60 ? `${(ageMin / 60).toFixed(1)} h ago` : `${Math.round(ageMin / 1440)} days ago`;
  box.innerHTML =
    `Last board reading: <b>${h(stamp(data, data.now))}</b> Tehran time (${h(ago)})` +
    `<span class="badge ${cls}">${label}</span><br>` +
    `Archive since ${h(data.summary.archive.first_day || "n/a")} &middot; ${data.summary.archive.flights.toLocaleString("en-US")} flights archived`;
}

function render() {
  const { page, params } = parseHash();
  const filters = { ...DEFAULTS, ...Object.fromEntries(Object.entries(params).filter(([k]) => k in DEFAULTS)) };
  filters.window = Number(filters.w) || 7;
  if (filters.al !== "all" && !data.airlineCodes.includes(filters.al)) filters.al = "all";
  document.title = `${page.title} - IKA Flight Delay Statistics`;
  renderTabs(page);
  renderFilters(page, filters, params);
  releaseCharts();
  hideTip();
  const main = document.getElementById("page");
  main.innerHTML = "";
  const context = {
    data,
    filters,
    params,
    go: (id, extra = {}) => go(id, { ...Object.fromEntries(Object.entries(params).filter(([k]) => k in DEFAULTS)), ...extra }),
    setParams: (extra) => go(page.id, { ...params, ...extra }),
  };
  try {
    page.module(main, context);
  } catch (error) {
    console.error(error);
    main.append(el("div", { class: "error-box" }, `This page failed to render: ${h(error.message)}`));
  }
}

async function start() {
  installTooltips();
  try {
    data = await load();
  } catch (error) {
    document.getElementById("page").innerHTML =
      `<div class="error-box"><b>The data could not be loaded.</b><br>${h(error.message)}<br>` +
      `The raw archive is available on <a href="https://github.com/erfnzdeh/ika-archive">GitHub</a>.</div>`;
    return;
  }
  renderFreshness();
  window.addEventListener("hashchange", () => {
    render();
    window.scrollTo(0, 0);
  });
  render();
  // The data is rebuilt every 10 minutes; refresh the age shown in the header.
  setInterval(renderFreshness, 60000);
}

start();
