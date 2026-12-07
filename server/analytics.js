// server/analytics.js
// Numbers for the manager Dashboard, the itemized Report and the count sheets.
// Everything is calculated from the same data (items, movements, requests,
// bikes, door log), so the Dashboard, Report and Excel files always agree.
const db = require('./db');
const { expiryInfo, isExpiryItem } = require('./expiry');

// Requests in these states need no further action.
const CLOSED_STATUSES = new Set([
  'Completed', 'Rejected', 'Closed', 'Fulfilled', 'Removed from Storage',
  'Noted - Not in Inventory', 'Approved - Stored', 'Sent', 'Cancelled - Did Not Proceed', 'Completed - Full Pull Out'
]);
// Categories left out of the "highest quantity" ranking (parts, bikes,
// accessories & gear, event & branding).
const RANKING_EXCLUDED = ['Bicycles & Parts', 'Accessories & Gear', 'Event & Branding', 'Staff Loan Equipment'];

const isOpen = (r) => !CLOSED_STATUSES.has(r.status);
const monthKey = (d) => new Date(d).toISOString().slice(0, 7);

function periodRange(month) {
  // month = 'YYYY-MM'. Defaults to the current month.
  const m = /^\d{4}-\d{2}$/.test(month || '') ? month : new Date().toISOString().slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const start = new Date(Date.UTC(y, mo - 1, 1));
  const end = new Date(Date.UTC(y, mo, 1)); // exclusive
  return { key: m, start, end, label: start.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
}
function quarterRange(q) {
  // q = 'YYYY-Q1'..'YYYY-Q4'. Defaults to the current quarter.
  let y, n;
  const mm = /^(\d{4})-Q([1-4])$/.exec(q || '');
  if (mm) { y = Number(mm[1]); n = Number(mm[2]); }
  else { const now = new Date(); y = now.getUTCFullYear(); n = Math.floor(now.getUTCMonth() / 3) + 1; }
  const start = new Date(Date.UTC(y, (n - 1) * 3, 1));
  const end = new Date(Date.UTC(y, n * 3, 1));
  return { key: `${y}-Q${n}`, start, end, label: `Q${n} ${y}`, from: start, to: new Date(end - 86400000) };
}

// Per-item opening / in / out / closing within [start, end).
function itemFlows(start, end) {
  const items = db.getItems();
  const moves = db.getMovements();
  const byItem = {};
  for (const i of items) byItem[i.itemId] = { opening: 0, inQty: 0, outQty: 0, closing: 0, current: 0, last: null };
  for (const m of moves) {
    const f = byItem[m.itemId];
    if (!f) continue;
    const q = Number(m.quantityChange) || 0;
    const t = new Date(m.date);
    f.current += q;
    if (!f.last || t > new Date(f.last)) f.last = m.date;
    if (t < start) f.opening += q;
    else if (t < end) { if (q >= 0) f.inQty += q; else f.outQty += -q; }
    if (t < end) f.closing += q;
  }
  return items.map((i) => ({ ...i, ...byItem[i.itemId] }));
}

function groupSum(rows, keyFn, valFn) {
  const out = {};
  for (const r of rows) { const k = keyFn(r); out[k] = (out[k] || 0) + valFn(r); }
  return out;
}
const sortedEntries = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);

function bikeSummary() {
  const today = new Date().toISOString().slice(0, 10);
  const bikes = db.getBikes().map((b) => {
    const services = [...(b.services || [])].sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const last = services[0] || null;
    const withNext = services.find((s) => s.nextServiceDate);
    const next = withNext ? withNext.nextServiceDate : '';
    let dueState = 'none';
    if (next) {
      const days = Math.round((new Date(next) - new Date(today)) / 86400000);
      dueState = days < 0 ? 'overdue' : days <= 14 ? 'soon' : 'ok';
    }
    return { ...b, lastServiceDate: last ? last.date : '', lastServiceType: last ? last.type : '', nextServiceDate: next, dueState };
  });
  return {
    total: bikes.length,
    overdue: bikes.filter((b) => b.dueState === 'overdue').length,
    soon: bikes.filter((b) => b.dueState === 'soon').length,
    list: bikes
  };
}

