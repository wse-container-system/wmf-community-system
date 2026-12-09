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

module.exports = { icon, badge, topIndex, legend, kmbar, KINDS };
