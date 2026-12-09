// Formatting, tables, panels and the tooltip.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const h = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

export const NA = `<span class="muted">-</span>`;

const isNum = (v) => v !== null && v !== undefined && !Number.isNaN(v);

export const fmt = {
  int: (v) => (isNum(v) ? Math.round(v).toLocaleString("en-US") : NA),
  num: (v, digits = 1) => (isNum(v) ? v.toFixed(digits) : NA),
  // Minutes, signed when negative: "42", "-5".
  min: (v) => (isNum(v) ? String(Math.round(v)) : NA),
  // Minutes as a duration: "45m", "2h 05m", "-10m".
  dur: (v) => {
    if (!isNum(v)) return NA;
    const sign = v < 0 ? "-" : "";
    const a = Math.round(Math.abs(v));
    if (a < 60) return `${sign}${a}m`;
    return `${sign}${Math.floor(a / 60)}h ${String(a % 60).padStart(2, "0")}m`;
  },
  // A fraction as a percentage: 0.625 -> "62.5%".
  pct: (v, digits = 1) => (isNum(v) ? `${(100 * v).toFixed(digits)}%` : NA),
  pvalue: (p) => (!isNum(p) ? NA : p < 0.001 ? "&lt;0.001" : p.toFixed(3)),
};

// Plain-text versions for chart labels and tooltips.
export const txt = {
  min: (v) => (isNum(v) ? `${Math.round(v)} min` : "n/a"),
  dur: (v) => (isNum(v) ? fmt.dur(v) : "n/a"),
  pct: (v, digits = 1) => (isNum(v) ? `${(100 * v).toFixed(digits)}%` : "n/a"),
};

export function stars(p) {
  if (!isNum(p)) return "";
  return p < 0.001 ? "***" : p < 0.01 ? "**" : p < 0.05 ? "*" : "";
}

// --- tooltip --------------------------------------------------------------------------------------

let tipEl = null;

export function showTip(html, event) {
  if (!tipEl) tipEl = document.getElementById("tip");
  tipEl.innerHTML = html;
  tipEl.style.display = "block";
  const pad = 14;
  const { innerWidth: vw, innerHeight: vh } = window;
  const rect = tipEl.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + rect.width > vw - 8) x = event.clientX - rect.width - pad;
  if (y + rect.height > vh - 8) y = event.clientY - rect.height - pad;
  tipEl.style.left = `${Math.max(4, x)}px`;
  tipEl.style.top = `${Math.max(4, y)}px`;
}

export function hideTip() {
  if (!tipEl) tipEl = document.getElementById("tip");
  tipEl.style.display = "none";
}

export function installTooltips() {
  document.addEventListener("mousemove", (event) => {
    const target = event.target.closest?.("[data-tip]");
    if (target) showTip(target.getAttribute("data-tip"), event);
    else if (!event.target.closest?.(".overlay")) hideTip();
  });
  document.addEventListener("scroll", hideTip, { passive: true });
}

// --- building blocks ------------------------------------------------------------------------------

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "html") node.innerHTML = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createRange().createContextualFragment(String(child)));
  }
  return node;
}

// A boxed panel with a title bar, its content, and an optional footnote.
export function panel(title, content, { note, tools, cls = "", id } = {}) {
  return el(
    "section",
    { class: `panel ${cls}`, id },
    el("div", { class: "panel-head" }, el("h3", {}, title), tools ? el("div", { class: "panel-tools" }, tools) : null),
    el("div", { class: "panel-body" }, content),
    note ? el("div", { class: "panel-note", html: note }) : null,
  );
}

export function row(...children) {
  return el("div", { class: "row" }, ...children);
}

export function note(html, cls = "") {
  return el("p", { class: `note ${cls}`, html });
}

// A sortable table.
//   columns: [{label, value(row) for sorting, html(row) for display, align: "l" | "r" | "c", title, cls}]
//   options: {sort: column index, desc, limit, rowClass(row), onRowClick(row, tr), empty, caption}
export function table(columns, rows, options = {}) {
  let sortIndex = options.sort ?? null;
  let desc = options.desc ?? false;
  let limit = options.limit ?? null;
  const wrap = el("div", { class: "table-wrap" });

  function render() {
    let sorted = rows;
    if (sortIndex !== null) {
      const col = columns[sortIndex];
      const key = col.value || (() => 0);
      sorted = [...rows].sort((a, b) => {
        const x = key(a);
        const y = key(b);
        const nx = x === null || x === undefined || Number.isNaN(x);
        const ny = y === null || y === undefined || Number.isNaN(y);
        if (nx && ny) return 0;
        if (nx) return 1;
        if (ny) return -1;
        const order = typeof x === "string" ? x.localeCompare(y) : x - y;
        return desc ? -order : order;
      });
    }
    const shown = limit ? sorted.slice(0, limit) : sorted;
    const thead = columns
      .map((col, i) => {
        const arrow = i === sortIndex ? (desc ? " &#9660;" : " &#9650;") : "";
        return `<th class="${col.align || "l"} ${col.value ? "sortable" : ""} ${col.cls || ""}" data-i="${i}" ${col.title ? `title="${h(col.title)}"` : ""}>${col.label}${arrow}</th>`;
      })
      .join("");
    const body = shown.length
      ? shown
          .map(
            (r, ri) =>
              `<tr data-r="${ri}" class="${options.rowClass ? options.rowClass(r) : ""}">${columns
                .map((col) => `<td class="${col.align || "l"} ${col.cls || ""}">${col.html(r)}</td>`)
                .join("")}</tr>`,
          )
          .join("")
      : `<tr><td colspan="${columns.length}" class="empty">${options.empty || "No flights in this selection."}</td></tr>`;
    const more =
      limit && sorted.length > limit
        ? `<div class="table-more"><button type="button" class="link">Show all ${sorted.length} rows</button></div>`
        : "";
    wrap.innerHTML = `<table class="data">${options.caption ? `<caption>${options.caption}</caption>` : ""}<thead><tr>${thead}</tr></thead><tbody>${body}</tbody></table>${more}`;
    wrap.querySelectorAll("th.sortable").forEach((th) =>
      th.addEventListener("click", () => {
        const i = Number(th.dataset.i);
        if (sortIndex === i) desc = !desc;
        else {
          sortIndex = i;
          desc = columns[i].desc ?? true;
        }
        render();
      }),
    );
    wrap.querySelector(".table-more button")?.addEventListener("click", () => {
      limit = null;
      render();
    });
    if (options.onRowClick) {
      wrap.querySelectorAll("tbody tr[data-r]").forEach((tr) => {
        tr.classList.add("clickable");
        tr.addEventListener("click", () => options.onRowClick(shown[Number(tr.dataset.r)], tr));
      });
    }
  }
  render();
  return wrap;
}

// A row of labelled summary figures that wraps on narrow panels.
export function figures(items) {
  return el(
    "div",
    { class: "figures" },
    items.map((item) =>
      el(
        "div",
        { class: "fig", title: item.title || null },
        el("div", { class: "fig-label" }, item.label),
        el("div", { class: `fig-value ${item.cls || ""}`, html: item.value }),
        item.sub ? el("div", { class: "fig-sub", html: item.sub }) : null,
      ),
    ),
  );
}

export function selectControl(label, options, value, onChange) {
  const select = el(
    "select",
    { onchange: (event) => onChange(event.target.value) },
    options.map(([v, text]) => el("option", { value: v, selected: String(v) === String(value) }, text)),
  );
  return el("label", { class: "control" }, `${label} `, select);
}