// ---------------------------------------------------------------- DASHBOARD
function buildDashboard() {
  const flows = itemFlows(new Date(0), new Date(Date.now() + 86400000));
  const requests = db.getRequests();
  const door = db.getDoorLog();
  const now = Date.now();
  const thisMonth = new Date().toISOString().slice(0, 7);
  const d30 = new Date(now - 30 * 86400000);
  const d90 = new Date(now - 90 * 86400000);

  const totalUnits = flows.reduce((s, i) => s + i.current, 0);

  // Owners: how many different items and how many units each owner holds.
  const ownerMap = {};
  for (const i of flows) {
    const o = i.owner || 'Unassigned';
    ownerMap[o] = ownerMap[o] || { owner: o, items: 0, units: 0 };
    ownerMap[o].items += 1;
    ownerMap[o].units += i.current;
  }
  const owners = Object.values(ownerMap).sort((a, b) => b.units - a.units);

  const categories = sortedEntries(groupSum(flows, (i) => i.category || 'Uncategorised', (i) => i.current))
    .map(([name, units]) => ({ name, units, items: flows.filter((i) => (i.category || 'Uncategorised') === name).length }));

  const topItems = flows
    .filter((i) => !RANKING_EXCLUDED.includes(i.category) && i.current > 0)
    .sort((a, b) => b.current - a.current)
    .slice(0, 10)
    .map((i) => ({ itemId: i.itemId, description: i.description, owner: i.owner || '', category: i.category || '', size: i.size || '', colour: i.colour || '', units: i.current }));

  const lowStock = flows
    .filter((i) => typeof i.reorderLevel === 'number' && i.current <= i.reorderLevel)
    .sort((a, b) => a.current - b.current)
    .map((i) => ({ itemId: i.itemId, description: i.description, owner: i.owner || '', stock: i.current, reorderLevel: i.reorderLevel }));

  const outOfStock = flows.filter((i) => i.current <= 0).length;

  const slowMovers = flows
    .filter((i) => i.current > 0 && (!i.last || new Date(i.last) < d90) && !RANKING_EXCLUDED.includes(i.category))
    .sort((a, b) => b.current - a.current)
    .slice(0, 8)
    .map((i) => ({ itemId: i.itemId, description: i.description, owner: i.owner || '', stock: i.current, lastMovement: i.last }));

  const expiryList = db.getItems().filter(isExpiryItem).map((i) => ({ itemId: i.itemId, description: i.description, owner: i.owner || '', stock: db.currentStock(i.itemId), ...expiryInfo(i) }))
    .filter((i) => i.stock > 0 && (i.expiryStatus === 'Expired' || i.expiryStatus === 'Expiring soon' || i.expiryStatus === 'No date'))
    .sort((a, b) => (a.daysToExpiry == null ? 1e9 : a.daysToExpiry) - (b.daysToExpiry == null ? 1e9 : b.daysToExpiry));
  const open = requests.filter(isOpen);
  const awaitingApproval = requests.filter((r) => /^(Pending Approval|Submitted|Pending Review)$/.test(r.status)).length;
  const borrowedOut = requests.filter((r) => r.status === 'Borrowed - Awaiting Return' || r.status === 'Return Reported - Awaiting Inspection');
  const byStatus = {};
  for (const r of requests) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  const byType = {};
  for (const r of requests) byType[r.type] = (byType[r.type] || 0) + 1;

  // Requests per month, last 6 months.
  const months = [];
  for (let k = 5; k >= 0; k--) {
    const d = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - k, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const reqPerMonth = months.map((m) => ({ month: m, count: requests.filter((r) => monthKey(r.createdAt) === m).length }));

  const moves = db.getMovements();
  const unitsIn30 = moves.filter((m) => new Date(m.date) >= d30 && Number(m.quantityChange) > 0).reduce((s, m) => s + Number(m.quantityChange), 0);
  const unitsOut30 = moves.filter((m) => new Date(m.date) >= d30 && Number(m.quantityChange) < 0).reduce((s, m) => s - Number(m.quantityChange), 0);

  const bikes = bikeSummary();
  const doorMonth = door.filter((e) => monthKey(e.at || e.date || e.createdAt || 0) === thisMonth);
  const recentMovements = [...moves].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 10);
  const attention = open
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .slice(0, 10)
    .map((r) => ({ id: r.id, type: r.type, requester: r.requesterName || '', status: r.status, createdAt: r.createdAt, ageDays: Math.floor((now - new Date(r.createdAt)) / 86400000) }));

  return {
    generatedAt: new Date().toISOString(),
    kpis: {
      totalItems: flows.length,
      totalUnits,
      openRequests: open.length,
      awaitingApproval,
      lowStock: lowStock.length,
      expired: expiryList.filter((i) => i.expiryStatus === 'Expired').length,
      expiringSoon: expiryList.filter((i) => i.expiryStatus === 'Expiring soon').length,
      outOfStock,
      borrowedOut: borrowedOut.length,
      bikes: bikes.total,
      bikesOverdue: bikes.overdue,
      unitsIn30,
      unitsOut30,
      doorEntriesMonth: doorMonth.length,
      totalRequests: requests.length
    },
    owners,
    categories,
    topItems,
    lowStock,
    expiryList,
    slowMovers,
    byStatus,
    byType,
    reqPerMonth,
    attention,
    recentMovements,
    excludedFromRanking: RANKING_EXCLUDED
  };
}

