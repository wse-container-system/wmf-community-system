"use strict";
/**
 * The confirmation email sent automatically when someone signs up for a corporate ride (/ride/<token>).
 * Short on purpose: date, timing, meeting point (map link), bike reminder, QR code, and a one-tap cancel link.
 */
const { h } = require("./views");

/** Google Maps link for a meeting point: the saved map link, otherwise a search for the place name. */
const mapHref = (where, url) => (/^https?:\/\//i.test(url || "") ? url : where ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}` : "");

/**
 * d: { first, company, color, day ("Thu 10 Dec 2026"), when ("6–7 PM"), where, mapUrl, rent, ref, shopName, shopLink, note,
 *      qrUrl, cancelUrl, base, updated }
 * Returns { subject, text, html }.
 */
function confirmEmail(d) {
  const map = mapHref(d.where, d.mapUrl), shop = d.shopName || "the shop";
  const subject = `${d.updated ? "Updated" : "You're in"}: ${d.company} ride, ${d.day}${d.when ? ", " + d.when : ""}`;
  const intro = d.updated ? `Your timing has changed. Here are your new details.` : `You're signed up for the ${d.company} ride.`;
  // the bike line: rental through the shop's own booking page, a booked rental (with ref), or own bike
  const bike = d.rent && d.shopLink ? { t: `Book your rental bike with ${shop} and write "${d.note}" in the booking description.`, link: d.shopLink, label: `Book with ${shop}` }
    : d.rent ? { t: `Rental bike booked${d.ref ? ` (ref ${d.ref})` : ""}.` }
    : d.shopLink ? { t: `Bring your own bike. Need one? Book a rental with ${shop} before the ride.`, link: d.shopLink, label: `Book with ${shop}` }
    : { t: "Bring your own bike." };
  const rows = [
    ["When", `${d.day}${d.when ? " · " + d.when : ""}`],
    d.where ? ["Meeting point", d.where, map, "Open map"] : null,
    d.noBike ? null : ["Bike", bike.t, bike.link, bike.label],
    ["QR code", "Show your QR code at check-in.", d.qrUrl, "Open my QR code"],
  ].filter(Boolean);
  const text = [`Hi ${d.first},`, intro, rows.map(([k, v, u]) => `${k}: ${v}${u ? `\n${u}` : ""}`).join("\n\n"),
    `Can't come? Cancel your place so someone else can join:\n${d.cancelUrl}`, "See you there!\nCycling Development team"].join("\n\n");
  const accent = /^#[0-9a-f]{6}$/i.test(d.color || "") ? d.color : "#4a5bc4";
  const btn = (u, l) => `<a href="${h(u)}" style="display:inline-block;margin-top:6px;color:${accent};font-weight:bold;text-decoration:none">${h(l)} &rsaquo;</a>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${h(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f8">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f8"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="width:100%;max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden">
  <tr><td style="height:5px;background:${accent}"></td></tr>
  <tr><td style="padding:24px 26px 6px;font:15px/1.55 Arial,sans-serif;color:#2b2f45">
    <div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#8a8ea3">${h(d.company)} cycling programme</div>
    <div style="font-size:20px;font-weight:bold;margin:4px 0 6px">${d.updated ? "Timing updated" : "You're in"}, ${h(d.first)}!</div>
    <div style="color:#5b6078">${h(intro)}</div></td></tr>
  <tr><td style="padding:8px 26px 4px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.map(([k, v, u, l]) => `
      <tr><td style="padding:12px 0;border-top:1px solid #eceef3;font:15px/1.5 Arial,sans-serif;color:#2b2f45">
        <div style="font-size:12px;color:#8a8ea3;text-transform:uppercase;letter-spacing:.05em">${h(k)}</div>
        <div${k === "When" ? ' style="font-weight:bold"' : ""}>${h(v)}</div>${u ? btn(u, l) : ""}</td></tr>`).join("")}
    </table></td></tr>
  <tr><td style="padding:6px 26px 22px;font:14px/1.5 Arial,sans-serif;color:#5b6078;border-top:1px solid #eceef3">
    <div style="padding-top:14px">Can't come? <a href="${h(d.cancelUrl)}" style="color:#c0392b;font-weight:bold">Cancel my place</a> so someone else can join.</div>
    <div style="margin-top:14px">See you there!<br>Cycling Development team</div></td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

module.exports = { confirmEmail, mapHref };
