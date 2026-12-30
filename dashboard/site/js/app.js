// The dashboard: loads the data, draws the tabs and the filter bar, and renders the current page.

import { releaseCharts } from "./charts.js";
import { WINDOWS, coveredDays, load, stamp } from "./data.js";
import { el, h, hideTip, installTooltips, selectControl } from "./ui.js";

import about from "./pages/about.js";
import airlines from "./pages/airlines.js";
import board from "./pages/board.js";
import day from "./pages/day.js";
import feeds from "./pages/feeds.js";
import flights from "./pages/flights.js";
import hours from "./pages/hours.js";
import knockon from "./pages/knockon.js";
import live from "./pages/live.js";
import overview from "./pages/overview.js";
import routes from "./pages/routes.js";

// filters: which global filters a page uses.
const PAGES = [
  { id: "overview", title: "Overview", module: overview, filters: ["w", "dir", "ap", "al"] },
  { id: "live", title: "Live Board", module: live, filters: ["dir", "ap", "al"] },
  { id: "flights", title: "Flight Numbers", module: flights, filters: ["w", "dir", "ap", "al"] },
  { id: "airlines", title: "Airlines", module: airlines, filters: ["w", "dir", "ap"] },
  { id: "routes", title: "Routes", module: routes, filters: ["w", "dir", "al"] },
  { id: "hours", title: "Time of Day", module: hours, filters: ["w", "ap", "al"] },
  { id: "knockon", title: "Knock-On Delays", module: knockon, filters: ["w", "ap", "al"] },
  { id: "board", title: "Can You Trust the Board?", module: board, filters: ["w", "dir", "ap", "al"] },
  { id: "day", title: "Day View", module: day, filters: ["dir", "ap", "al"] },
  { id: "feeds", title: "RSS Feeds", module: feeds, filters: [] },
  { id: "about", title: "Data and Methods", module: about, filters: [] },
];

// Pages that were merged into others, so that old links keep working.
const MOVED = { quality: "about" };

const DEFAULTS = { w: "30", dir: "all", ap: "all", al: "all" };

let data = null;

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [id, query = ""] = raw.split("?");
  const params = Object.fromEntries(new URLSearchParams(query));
  const page = PAGES.find((p) => p.id === (MOVED[id] || id)) || PAGES[0];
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
  bar.parentElement.hidden = !page.filters.length;
  if (!page.filters.length) return;
  const covered = coveredDays(data, data.windowDays);
  const periods = WINDOWS.map(([d, label]) => [String(d), covered < d - 0.5 ? `${label} (has ${Math.round(covered)})` : label]);
  if (!periods.some(([d]) => d === filters.w)) periods.unshift([filters.w, `Last ${filters.w} days`]);
  const controls = {
    w: () => selectControl("Period:", periods, filters.w, set("w")),
    dir: () =>
      selectControl("Direction:", [["all", "Arrivals and departures"], ["arr", "Arrivals"], ["dep", "Departures"]], filters.dir, set("dir")),
    ap: () => selectControl("Route:", [["all", "All routes"], ...data.airports.map((a) => [a, a])], filters.ap, set("ap")),
    al: () =>
      selectControl(
        "Airline:",
        [["all", "All airlines"], ...data.airlineCodes.map((c) => [c, `${data.airlineName(c)} (${c})`]).sort((a, b) => a[1].localeCompare(b[1]))],
        filters.al,
        set("al"),
      ),
  };
  for (const key of page.filters) bar.append(controls[key]());
  if (page.filters.some((key) => filters[key] !== DEFAULTS[key]))
    bar.append(el("button", { type: "button", onclick: () => go(page.id, Object.fromEntries(Object.entries(params).filter(([k]) => !(k in DEFAULTS)))) }, "Reset filters"));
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
  // A filter this page does not offer does not apply to it, even if the link carries it for other pages.
  for (const key of Object.keys(DEFAULTS)) if (!page.filters.includes(key)) filters[key] = DEFAULTS[key];
  if (!(Number(filters.w) > 0)) filters.w = DEFAULTS.w;
  filters.window = Math.min(Number(filters.w), data.windowDays);
  if (filters.al !== "all" && !data.airlineCodes.includes(filters.al)) filters.al = "all";
  if (filters.ap !== "all" && !data.airports.includes(filters.ap)) filters.ap = "all";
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
    // The address of another page with the same filters.
    link: (id, extra = {}) => hashFor(id, { ...Object.fromEntries(Object.entries(params).filter(([k]) => k in DEFAULTS)), ...extra }),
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

async function refresh() {
  // Not while someone is using a control: redrawing the page would close or empty it.
  if (document.hidden || document.activeElement?.matches("input, select")) return;
  try {
    const fresh = await load();
    if (fresh.generatedAt === data.generatedAt) return;
    data = fresh;
  } catch {
    return; // Offline or mid-deployment; the header shows the age of what is on the page.
  }
  renderFreshness();
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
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
  setInterval(renderFreshness, 60000);
  // The data is rebuilt every 10 minutes: pick it up while the page is open and in view.
  setInterval(refresh, 5 * 60000);
}

start();