// ---------------------------------------------------------------- REPORT
function buildReport(month) {
  const p = periodRange(month);
  const flows = itemFlows(p.start, p.end);
  const requests = db.getRequests().filter((r) => new Date(r.createdAt) >= p.start && new Date(r.createdAt) < p.end);
  const allRequests = db.getRequests();
  const moves = db.getMovements().filter((m) => new Date(m.date) >= p.start && new Date(m.date) < p.end);
  const door = db.getDoorLog().filter((e) => { const t = new Date(e.at || e.date || e.createdAt || 0); return t >= p.start && t < p.end; });

  const rows = flows.map((i) => ({
    itemId: i.itemId, description: i.description, category: i.category || 'Uncategorised', subCategory: i.subCategory || '',
    owner: i.owner || 'Unassigned', brand: i.brand || '', size: i.size || '', colour: i.colour || '', location: i.location || '',
    reorderLevel: i.reorderLevel, opening: i.opening, inQty: i.inQty, outQty: i.outQty, closing: i.closing, current: i.current
  })).sort((a, b) => a.owner.localeCompare(b.owner) || a.category.localeCompare(b.category) || a.description.localeCompare(b.description));

  const sum = (arr, k) => arr.reduce((s, x) => s + x[k], 0);
  const group = (key) => {
    const g = {};
    for (const r of rows) (g[r[key]] = g[r[key]] || []).push(r);
    return Object.entries(g).map(([name, items]) => ({
      name, skus: items.length, opening: sum(items, 'opening'), inQty: sum(items, 'inQty'), outQty: sum(items, 'outQty'), closing: sum(items, 'closing'), items
    })).sort((a, b) => b.closing - a.closing);
  };

  const byType = {};
  for (const r of requests) {
    byType[r.type] = byType[r.type] || { type: r.type, total: 0, open: 0, done: 0, rejected: 0 };
    byType[r.type].total += 1;
    if (r.status === 'Rejected') byType[r.type].rejected += 1;
    else if (isOpen(r)) byType[r.type].open += 1;
    else byType[r.type].done += 1;
  }
  const requestList = requests.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)).map((r) => ({
    id: r.id, date: r.createdAt, type: r.type + (r.subType ? ` (${r.subType})` : ''), requester: r.requesterName || '', status: r.status
  }));

  const moveList = moves.sort((a, b) => new Date(a.date) - new Date(b.date)).map((m) => {
    const it = flows.find((x) => x.itemId === m.itemId);
    return { date: m.date, itemId: m.itemId, description: it ? it.description : '', owner: it ? (it.owner || '') : '', type: m.type, qty: Number(m.quantityChange) || 0, requestId: m.requestId || '', by: m.performedBy || '' };
  });

  const doorByPerson = {};
  for (const e of door) { const n = e.name || e.person || 'Unknown'; doorByPerson[n] = (doorByPerson[n] || 0) + 1; }

  const bikes = bikeSummary();
  const openAll = allRequests.filter(isOpen);
  const lowStock = rows.filter((i) => typeof i.reorderLevel === 'number' && i.current <= i.reorderLevel).sort((a, b) => a.current - b.current);

  return {
    period: { key: p.key, label: p.label, start: p.start.toISOString(), end: new Date(p.end - 1).toISOString() },
    generatedAt: new Date().toISOString(),
    totals: {
      skus: rows.length,
      opening: sum(rows, 'opening'), inQty: sum(rows, 'inQty'), outQty: sum(rows, 'outQty'), closing: sum(rows, 'closing'),
      requests: requests.length,
      requestsCompleted: requests.filter((r) => !isOpen(r) && r.status !== 'Rejected').length,
      requestsRejected: requests.filter((r) => r.status === 'Rejected').length,
      openNow: openAll.length,
      lowStock: lowStock.length,
      doorEntries: door.length
    },
    byOwner: group('owner'),
    byCategory: group('category'),
    byType: Object.values(byType).sort((a, b) => b.total - a.total),
    requestList,
    moveList,
    lowStock,
    doorByPerson: sortedEntries(doorByPerson),
    bikes: { total: bikes.total, overdue: bikes.overdue, soon: bikes.soon, list: bikes.list.map((b) => ({
      tag: b.bikeId, name: [b.brand, b.model].filter(Boolean).join(' '), colour: b.colour || '', owner: b.owner || '', serial: b.serialNumber || '', size: b.size || '', location: b.location || '',
      lastService: b.lastServiceDate, lastType: b.lastServiceType, next: b.nextServiceDate, state: b.dueState })) }
  };
}

module.exports = { buildDashboard, buildReport, periodRange, quarterRange, itemFlows, bikeSummary, CLOSED_STATUSES, isOpen };
