"use strict";
/**
 * Cycling theme helpers.
 * Jersey badges: small cycling jerseys that mark the top campaigns, rides and teams.
 *   yellow  leader: most riders / highest average
 *   green   biggest growth vs the period before
 *   polka   most new riders (the "climber" bringing people in)
 *   white   best newcomer (a new ride, event or team doing well)
 */
const h = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const KINDS = {
  yellow: { label: "Leader", tip: "Yellow jersey: the leader, most riders" },
  green: { label: "Growth", tip: "Green jersey: biggest growth vs before" },
  polka: { label: "New riders", tip: "Polka-dot jersey: most new riders" },
  white: { label: "Newcomer", tip: "White jersey: best newcomer" },
};
const BODY = "M8.2 3 4.3 4.8 1.6 10.2l3.1 1.5 1.5-2V21h11.6V9.7l1.5 2 3.1-1.5-2.7-5.4L15.8 3c-.9 1.4-2.2 2.1-3.8 2.1S9.1 4.4 8.2 3Z";
const DOTS = [[9, 9], [15, 9], [12, 12.5], [8.6, 15.5], [15.4, 15.5], [12, 18.6]];

/** The jersey icon alone (inline SVG, 1em high unless sized by CSS). */
function icon(kind = "yellow") {
  const dots = kind === "polka" ? DOTS.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.25"/>`).join("") : "";
  return `<svg class="jsy jsy-${kind}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path class="jb" d="${BODY}"/>${dots ? `<g class="jd">${dots}</g>` : ""}<path class="jc" d="M8.2 3c.9 1.4 2.2 2.1 3.8 2.1s2.9-.7 3.8-2.1"/></svg>`;
}

/** A jersey badge: icon + short label. label=false shows the icon only (title still says what it means). */
function badge(kind = "yellow", { label, tip } = {}) {
  const k = KINDS[kind] || KINDS.yellow, text = label === false ? "" : label || k.label;
  return `<span class="jersey j-${kind}${text ? "" : " j-only"}" title="${h(tip || k.tip)}">${icon(kind)}${text ? `<b>${h(text)}</b>` : `<span class="sr-only">${h(tip || k.tip)}</span>`}</span>`;
}

/** Index of the top item by a numeric score (ties: first wins), or -1 when no item scores above min. */
function topIndex(list, score, min = 0) {
  let best = -1, bv = min;
  list.forEach((x, i) => { const v = Number(score(x)); if (Number.isFinite(v) && v > bv) { bv = v; best = i; } });
  return best;
}

/** The legend shown under a report: what each jersey means. */
function legend(kinds = ["yellow", "green", "polka"]) {
  return `<p class="jersey-key">${kinds.map((k) => `<span>${icon(k)} ${h(KINDS[k].tip.replace(/^[^:]+: /, ""))}</span>`).join("")}</p>`;
}

/**
 * A km-marker progress bar: a road that fills up to the rider, with km posts at each quarter.
 * value/max are any numbers (sign-ups of capacity, sessions of planned...). label is shown on the marker stone.
 */
function kmbar(value, max, { label, color, tip } = {}) {
  const p = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return `<span class="kmbar" role="img" aria-label="${h(tip || `${Math.round(p)}%`)}" style="--p:${p.toFixed(1)}%${color ? `;--kc:${h(color)}` : ""}"><span class="kmbar-road"><i></i></span>${label != null ? `<span class="kmbar-km">${h(label)}</span>` : ""}</span>`;
}

/** Small line icons for report tiles and headings (24px grid, stroke = currentColor). */
const ICONS = {
  bike: '<circle cx="5.5" cy="16.5" r="3.8"/><circle cx="18.5" cy="16.5" r="3.8"/><path d="M5.5 16.5 9.5 8.5h6M9.5 8.5l3.5 8h5.5M14 5.5h3"/>',
  flag: '<path d="M5 21V3.5M5 4h12l-2.5 4L17 12H5"/>',
  joiner: '<circle cx="9" cy="7.5" r="3.2"/><path d="M2.8 20c0-3.6 2.8-6.2 6.2-6.2s6.2 2.6 6.2 6.2M18.5 8v6M15.5 11h6"/>',
  pulse: '<path d="M2.5 12.5h4l2.2-6 4.3 12 2.4-6h6"/>',
  megaphone: '<path d="M3.5 10v4h3l7 4.5v-13L6.5 10h-3ZM17 9a4 4 0 0 1 0 6M19.5 6.5a7.5 7.5 0 0 1 0 11"/>',
  group: '<circle cx="8.5" cy="8" r="3"/><circle cx="16.5" cy="9" r="2.4"/><path d="M2.5 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 14.4c3.3-.4 6.5 1.6 6.5 5.6"/>',
  building: '<rect x="3.5" y="7" width="17" height="13" rx="2"/><path d="M8.5 7V4.5h7V7M3.5 12.5h17"/>',
  share: '<circle cx="6" cy="12" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="18" cy="18" r="2.4"/><path d="m8.2 10.9 7.6-3.8M8.2 13.1l7.6 3.8"/>',
  qr: '<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1"/><path d="M14 14h3v3M20.5 14v6.5H14v-3"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9Z"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  down: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 6.8v10.4M14.8 9.2h-4a1.7 1.7 0 0 0 0 3.4h2.4a1.7 1.7 0 0 1 0 3.4H9"/>',
};
const ico = (name) => (ICONS[name] ? `<svg class="t-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>` : "");

module.exports = { icon, badge, topIndex, legend, kmbar, ico, KINDS };
