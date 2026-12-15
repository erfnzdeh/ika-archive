import { el, h, panel, row, table } from "../ui.js";
import { heading } from "./common.js";

const feedLink = (path, text) => `<a href="${h(path)}">${h(text)}</a>`;

export default function feeds(main, ctx) {
  main.append(
    heading(
      "RSS feeds",
      "Follow the airport, one airline, one route or one flight number in any feed reader: copy the address of a feed and add it to the reader. Feeds are updated after every reading of the board, about every 10 minutes.",
    ),
    panel(
      "All disruptions",
      el("div", {
        class: "prose",
        html: `<p><a href="feed.xml"><b>feed.xml</b></a>: every delay, earlier time, rescheduling, cancellation and diversion at the airport. A new item is made when the expected time of a flight moves by 15 minutes or more, so small revisions are left out.</p>`,
      }),
    ),
    panel(
      "Newly listed flights",
      el("div", {
        class: "prose",
        html: `<p><a href="feeds/listed.xml"><b>feeds/listed.xml</b></a>: every flight once, when it first appears on the board. The airport usually lists the next day's flights in the evening, so about 65 items a day arrive close together.</p>`,
      }),
    ),
    panel(
      "Live flight cards",
      el("div", {
        class: "prose",
        html: `<p><a href="feeds/live.xml"><b>feeds/live.xml</b></a>: one item for each disrupted flight, which changes with the flight until it departs or lands: its status, its times and a short history. It is made for bots that edit their posts, such as the Telegram channel <a href="https://t.me/IKA_Board">@IKA_Board</a>. A feed reader shows each item only once, so use feed.xml there.</p>`,
      }),
    ),
  );
  const rest = el("div", {}, el("p", { class: "loading" }, "Loading the list of feeds&hellip;"));
  main.append(rest);
  fetch("feeds/index.json", { cache: "no-cache" })
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then((index) => rest.replaceChildren(...lists(index, ctx.data)))
    .catch((error) => rest.replaceChildren(el("div", { class: "error-box" }, `The list of feeds could not be loaded: ${h(error.message)}`)));
}

function lists(index, data) {
  // A flight is found by the board's number (IRA718) or the code on the ticket (IR718).
  const known = new Map([...index.flights.map((f) => [f.code, f]), ...index.flights.map((f) => [f.key, f])]);
  const result = el("p", { class: "note", "aria-live": "polite" });
  const input = el("input", { type: "search", list: "feed-fn-list", placeholder: "e.g. IR718", size: 14, "aria-label": "Flight number" });
  const show = () => {
    const key = input.value.trim().toUpperCase().replace(/[\s-]+/g, "");
    if (!key) result.innerHTML = "";
    else if (known.has(key)) {
      const { key: number, code, path } = known.get(key);
      result.innerHTML = `Feed of flight ${h(number)}${code !== number ? ` (${h(code)})` : ""}: ${feedLink(path, new URL(path, location.href).href)}`;
    } else result.innerHTML = `The archive has no flight ${h(key)}. Use the code on the ticket, such as IR718, or the number on the airport's board, such as IRA718.`;
  };
  input.addEventListener("input", show);
  const columns = (label) => [
    { label, value: (r) => r.name, desc: false, html: (r) => h(r.name) },
    { label: "Feed", html: (r) => feedLink(r.path, r.path) },
  ];
  return [
    panel(
      "One flight number",
      [
        el(
          "div",
          { class: "panel-tools" },
          el("label", { class: "control" }, "Flight number: ", input),
          el("datalist", { id: "feed-fn-list" }, [...known.keys()].sort().map((code) => el("option", { value: code }))),
        ),
        result,
      ],
      {
        note: "For a flight you are on or meeting: its disruptions, plus when it is listed, check-in opens, its gate changes, it boards, and it departs or lands. An item can reach your reader half an hour late or more, depending on how often the reader checks. Do not rely on it for boarding.",
      },
    ),
    row(
      panel("One airline", table(columns("Airline"), index.airlines.map((a) => ({ ...a, name: data.airlineName(a.key) })), { sort: 0 }), { note: "Disruptions only." }),
      panel("One destination or origin", table(columns("Airport"), index.airports, { sort: 0 }), { note: "Disruptions only, of flights in both directions." }),
    ),
  ];
}
