// server/index.js
require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');

const db = require('./db');
const { sendEmail } = require('./email');
const { generateIRFPdf, generateExchangeIRFPdf, generateWaiverPdf, generateKeyHolderWaiverPdf, generateMaintenanceReportPdf } = require('./pdf');
const { buildReportData, generateMonthlyReportPdf, reportSummaryHtml } = require('./report');
const analytics = require('./analytics');
const { expiryInfo, isExpiryItem } = require('./expiry');
// Every approval email to Paola is also copied to the custodian, so she can see it was sent.
// Signers' names are fixed, so they only need to sign.
const PAOLA_NAME = process.env.PAOLA_FULL_NAME || 'PAOLA ACOSTA';
const CHRIS_NAME = process.env.CHRIS_FULL_NAME || 'CHRISTOPHER REYES';
const APPROVAL_CC = process.env.APPROVAL_CC_EMAIL || 'rona.mier@auroravisiongroup.com';
const sheets = require('./sheets');
const { regenerateLiveExcel, EXPORT_PATH } = require('./excelExport');
const { CATEGORY_GROUPS, TOP_CATEGORIES, SUB_TO_CATEGORY, classify } = require('./categories');

const app = express();
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/data/photos/:file', async (req, res) => {
  const file = path.basename(req.params.file);
  const p = await db.ensureLocalFile(path.join(db.PHOTOS_DIR, file));
  if (!p) return res.status(404).send('Not found');
  res.sendFile(p);
});

// While the permanent store is still starting up (e.g. the free database waking
// from sleep) answer politely instead of showing empty data.
app.use('/api', (req, res, next) => {
  if (db.isReady()) return next();
  res.status(503).json({ error: 'The system is starting up - please try again in a few seconds.' });
});

// A change is only reported as successful once the permanent store has CONFIRMED
// it (see db.flush). If it can't be confirmed, the person is told - never a
// silent "success" for something that was not actually saved.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const send = res.json.bind(res);
  res.json = (body) => {
    db.flush().then(
      () => send(body),
      (e) => {
        console.error('[storage] Save not confirmed:', e.message);
        res.status(503);
        send({ error: 'Your change could not be confirmed as saved. Please check it before relying on it, and tell the Container/Inventory Custodian if this keeps happening.' });
      }
    );
    return res;
  };
  next();
});

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-this-password';

// ---------- helpers ----------
function requireAdmin(req, res, next) {
  const pw = req.headers['x-admin-password'];
  if (pw !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Invalid admin password' });
  }
  next();
}
function isAdminRequest(req) {
  return req.headers['x-admin-password'] === ADMIN_PASSWORD;
}

// Separate login for the maintenance owner (Yousef). Set YOUSEF_PASSWORD in
// the environment. This role can ONLY see and act on Maintenance/Damage/Safety
// requests - every other route stays manager-only via requireAdmin.
const MAINTENANCE_PASSWORD = process.env.YOUSEF_PASSWORD || '';
const MAINTENANCE_TYPE = 'Maintenance/Damage/Safety Report';
function isMaintenanceRequest(req) {
  const pw = req.headers['x-admin-password'];
  return !!MAINTENANCE_PASSWORD && pw === MAINTENANCE_PASSWORD && pw !== ADMIN_PASSWORD;
}
// Catalog access code: the catalog (what is inside the container) is only
// shown to people who know CATALOG_PASSWORD (or the manager / maintenance
// password). If CATALOG_PASSWORD is not set, the catalog stays open.
const CATALOG_PASSWORD = process.env.CATALOG_PASSWORD || '';
function canViewCatalog(req) {
  if (!CATALOG_PASSWORD) return true;
  if (isAdminRequest(req) || isMaintenanceRequest(req)) return true;
  return req.headers['x-catalog-password'] === CATALOG_PASSWORD;
}
function requireCatalogAccess(req, res, next) {
  if (canViewCatalog(req)) return next();
  return res.status(401).json({ error: 'Catalog password required', locked: true });
}
// Third login: the approver (Paola). Set PAOLA_PASSWORD in the environment.
// She can ONLY see the requests that need her signature (and the ones she has
// already decided) and approve / reject them from the Requests Log. This is
// the same sign-off as the emailed link, for when the email does not arrive.
const APPROVER_PASSWORD = process.env.PAOLA_PASSWORD || '';
function isApproverRequest(req) {
  const pw = req.headers['x-admin-password'];
  return !!APPROVER_PASSWORD && pw === APPROVER_PASSWORD && pw !== ADMIN_PASSWORD && pw !== MAINTENANCE_PASSWORD;
}
const needsApproverSignature = (r) =>
  !r.approverDecision && (
    (r.type === 'Stock Out - Giveaway/Merchandise' && r.status === 'Pending Approval') ||
    (r.type === 'Key Holder Waiver Record' && r.status === 'Pending Paola Signature'));
const approverCanSee = (r) => needsApproverSignature(r) || !!r.approverDecision;
function requireAnyRole(req, res, next) {
  if (isAdminRequest(req)) { req.role = 'manager'; return next(); }
  if (isMaintenanceRequest(req)) { req.role = 'maintenance'; return next(); }
  if (isApproverRequest(req)) { req.role = 'approver'; return next(); }
  return res.status(401).json({ error: 'Invalid password' });
}
function requireManagerOrMaintenance(req, res, next) {
  if (isAdminRequest(req)) { req.role = 'manager'; return next(); }
  if (isMaintenanceRequest(req)) { req.role = 'maintenance'; return next(); }
  return res.status(401).json({ error: 'Invalid password' });
}
// Maintenance-role users may only touch maintenance requests.
function maintenanceScopeOk(req, request) {
  return req.role !== 'maintenance' || (request && request.type === MAINTENANCE_TYPE);
}

function brandedHtml(bodyHtml) {
  return `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;">
    <div style="background:#0f2a3d;padding:22px 26px;border-radius:8px 8px 0 0;">
      <img src="${BASE_URL}/assets/logo.png" alt="Logo" style="height:44px;display:block;margin-bottom:6px;" />
      <div style="color:#ffffff;font-size:18px;font-weight:bold;">WSE Container Management System</div>
    </div>
    <div style="background:#ffffff;padding:24px 26px;border:1px solid #e2e2e2;border-top:none;border-radius:0 0 8px 8px;color:#222;font-size:14px;line-height:1.5;">
      ${bodyHtml}
      <hr style="margin-top:24px;border:none;border-top:1px solid #eee;" />
      <p style="color:#888;font-size:12px;">This is an automated message from the WSE Container Management System.</p>
    </div>
  </div>`;
}

// The portal form only asks for Item ID/quantity/size/colour, not the
// description - enrich each line from the catalog so emails and the IRF PDF
// read clearly (e.g. "JER-001 - WMF Jersey - Size M" instead of a bare ID).
function enrichItemLines(itemLines) {
  return (itemLines || []).map((line) => {
    const item = db.getItem(line.itemId);
    return { ...line, description: line.description || (item ? item.description : '') };
  });
}

function itemAvailabilityLine(i) {
  const stock = db.currentStock(i.itemId);
  // Photo is linked from the website (BASE_URL), so the email stays small.
  const photo = i.photoFileName
    ? `<img src="${BASE_URL}/data/photos/${encodeURIComponent(i.itemId)}.jpg?v=${i.photoVersion || 1}" alt="${i.itemId}" width="64" style="width:64px;height:auto;border-radius:4px;display:block;" />`
    : '';
  return `<tr><td>${photo}</td><td>${i.itemId}</td><td>${i.description}</td><td>${i.category || ''}</td><td>${i.subCategory || ''}</td><td>${i.brand || ''}</td><td>${i.size || ''}</td><td>${i.colour || ''}</td><td>${i.owner || ''}</td><td>${stock}</td></tr>`;
}

async function sendReceiptEmail(record) {
  const html = brandedHtml(`
    <p>Hi ${record.requesterName || ''},</p>
    <p>We've received your request <strong>${record.id}</strong> (${record.type}).</p>
    <p>We'll keep you updated as it moves through the approval process.</p>
    <p><a href="${BASE_URL}">Go to the Container Request Portal</a></p>
  `);
  await sendEmail({ to: record.requesterEmail, subject: `Request Received - ${record.id}`, html });
  await sendManagerNewRequestNotification(record);
}

// Maintenance requests go to Yousef (his action). The container manager is
// CC'd automatically by sendEmail. Falls back to the manager if no Yousef email.
async function sendMaintenanceRequestEmails(record, reportPath) {
  const receipt = brandedHtml(`
    <p>Hi ${record.requesterName || ''},</p>
    <p>We've received your maintenance/damage/safety report <strong>${record.id}</strong>. It has been sent to the maintenance owner for action and we'll keep you updated.</p>
  `);
  await sendEmail({ to: record.requesterEmail, subject: `Request Received - ${record.id}`, html: receipt, includeManagerCc: false });
  const to = process.env.YOUSEF_EMAIL || process.env.CONTAINER_MANAGER_EMAIL;
  if (!to) return;
  const html = brandedHtml(`
    <p>A new maintenance/damage/safety report needs your action.</p>
    <p><strong>Request ID:</strong> ${record.id}<br/>
    <strong>Category:</strong> ${record.maintenanceCategory || '-'}<br/>
    <strong>Reported by:</strong> ${record.requesterName} (${record.requesterEmail})<br/>
    <strong>Description:</strong> ${record.description || '-'}</p>
    <p><a href="${BASE_URL}">Open the portal</a> and log in with your maintenance password to update the status.</p>
  `);
  await sendEmail({ to, subject: `Maintenance Request - ${record.id}`, html, attachments: [{ filename: `Maintenance-${record.id}.pdf`, path: reportPath }] });
}

// Incident / damage reports: to the Custodian, CC managers + Shameera.
function incidentCcList() {
  const extra = String(process.env.INCIDENT_CC_EMAIL || '').split(',').map((s) => s.trim()).filter(Boolean);
  return [process.env.SHAMEERA_EMAIL, ...extra].filter(Boolean);
}
function incidentDetailsHtml(r) {
  const photos = (r.incidentPhotos || []).map((f) => `<a href="${BASE_URL}/data/photos/${encodeURIComponent(f)}"><img src="${BASE_URL}/data/photos/${encodeURIComponent(f)}" width="180" style="width:180px;height:auto;border-radius:6px;margin:4px 6px 0 0;" alt="Photo"/></a>`).join('');
  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top;white-space:nowrap;">${k}</td><td style="padding:4px 0;">${escapeHtml(v || '-')}</td></tr>`;
  return `<table style="border-collapse:collapse;font-size:14px;">
    ${row('Report ID', r.id)}${row('Type', r.incidentType)}${row('Date and time', r.incidentDateTime ? new Date(r.incidentDateTime).toLocaleString() : '')}
    ${row('Location', r.incidentLocation)}${row('Reported by', `${r.requesterName} (${r.requesterEmail})`)}${row('Item or asset affected', r.itemAffected)}
    ${row('What happened', r.description)}${row('Immediate action taken', r.immediateAction)}${row('Recommended follow-up', r.recommendedFollowUp)}
  </table>${photos ? `<p style="margin-top:10px;"><strong>Photos</strong><br/>${photos}</p>` : ''}`;
}
function escapeHtml(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function sendIncidentEmails(record) {
  const receipt = brandedHtml(`
    <p>Hi ${escapeHtml(record.requesterName)},</p>
    <p>Thank you. Your incident/damage report <strong>${record.id}</strong> has been sent to the Container/Inventory Custodian and management.</p>
    <p><strong>Please do not use any item involved until it has been assessed and cleared.</strong></p>`);
  await sendEmail({ to: record.requesterEmail, subject: `Incident Report Received - ${record.id}`, html: receipt, includeManagerCc: false });
  const to = process.env.CONTAINER_MANAGER_EMAIL;
  if (!to) return;
  const attachments = [];
  for (const f of (record.incidentPhotos || [])) {
    const p = await db.ensureLocalFile(path.join(db.PHOTOS_DIR, f));
    if (p) attachments.push({ filename: f, path: p });
  }
  const html = brandedHtml(`
    <p><strong>A new incident / damage report needs your attention.</strong></p>
    ${incidentDetailsHtml(record)}
    <p style="margin-top:14px;">Items involved in an incident must not be used until assessed and cleared.</p>
    <p><a href="${BASE_URL}">Open the system</a> and go to the Requests Log to review it.</p>`);
  await sendEmail({ to, subject: `Incident / Damage Report - ${record.id}`, html, extraCc: incidentCcList(), attachments });
}

async function sendManagerNewRequestNotification(record) {
  const managerEmail = process.env.CONTAINER_MANAGER_EMAIL;
  if (!managerEmail) return;
  const html = brandedHtml(`
    <p>A new request has been submitted.</p>
    <p><strong>Request ID:</strong> ${record.id}<br/>
    <strong>Type:</strong> ${record.type}<br/>
    <strong>Requester:</strong> ${record.requesterName} (${record.requesterEmail})</p>
    <p><a href="${BASE_URL}">Open the admin dashboard</a></p>
  `);
  await sendEmail({ to: managerEmail, subject: `New Request Submitted - ${record.id}`, html });
}

function irfLinePhoto(itemId) {
  const it = db.getItem(itemId);
  if (it && it.photoFileName) {
    return `<img src="${BASE_URL}/data/photos/${encodeURIComponent(itemId)}.jpg?v=${it.photoVersion || 1}" alt="${itemId}" width="110" style="width:110px;height:auto;border-radius:6px;display:block;" />`;
  }
  return '<span style="color:#999;font-size:12px;">No photo</span>';
}

function irfEmailHtml(request, itemLines, intro) {
  const rows = (itemLines || []).map((l, i) => `<tr><td>${i + 1}</td><td>${irfLinePhoto(l.itemId)}</td><td>${l.itemId}</td><td>${l.description || ''}</td><td>${l.quantity}</td><td>${l.size || ''}</td><td>${l.colour || ''}</td></tr>`).join('');
  return brandedHtml(`
    <p>${intro}</p>
    <p><strong>Request ID:</strong> ${request.id}<br/>
    <strong>Requester:</strong> ${request.requesterName}<br/>
    <strong>Event/Project:</strong> ${request.eventProject || '-'}<br/>
    <strong>Purpose:</strong> ${request.purpose || '-'}</p>
    <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;">
      <tr style="background:#f2f2f2;"><th>#</th><th>Photo</th><th>Item ID</th><th>Description</th><th>Qty</th><th>Size</th><th>Colour</th></tr>
      ${rows}
    </table>
  `);
}

// ---------- STORAGE NOTICES (items kept in the container for others) ----------
// Shown in the Catalog under "Stored for others". They are NOT inventory: no
// items, stock or movements are created for them.
const STORAGE_ACTIVE = 'Noted - Not in Inventory';
app.get('/api/storage-notices', requireCatalogAccess, (req, res) => {
  const admin = isAdminRequest(req);
  const list = db.getRequests()
    .filter((r) => r.type === 'Stock In' && r.subType === 'Storage Notice' && r.status === STORAGE_ACTIVE)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((r) => {
      const base = { id: r.id, owner: r.storageOwner || '', items: r.storageItems || '', expectedRemoval: r.storageUntil || '', notedAt: r.createdAt };
      if (admin) Object.assign(base, { location: r.storageLocation || '', notes: r.notes || '', informedBy: `${r.requesterName || ''} (${r.requesterEmail || ''})` });
      return base;
    });
  res.json(list);
});
app.post('/api/requests/:id/storage-removed', requireAdmin, (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || r.subType !== 'Storage Notice') return res.status(404).json({ error: 'Not found' });
  const updated = db.updateRequest(r.id, { status: 'Removed from Storage', removedAt: new Date().toISOString() });
  res.json(updated);
});

// ---------- CATALOG PASSWORD ----------
app.get('/api/catalog/status', (req, res) => {
  res.json({ protected: !!CATALOG_PASSWORD, unlocked: canViewCatalog(req) });
});
app.post('/api/catalog/unlock', (req, res) => {
  if (canViewCatalog(req)) return res.json({ ok: true });
  res.status(401).json({ ok: false, error: 'Incorrect catalog password' });
});

// ---------- ADMIN LOGIN ----------
// Used by the frontend to unlock manager-only views (Dashboard, Movement Log,
// Requests Log, Reports, item Location). Does not grant write access on its
// own - individual write endpoints still check the password themselves.
app.post('/api/admin/verify', (req, res) => {
  if (isAdminRequest(req)) return res.json({ ok: true, role: 'manager' });
  if (isMaintenanceRequest(req)) return res.json({ ok: true, role: 'maintenance' });
  if (isApproverRequest(req)) return res.json({ ok: true, role: 'approver' });
  res.status(401).json({ ok: false, error: 'Invalid admin password' });
});

// ---------- ITEMS / CATALOG ----------
// Public: requesters can see the catalog and current stock so they know what
// to ask for. The physical Location of an item inside the container is
// internal information and is only included when a valid manager password
// is sent (see isAdminRequest).
app.get('/api/items', requireCatalogAccess, (req, res) => {
  const admin = isAdminRequest(req);
  const items = db.getItems().map((i) => {
    const base = {
      itemId: i.itemId,
      description: i.description,
      category: i.category,
      subCategory: i.subCategory || '',
      owner: i.owner,
      brand: i.brand,
      size: i.size,
      colour: i.colour,
      photo: i.photoFileName ? `/data/photos/${encodeURIComponent(i.itemId)}.jpg?v=${i.photoVersion || 1}` : '',
      stock: db.currentStock(i.itemId),
      lastMovementDate: db.lastMovementDate(i.itemId)
    };
    if (isExpiryItem(i)) Object.assign(base, expiryInfo(i), { tracksExpiry: true });
    if (admin) {
      base.location = i.location;
      base.reorderLevel = i.reorderLevel;
    }
    return base;
  });
  res.json(items);
});

// Distinct list of Owners in the catalog - used to populate the Owner
// filter on the "Request Available Inventory" portal form.
app.get('/api/owners', (req, res) => {
  const owners = [...new Set(db.getItems().map((i) => i.owner).filter(Boolean))].sort();
  res.json(owners);
});

// Categories: ONE standard list, two levels (Category > Sub Category).
// /api/categories      = Categories that currently have items (drives the
//                        "Request Available Inventory" filter, so it can never
//                        offer a choice that returns nothing).
// /api/subcategories   = Sub Categories that currently have items; optional
//                        ?categories=A,B limits them to those Categories.
// /api/categories/all  = the full Category list; /api/categories/tree = the
//                        full Category -> Sub Category list (Add Item / Stock In).
app.get('/api/categories', (req, res) => {
  const inUse = new Set(db.getItems().map((i) => i.category));
  res.json(TOP_CATEGORIES.filter((c) => inUse.has(c)));
});
app.get('/api/subcategories', (req, res) => {
  const wanted = String(req.query.categories || '').split(',').map((x) => x.trim()).filter((x) => x && x !== 'All');
  const items = db.getItems().filter((i) => i.subCategory && (!wanted.length || wanted.includes(i.category)));
  const inUse = new Set(items.map((i) => i.subCategory));
  const ordered = [];
  for (const cat of TOP_CATEGORIES) for (const sub of CATEGORY_GROUPS[cat]) if (inUse.has(sub)) ordered.push(sub);
  res.json(ordered);
});
app.get('/api/categories/all', (req, res) => {
  res.json(TOP_CATEGORIES);
});
app.get('/api/categories/tree', (req, res) => {
  res.json(CATEGORY_GROUPS);
});

// Manager-only: where the data lives and whether it is permanent.
app.get('/api/storage-status', requireAdmin, (req, res) => {
  res.json(db.storageInfo());
});

// Public: lets a requester find an item by typing its name instead of
// remembering the Item ID. Deliberately small: needs 2+ characters, returns at
// most 8 matches and only what is needed to pick the right one (no location).
app.get('/api/items/search', (req, res) => {
  const words = String(req.query.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const loanOnly = req.query.scope === 'loan';
  const wide = req.query.scope === 'all' || req.query.scope === 'borrow'; // 'borrow' = company bikes/helmets plus any other catalog item, searched by name
  if (!loanOnly && (!words.length || words.join('').length < 2)) return res.json([]);
  const scored = [];
  for (const i of db.getItems()) {
    if (!wide && (i.category === 'Staff Loan Equipment') !== loanOnly) continue; // loan gear only in borrow forms, never in giveaway/stock-out
    const hay = [i.itemId, i.description, i.brand, i.colour, i.size, i.owner, i.category, i.subCategory].map((x) => String(x == null ? '' : x)).join(' ').toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const first = words[0] || '';
    const score = req.query.scope === 'borrow' && i.category === 'Staff Loan Equipment' ? -1 : String(i.itemId).toLowerCase().startsWith(first) ? 0 : String(i.description || '').toLowerCase().startsWith(first) ? 1 : 2;
    scored.push({ score, i });
  }
  scored.sort((a, b) => a.score - b.score || (loanOnly ? String(a.i.itemId).localeCompare(String(b.i.itemId), undefined, { numeric: true }) : String(a.i.description).localeCompare(String(b.i.description))));
  res.json(scored.slice(0, loanOnly ? 40 : req.query.scope === 'borrow' ? 15 : 8).map(({ i }) => ({
    itemId: i.itemId, description: i.description, size: i.size || '', colour: i.colour || '', owner: i.owner || '',
    stock: db.currentStock(i.itemId),
    photo: i.photoFileName ? `/data/photos/${encodeURIComponent(i.itemId)}.jpg?v=${i.photoVersion || 1}` : ''
  })));
});

app.get('/api/items/:itemId/availability', (req, res) => {
  const item = db.getItem(req.params.itemId);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  res.json({
    itemId: item.itemId,
    description: item.description,
    owner: item.owner || '',
    category: item.category || '',
    subCategory: item.subCategory || '',
    stock: db.currentStock(item.itemId)
  });
});

app.post('/api/items', requireAdmin, (req, res) => {
  const { itemId, description, category, subCategory, owner, brand, size, colour, location, reorderLevel, expiryDate } = req.body;
  if (!itemId || !description) return res.status(400).json({ error: 'itemId and description required' });
  if (db.getItem(itemId)) return res.status(400).json({ error: 'Item ID already exists' });
  if (!category || !subCategory) return res.status(400).json({ error: 'Please choose a Category and a Sub Category from the lists.' });
  const c = classify(category, subCategory, itemId);
  if (!c.subCategory || c.category !== category) {
    return res.status(400).json({ error: 'That Sub Category does not belong to the chosen Category. Please choose from the lists.' });
  }
  const item = db.addItem({ itemId, description, category: c.category, subCategory: c.subCategory, owner, brand, size, colour, location, reorderLevel: reorderLevel != null ? Number(reorderLevel) : null, expiryDate: /^\d{4}-\d{2}-\d{2}$/.test(String(expiryDate || '')) ? expiryDate : '' });
  res.json(item);
});

app.put('/api/items/:itemId/expiry', requireAdmin, async (req, res) => {
  const it = db.getItem(req.params.itemId);
  if (!it) return res.status(404).json({ error: 'Item not found' });
  const d = String(req.body.expiryDate || '').trim();
  if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ error: 'Please use a valid date.' });
  const saved = db.setItemFields(it.itemId, { expiryDate: d });
  regenerateLiveExcel().catch(() => {});
  res.json({ itemId: it.itemId, ...expiryInfo(saved) });
});

app.post('/api/items/:itemId/photo', requireAdmin, (req, res) => {
  try {
    if (!db.getItem(req.params.itemId)) return res.status(404).json({ error: 'Item not found' });
    const url = db.savePhoto(req.params.itemId, req.body.photoDataUrl);
    res.json({ url });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- MOVEMENTS ----------
// Manager-only: the movement log is internal inventory history.
app.get('/api/movements', requireAdmin, (req, res) => {
  const movements = [...db.getMovements()].sort((a, b) => new Date(b.date) - new Date(a.date));
  res.json(movements);
});

app.post('/api/movements', requireAdmin, async (req, res) => {
  const { itemId, type, quantityChange, requestId, performedBy, notes } = req.body;
  if (!db.getItem(itemId)) return res.status(400).json({ error: 'Unknown item' });
  const record = db.addMovement({ itemId, type, quantityChange: Number(quantityChange), requestId: requestId || null, performedBy: performedBy || 'Container/Inventory Custodian', notes: notes || '' });
  await regenerateLiveExcel();
  res.json(record);
});

// ---------- DASHBOARD ----------
// Manager-only.
app.get('/api/dashboard', requireAdmin, (req, res) => {
  res.json(analytics.buildDashboard());
});

// ---------- EXCEL EXPORT ----------
// Manager-only: the export includes internal fields (location, requester emails, etc).
app.get('/api/export/excel', requireAdmin, async (req, res) => {
  if (!fs.existsSync(EXPORT_PATH)) await regenerateLiveExcel();
  res.download(EXPORT_PATH, 'WSE_Live_Inventory.xlsx');
});

// ---------- REQUESTS: CREATE ----------
// Repeated clicks: an identical submission within 2 minutes returns the request already created.
const RECENT_SUBMISSIONS = new Map();
function submissionKey(body) {
  const slim = {};
  for (const k of Object.keys(body)) if (!/DataUrl$|^photos$|^proofPhotos$/.test(k)) slim[k] = body[k];
  return require('crypto').createHash('sha1').update(JSON.stringify(slim)).digest('hex');
}
app.post('/api/requests', async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.requesterName || !body.requesterEmail || !body.type) {
      return res.status(400).json({ error: 'requesterName, requesterEmail and type are required' });
    }
    const PHOTO_REQUIRED = ['Maintenance/Damage/Safety Report', 'Return Company Property', 'Giveaway/Merchandise Return or Exchange'];
    if (PHOTO_REQUIRED.includes(body.type) && !(Array.isArray(body.proofPhotos) && body.proofPhotos.length)) return res.status(400).json({ error: 'Please attach at least one photo as proof.' });
    const dupKey = submissionKey(body);
    const prev = RECENT_SUBMISSIONS.get(dupKey);
    if (prev && Date.now() - prev.ts < 120000) {
      if (prev.id && db.getRequest(prev.id)) return res.json(db.getRequest(prev.id));
      if (!prev.id) return res.status(429).json({ error: 'Your request is already being submitted. Please wait a moment.' });
    }
    RECENT_SUBMISSIONS.set(dupKey, { ts: Date.now(), id: null });
    res.on('finish', () => { if (res.statusCode >= 400) RECENT_SUBMISSIONS.delete(dupKey); });

    let record;

    switch (body.type) {
      case 'Stock Out - Giveaway/Merchandise': {
        if (!Array.isArray(body.itemLines) || body.itemLines.length === 0) {
          return res.status(400).json({ error: 'At least one item line is required' });
        }
        if (!body.requesterSignatureDataUrl) {
          return res.status(400).json({ error: 'Requester signature is required' });
        }
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          eventProject: body.eventProject,
          purpose: body.purpose,
          requiredDate: body.requiredDate,
          itemLines: enrichItemLines(body.itemLines),
          requesterSignedAt: new Date().toISOString(),
          status: 'Pending Approval'
        });
        const sigPath = db.saveSignature(`requester-${record.id}`, body.requesterSignatureDataUrl);
        db.updateRequest(record.id, { requesterSignaturePath: sigPath });
        record = db.getRequest(record.id);

        await sendReceiptEmail(record);
        const approverEmail = process.env.PAOLA_EMAIL;
        const approveUrl = `${BASE_URL}/approve.html?token=${record.approvalToken}`;
        await sendEmail({
          to: approverEmail,
          extraCc: APPROVAL_CC,
          subject: `Approval Needed - IRF ${record.id}`,
          html: irfEmailHtml(record, record.itemLines, `Dear Paola,</p><p>A new Inventory Request Form needs your approval.<br/><a href="${approveUrl}">Review & sign</a>`)
        });
        break;
      }

      case 'Stock In': {
        // "Storage notice": someone has put items in the container that belong to
        // them/their team and must NOT be counted in inventory. This only informs
        // the custodian - it never creates items or stock movements.
        if (body.subType === 'Storage Notice') {
          if (!body.storageItems || !String(body.storageItems).trim()) {
            return res.status(400).json({ error: 'Please describe the items being stored' });
          }
          if (body.storageAcknowledged !== true) {
            return res.status(400).json({ error: 'Please confirm you understand the storage terms' });
          }
          record = db.addRequest({
            type: body.type,
            subType: 'Storage Notice',
            storageAcknowledged: true,
            storageAcknowledgedAt: new Date().toISOString(),
            requesterName: body.requesterName,
            requesterEmail: body.requesterEmail,
            storageOwner: body.storageOwner,
            storageItems: body.storageItems,
            storageLocation: body.storageLocation,
            storageUntil: body.storageUntil,
            notes: body.storageNotes,
            status: 'Noted - Not in Inventory'
          });
          const detail = `
            <p><strong>Request ID:</strong> ${record.id}<br/>
            <strong>Informed by:</strong> ${record.requesterName} (${record.requesterEmail})<br/>
            <strong>Owner / team:</strong> ${record.storageOwner || '-'}<br/>
            <strong>Items:</strong> ${String(record.storageItems).replace(/</g, '&lt;').replace(/\n/g, '<br/>')}<br/>
            <strong>Where in the container:</strong> ${record.storageLocation || '-'}<br/>
            <strong>Expected removal date:</strong> ${record.storageUntil || '-'}<br/>
            <strong>Notes:</strong> ${record.notes || '-'}<br/>
            <strong>Terms accepted:</strong> These items are not recorded in the inventory tracker and are stored at the owner's own care. The Custodian does not track them, so the owner is responsible for any loss or damage.</p>`;
          await sendEmail({
            to: record.requesterEmail,
            subject: `Storage Notice Received - ${record.id}`,
            html: brandedHtml(`<p>Hi ${record.requesterName || ''},</p><p>Thank you. We have recorded that the items below are stored in the container. They are <strong>not</strong> part of the company inventory.</p>${detail}`),
            includeManagerCc: false
          });
          await sendEmail({
            to: process.env.CONTAINER_MANAGER_EMAIL || record.requesterEmail,
            subject: `Storage Notice (not in the inventory tracker) - ${record.id}`,
            html: brandedHtml(`<p>For your information: items have been placed in the container for storage. They are owned by the team below and are not added to the inventory system.</p>${detail}`)
          });
          break;
        }
        if (!Array.isArray(body.itemLines) || body.itemLines.length === 0) {
          return res.status(400).json({ error: 'At least one item line is required' });
        }
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          supplier: body.supplier,
          itemLines: enrichItemLines(body.itemLines),
          status: 'Pending Receipt'
        });
        await sendReceiptEmail(record);
        break;
      }

      case 'Request Available Inventory': {
        if (!Array.isArray(body.categories) || body.categories.length === 0) {
          return res.status(400).json({ error: 'At least one category is required' });
        }
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          categories: body.categories,
          subCategories: Array.isArray(body.subCategories) && body.subCategories.length ? body.subCategories : ['All'],
          owners: Array.isArray(body.owners) ? body.owners : [],
          status: 'Pending Review'
        });
        await sendReceiptEmail(record);
        break;
      }

      case 'Personal/Non-Company Item Storage': {
        // The waiver is no longer generated/sent immediately - the Container
        // Manager must first sign to confirm physical receipt of the item
        // (see POST /api/requests/:id/confirm-item-receipt below). Only once
        // both signatures exist is the final waiver PDF built and emailed.
        if (!body.requesterSignatureDataUrl) {
          return res.status(400).json({ error: 'Signature required for the waiver' });
        }
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          itemDescription: body.itemDescription,
          expectedRemovalDate: body.expectedRemovalDate,
          requesterSignedAt: new Date().toISOString(),
          status: 'Pending Manager Receipt Confirmation'
        });
        const sigPath = db.saveSignature(`waiver-${record.id}`, body.requesterSignatureDataUrl);
        db.updateRequest(record.id, { waiverSignaturePath: sigPath });
        record = db.getRequest(record.id);

        await sendReceiptEmail(record);
        break;
      }

      case 'Maintenance/Damage/Safety Report': {
        if (!body.requesterSignatureDataUrl) {
          return res.status(400).json({ error: 'Signature is required' });
        }
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          maintenanceCategory: body.maintenanceCategory,
          description: body.description,
          requesterSignedAt: new Date().toISOString(),
          maintenanceStatus: 'Reported',
          status: 'Reported'
        });
        const sigPath = db.saveSignature(`maint-req-${record.id}`, body.requesterSignatureDataUrl);
        db.updateRequest(record.id, { requesterSignaturePath: sigPath });
        record = db.getRequest(record.id);
        const reportPath = await generateMaintenanceReportPdf(record);
        db.updateRequest(record.id, { maintenanceReportPath: reportPath });
        record = db.getRequest(record.id);
        await sendMaintenanceRequestEmails(record, reportPath);
        break;
      }

      case 'Borrow Company Property': {
        const rawLines = Array.isArray(body.borrowLines) && body.borrowLines.length ? body.borrowLines
          : [{ itemId: body.itemId, quantity: body.quantity, otherDescription: body.otherDescription }];
        const borrowLines = [];
        const wanted = {};
        for (const rl of rawLines.slice(0, 20)) {
          const id = String(rl.itemId || '').trim();
          const qty = Math.max(1, Math.floor(Number(rl.quantity) || 1));
          if (id.toUpperCase() === 'OTHER') {
            const desc = String(rl.otherDescription || '').trim().slice(0, 300);
            if (desc.length < 3) return res.status(400).json({ error: 'Please describe the company property you want to borrow (for example "Event tent 3x3 m" or "Folding tables").' });
            borrowLines.push({ itemId: 'OTHER', description: desc, size: '', quantity: qty });
            continue;
          }
          const it = db.getItem(id);
          if (!it) return res.status(400).json({ error: 'Please choose each item from the list (type its name, then pick it).' });
          wanted[it.itemId] = (wanted[it.itemId] || 0) + qty;
          if (db.currentStock(it.itemId) < wanted[it.itemId]) {
            return res.status(400).json({ error: `${it.description}${it.size ? ' (' + it.size + ')' : ''} is not available right now. Please choose another one.` });
          }
          borrowLines.push({ itemId: it.itemId, description: it.description, size: it.size || '', quantity: qty });
        }
        record = db.addRequest({
          borrowLines,
          itemId: borrowLines[0].itemId,
          itemDescription: borrowLines[0].description,
          itemSize: borrowLines[0].size,
          quantity: borrowLines[0].quantity,
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          expectedReturnDate: body.expectedReturnDate,
          status: 'Pending Approval'
        });
        await sendReceiptEmail(record);
        break;
      }

      case 'Giveaway/Merchandise Return or Exchange': {
        const subType = body.subType === 'Exchange' ? 'Exchange' : 'Return';

        if (subType === 'Exchange') {
          // Exchange goes through its own signature chain: Requester ->
          // Container/Inventory Custodian (prepares both the returned item and the
          // replacement) -> Chris (physical count & release). Paola is
          // skipped for this sub-type per the updated SOP.
          if (!body.requesterSignatureDataUrl) {
            return res.status(400).json({ error: 'Signature is required for an exchange request' });
          }
          const rawLines = [
            { itemId: body.originalItemId, quantity: body.originalQuantity || 1, size: body.originalSize, colour: body.originalColour, lineType: 'return' }
          ];
          if (body.replacementItemId) {
            rawLines.push({ itemId: body.replacementItemId, quantity: body.replacementQuantity || 1, size: body.replacementSize, colour: body.replacementColour, lineType: 'replacement' });
          }
          record = db.addRequest({
            type: body.type,
            subType,
            requesterName: body.requesterName,
            requesterEmail: body.requesterEmail,
            originalRequestId: body.originalRequestId,
            reason: body.reason,
            itemLines: enrichItemLines(rawLines),
            requesterSignedAt: new Date().toISOString(),
            status: 'Pending Manager Preparation'
          });
          const sigPath = db.saveSignature(`requester-exchange-${record.id}`, body.requesterSignatureDataUrl);
          db.updateRequest(record.id, { requesterSignaturePath: sigPath });
          record = db.getRequest(record.id);

          await sendReceiptEmail(record);
          await sendEmail({
            to: process.env.CONTAINER_MANAGER_EMAIL,
            subject: `Prepare Exchange Items - ${record.id}`,
            html: irfEmailHtml(record, record.itemLines, `A new Replacement/Exchange request needs preparation. Please prepare the returned item for receipt and the replacement item for issue, then sign it off in the Requests Log once ready.`),
            extraCc: process.env.CHRIS_EMAIL
          });
        } else {
          record = db.addRequest({
            type: body.type,
            subType,
            requesterName: body.requesterName,
            requesterEmail: body.requesterEmail,
            originalRequestId: body.originalRequestId,
            originalItemId: body.originalItemId,
            reason: body.reason,
            replacementItemId: body.replacementItemId,
            replacementQuantity: body.replacementQuantity,
            status: 'Pending Inspection'
          });
          await sendReceiptEmail(record);
        }
        break;
      }

      case 'Return Company Property': {
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          itemId: body.itemId,
          quantity: body.quantity,
          condition: body.condition,
          status: 'Pending Inspection'
        });
        await sendReceiptEmail(record);
        break;
      }

      case 'Key Holder Waiver Record': {
        // Two purposes in one type:
        // - "Key Holder Waiver": registers someone as an authorized key
        //   holder for the container (a standing record of who holds a key).
        //   Goes through the full signature chain: Requester -> Paola ->
        //   Shameera (witness), and produces a signed PDF.
        // - "Access Request": a one-off request to access the container for
        //   a stated purpose/date. No Paola/Shameera sign-off - it goes
        //   straight to the Container/Inventory Custodian (CC Lynsey + Yousef).
        if (!body.requesterSignatureDataUrl) {
          return res.status(400).json({ error: 'Signature is required' });
        }
        const khSubType = body.subType === 'Access Request' ? 'Access Request' : 'Key Holder Waiver';
        record = db.addRequest({
          type: body.type,
          subType: khSubType,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          role: body.role,
          accessReason: body.accessReason,
          accessDate: body.accessDate,
          purpose: body.purpose,
          requiredDate: body.requiredDate,
          requesterSignedAt: new Date().toISOString(),
          status: khSubType === 'Access Request' ? 'Pending Manager Review' : 'Pending Paola Signature'
        });
        const sigPath = db.saveSignature(`keyholder-${record.id}`, body.requesterSignatureDataUrl);
        db.updateRequest(record.id, { requesterSignaturePath: sigPath });
        record = db.getRequest(record.id);

        if (khSubType === 'Access Request') {
          await sendEmail({
            to: record.requesterEmail,
            subject: `Request Received - ${record.id}`,
            html: brandedHtml(`<p>Hi ${record.requesterName || ''},</p><p>We've received your container access request <strong>${record.id}</strong>.</p><p>The Container/Inventory Custodian has been notified.</p>`)
          });
          await sendEmail({
            to: process.env.CONTAINER_MANAGER_EMAIL,
            subject: `Container Access Request - ${record.id}`,
            html: brandedHtml(`
              <p>A new Container Access Request has been submitted.</p>
              <p><strong>Requester:</strong> ${record.requesterName} (${record.requesterEmail})<br/>
              <strong>Role/Department:</strong> ${record.role || '-'}<br/>
              <strong>Purpose:</strong> ${record.purpose || '-'}<br/>
              <strong>Date Required:</strong> ${record.requiredDate || '-'}</p>
            `),
            extraCc: process.env.YOUSEF_EMAIL
          });
        } else {
          await sendReceiptEmail(record);
          const approveUrl = `${BASE_URL}/approve.html?token=${record.approvalToken}`;
          await sendEmail({
            to: process.env.PAOLA_EMAIL,
            extraCc: APPROVAL_CC,
            subject: `Signature Needed - Key Holder Waiver Record ${record.id}`,
            html: brandedHtml(`
              <p>Dear Paola,</p>
              <p>A new Key Holder Waiver Record needs your signature.</p>
              <p><strong>Key Holder:</strong> ${record.requesterName}<br/>
              <strong>Role/Department:</strong> ${record.role || '-'}<br/>
              <strong>Reason for Access:</strong> ${record.accessReason || '-'}<br/>
              <strong>Date Access Granted:</strong> ${record.accessDate || '-'}</p>
              <p><a href="${approveUrl}">Review & sign</a></p>
            `)
          });
        }
        break;
      }

      case 'Incident/Damage Report': {
        // SOP section 15. Goes to the Container/Inventory Custodian, with the
        // managers (MANAGER_CC_EMAIL, plus INCIDENT_CC_EMAIL if set) and
        // Shameera copied. Items involved must not be used until cleared.
        if (!String(body.description || '').trim()) {
          return res.status(400).json({ error: 'Please describe what happened' });
        }
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          incidentType: body.incidentType || 'Other',
          incidentDateTime: body.incidentDateTime || '',
          incidentLocation: body.incidentLocation || '',
          itemAffected: body.itemAffected || '',
          description: body.description,
          immediateAction: body.immediateAction || '',
          recommendedFollowUp: body.recommendedFollowUp || '',
          incidentPhotos: [],
          incidentLog: [],
          status: 'Reported'
        });
        const photoNames = [];
        for (const dataUrl of (Array.isArray(body.photos) ? body.photos : []).slice(0, 4)) {
          try { photoNames.push(db.saveIncidentPhoto(`incident-${record.id}`, dataUrl)); } catch (e) { /* skip a bad photo, keep the report */ }
        }
        if (photoNames.length) db.updateRequest(record.id, { incidentPhotos: photoNames });
        record = db.getRequest(record.id);
        await sendIncidentEmails(record);
        break;
      }

      default: {
        record = db.addRequest({
          type: body.type,
          requesterName: body.requesterName,
          requesterEmail: body.requesterEmail,
          description: body.description,
          status: 'Submitted'
        });
        await sendReceiptEmail(record);
      }
    }

    if (record && Array.isArray(body.proofPhotos) && body.proofPhotos.length) {
      const names = [];
      for (const d of body.proofPhotos.slice(0, 4)) { try { names.push(db.saveIncidentPhoto(`proof-${record.id}`, d)); } catch (e) { /* skip a bad photo */ } }
      if (names.length) record = db.updateRequest(record.id, { proofPhotos: names });
    }
    await regenerateLiveExcel();
    RECENT_SUBMISSIONS.set(dupKey, { ts: Date.now(), id: record.id });
    res.json(record);
  } catch (err) {
    RECENT_SUBMISSIONS.delete(dupKey);
    console.error(err);
    res.status(500).json({ error: 'Failed to submit request', details: err.message });
  }
});

// ---------- REQUESTS: LIST / GET ----------
// Manager-only: the requests log contains other people's names/emails and
// internal status detail. (Public, token-based flows - approve, confirm
// release, borrow-return - use their own token-scoped routes below and are
// unaffected by this.)
app.get('/api/requests', requireAnyRole, (req, res) => {
  const requests = [...db.getRequests()].filter((r) => (req.role !== 'maintenance' || r.type === MAINTENANCE_TYPE) && (req.role !== 'approver' || approverCanSee(r))).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json(requests);
});
app.get('/api/requests/:id', requireAnyRole, (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || !maintenanceScopeOk(req, r) || (req.role === 'approver' && !approverCanSee(r))) return res.status(404).json({ error: 'Not found' });
  res.json(r);
});

// ---------- APPROVAL CHAIN: Paola ----------
app.get('/api/approve/:token', (req, res) => {
  const r = db.getRequestByToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'Invalid or expired link' });
  res.json({ ...r, signerName: PAOLA_NAME });
});

// Shared by the emailed link and the in-app approval (Requests Log).
async function applyApproval(r, decision, approverName, signatureDataUrl) {
  const sigPath = db.saveSignature(`approver-${r.id}`, signatureDataUrl);
  const nextStatus = decision === 'Approved'
    ? (r.type === 'Key Holder Waiver Record' ? 'Approved by Paola - Awaiting Shameera Signature' : 'Approved by Paola - Awaiting Manager Preparation')
    : 'Rejected';
  const updated = db.updateRequest(r.id, {
    approverName,
    approverSignaturePath: sigPath,
    approverSignedAt: new Date().toISOString(),
    approverDecision: decision,
    status: nextStatus
  });

  if (decision === 'Approved') {
    if (r.type === 'Key Holder Waiver Record') {
      // Straight to Shameera for her witness signature - reuses the same
      // token/page as Chris's step for the other request types.
      const khLabel = updated.subType === 'Access Request' ? 'Container Access Request' : 'Key Holder Waiver Record';
      const shameeraUrl = `${BASE_URL}/confirm-release.html?token=${updated.chrisToken}`;
      await sendEmail({
        to: process.env.SHAMEERA_EMAIL,
        subject: `Signature Needed - ${khLabel} ${updated.id}`,
        html: brandedHtml(`
          <p>${khLabel} ${updated.id} has been signed by ${approverName} and now needs your witness signature.</p>
          <p><strong>${updated.subType === 'Access Request' ? 'Requester' : 'Key Holder'}:</strong> ${updated.requesterName}<br/>
          <strong>Role/Department:</strong> ${updated.role || '-'}<br/>
          ${updated.subType === 'Access Request'
            ? `<strong>Purpose:</strong> ${updated.purpose || '-'}<br/><strong>Date Required:</strong> ${updated.requiredDate || '-'}`
            : `<strong>Reason for Access:</strong> ${updated.accessReason || '-'}`}
          </p>
          <p><a href="${shameeraUrl}">Review & sign</a></p>
        `)
      });
    } else {
      // Goes to the Container/Inventory Custodian to physically prepare the items next,
      // with Chris CC'd so he has visibility from this point on (he does the
      // physical count and release once the Manager has prepared everything).
      await sendEmail({
        to: process.env.CONTAINER_MANAGER_EMAIL,
        subject: `Prepare Items - ${updated.id}`,
        html: irfEmailHtml(updated, updated.itemLines, `Request ${updated.id} was approved by ${approverName}. Please prepare the item(s) for release, then sign it off in the Requests Log once ready.`),
        extraCc: process.env.CHRIS_EMAIL
      });
    }
  } else {
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Request Rejected - ${updated.id}`,
      html: brandedHtml(`<p>Your request ${updated.id} was not approved.</p>`)
    });
  }
  return updated;
}

app.post('/api/approve/:token', async (req, res) => {
  const r = db.getRequestByToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'Invalid or expired link' });
  if (r.approverDecision) return res.status(400).json({ error: `Already ${r.approverDecision} by ${r.approverName}` });
  const { decision, signatureDataUrl } = req.body;
  if (!signatureDataUrl) return res.status(400).json({ error: 'Signature required' });
  res.json(await applyApproval(r, decision, PAOLA_NAME, signatureDataUrl));
});

// Resend the approval email to Paola for a request still waiting on her.
app.post('/api/requests/:id/resend-approval', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || !needsApproverSignature(r)) return res.status(404).json({ error: 'This request is not waiting for Paola' });
  if (!process.env.PAOLA_EMAIL) return res.status(400).json({ error: 'PAOLA_EMAIL is not set in Render' });
  const approveUrl = `${BASE_URL}/approve.html?token=${r.approvalToken}`;
  const html = r.type === 'Key Holder Waiver Record'
    ? brandedHtml(`<p>Dear Paola,</p><p>A Key Holder Waiver Record needs your signature.</p><p><strong>Key Holder:</strong> ${r.requesterName}<br/><strong>Role/Department:</strong> ${r.role || '-'}<br/><strong>Reason for Access:</strong> ${r.accessReason || '-'}</p><p><a href="${approveUrl}">Review &amp; sign</a></p>`)
    : irfEmailHtml(r, r.itemLines, `Dear Paola,</p><p>Reminder: this Inventory Request Form still needs your approval.<br/><a href="${approveUrl}">Review &amp; sign</a>`);
  const result = await sendEmail({ to: process.env.PAOLA_EMAIL, extraCc: APPROVAL_CC, subject: `Approval Needed - ${r.id}`, html });
  if (!result.delivered) return res.status(502).json({ error: result.error || 'The email could not be sent' });
  res.json({ ok: true, sentTo: process.env.PAOLA_EMAIL });
});

// Approver (Paola) signs from the Requests Log with her own password.
app.post('/api/requests/:id/approver-decision', requireAnyRole, async (req, res) => {
  if (req.role !== 'approver' && req.role !== 'manager') return res.status(403).json({ error: 'Not allowed' });
  const r = db.getRequest(req.params.id);
  if (!r || !needsApproverSignature(r)) return res.status(404).json({ error: 'This request is not waiting for your approval' });
  const { decision, signatureDataUrl } = req.body || {};
  if (!['Approved', 'Rejected'].includes(decision)) return res.status(400).json({ error: 'Choose Approve or Reject' });
  if (!signatureDataUrl) return res.status(400).json({ error: 'Signature required' });
  const updated = await applyApproval(r, decision, PAOLA_NAME, signatureDataUrl);
  if (req.role === 'manager') {
    // Approver signed in person on the Custodian's screen - keep a note of that in the record.
    res.json(db.updateRequest(r.id, { approverRecordedBy: 'Container/Inventory Custodian (approver signed in person)' }));
  } else res.json(updated);
});

// ---------- APPROVAL CHAIN: Chris ----------
app.get('/api/confirm-release/:token', (req, res) => {
  const r = db.getRequestByChrisToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'Invalid or expired link' });
  res.json({ ...r, signerName: r.type === 'Key Holder Waiver Record' ? '' : CHRIS_NAME });
});

app.post('/api/confirm-release/:token', async (req, res) => {
  const r = db.getRequestByChrisToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'Invalid or expired link' });
  if ((r.releaseBatches || []).length) return res.status(400).json({ error: 'This request is being released in batches. Use the batch link.' });
  const { decision, signatureDataUrl } = req.body;
  const chrisName = r.type === 'Key Holder Waiver Record' ? String(req.body.chrisName || '').trim() : CHRIS_NAME;
  if (!signatureDataUrl || !chrisName) return res.status(400).json({ error: 'Name and signature required' });

  // ---- Key Holder Waiver Record: this token's signer is Shameera
  // (witness). No inventory is involved. ----
  if (r.type === 'Key Holder Waiver Record') {
    const sigPath = db.saveSignature(`shameera-${r.id}`, signatureDataUrl);
    let updated = db.updateRequest(r.id, {
      shameeraName: chrisName,
      shameeraSignaturePath: sigPath,
      shameeraSignedAt: new Date().toISOString(),
      shameeraDecision: decision,
      status: decision === 'Approved' ? 'Completed' : 'Rejected'
    });
    const khLabel = updated.subType === 'Access Request' ? 'Container Access Request' : 'Key Holder Waiver Record';
    if (decision === 'Approved') {
      if (updated.subType !== 'Access Request') db.upsertKeyHolder(updated.requesterName, 'waiver', { waiverId: updated.id, email: updated.requesterEmail || '' });
      const pdfPath = await generateKeyHolderWaiverPdf(updated);
      updated = db.updateRequest(r.id, { keyHolderWaiverPdfPath: pdfPath });
      await sendEmail({
        to: updated.requesterEmail,
        subject: `${khLabel} Completed - ${updated.id}`,
        html: brandedHtml(`<p>Your ${khLabel} ${updated.id} has been fully signed by Paola and Shameera. The signed record is attached.</p>`),
        attachments: [{ filename: `KeyHolderWaiver-${updated.id}.pdf`, path: pdfPath }],
        extraCc: [process.env.PAOLA_EMAIL, process.env.SHAMEERA_EMAIL].filter(Boolean)
      });
    } else {
      await sendEmail({
        to: updated.requesterEmail,
        subject: `${khLabel} Not Approved - ${updated.id}`,
        html: brandedHtml(`<p>Your ${khLabel} ${updated.id} was not approved at the witnessing stage.</p>`)
      });
    }
    return res.json(updated);
  }

  // ---- Stock Out / Exchange: this token's signer is Chris (physical count & release) ----
  const sigPath = db.saveSignature(`chris-${r.id}`, signatureDataUrl);
  let updated = db.updateRequest(r.id, {
    chrisName,
    chrisSignaturePath: sigPath,
    chrisSignedAt: new Date().toISOString(),
    chrisDecision: decision,
    status: decision === 'Approved' ? 'Fulfilled' : 'Rejected'
  });

  if (decision === 'Approved') {
    // This is now the final step: Chris does the physical count and release,
    // so stock is deducted here (never earlier - a request is never itself
    // an inventory transaction) and the fully-signed IRF is finalized.
    if (r.type === 'Giveaway/Merchandise Return or Exchange') {
      if (Array.isArray(updated.itemLines)) {
        for (const line of updated.itemLines) {
          if (line.lineType === 'replacement') {
            db.addMovement({
              itemId: line.itemId,
              type: 'Exchange - Replacement Issued',
              quantityChange: -Math.abs(Number(line.quantity) || 0),
              requestId: updated.id,
              performedBy: chrisName,
              notes: 'Physical count & release confirmed by Chris'
            });
          } else {
            db.addMovement({
              itemId: line.itemId,
              type: 'Exchange - Item Returned',
              quantityChange: Math.abs(Number(line.quantity) || 0),
              requestId: updated.id,
              performedBy: chrisName,
              notes: 'Physical count & release confirmed by Chris'
            });
          }
        }
      }
      const irfPath = await generateExchangeIRFPdf(updated, updated.itemLines);
      updated = db.updateRequest(r.id, { irfPdfPath: irfPath, status: 'Completed' });
      await regenerateLiveExcel();
      await sendEmail({
        to: updated.requesterEmail,
        subject: `Exchange Completed - ${updated.id}`,
        html: brandedHtml(`<p>Your return/exchange request ${updated.id} has been physically checked and released. The signed Replacement/Exchange Form is attached.</p>`),
        attachments: [{ filename: `Exchange-${updated.id}.pdf`, path: irfPath }]
      });
    } else {
      if (Array.isArray(updated.itemLines)) {
        for (const line of updated.itemLines) {
          db.addMovement({
            itemId: line.itemId,
            type: 'Stock Out',
            quantityChange: -Math.abs(Number(line.quantity) || 0),
            requestId: updated.id,
            performedBy: chrisName,
            notes: 'Physical count & release confirmed by Chris'
          });
        }
      }
      const irfPath = await generateIRFPdf(updated, updated.itemLines);
      updated = db.updateRequest(r.id, { irfPdfPath: irfPath });
      await regenerateLiveExcel();
      await sendEmail({
        to: updated.requesterEmail,
        subject: `Items Ready for Collection - ${updated.id}`,
        html: brandedHtml(`<p>Your items for request ${updated.id} have been physically counted and released. The fully signed Inventory Request Form is attached.</p>`),
        attachments: [{ filename: `IRF-${updated.id}.pdf`, path: irfPath }]
      });
    }
  } else {
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Request Rejected - ${updated.id}`,
      html: brandedHtml(`<p>Your request ${updated.id} was not approved at the physical count &amp; release stage.</p>`)
    });
  }
  res.json(updated);
});

// ---------- Container/Inventory Custodian: prepare items (between Paola and Chris) ----------
// The Manager signs to confirm the item(s) have been pulled and prepared for
// release. This does NOT touch inventory - stock only moves once Chris does
// the physical count & release below (see IMPORTANT CONTROL RULE).
app.post('/api/requests/:id/prepare', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if ((r.releaseBatches || []).length) return res.status(400).json({ error: 'This request is being released in batches. Use Record items taken.' });
  const { managerName, managerSignatureDataUrl } = req.body;
  if (!managerSignatureDataUrl || !managerName) {
    return res.status(400).json({ error: 'Manager name and signature are required' });
  }
  const sigPath = db.saveSignature(`manager-prepare-${r.id}`, managerSignatureDataUrl);
  const updated = db.updateRequest(r.id, {
    managerName,
    managerSignaturePath: sigPath,
    managerSignedAt: new Date().toISOString(),
    status: 'Prepared - Awaiting Chris Release'
  });
  const chrisUrl = `${BASE_URL}/confirm-release.html?token=${updated.chrisToken}`;
  await sendEmail({
    to: process.env.CHRIS_EMAIL,
    subject: `Physical Count & Release Needed - ${updated.id}`,
    html: irfEmailHtml(updated, updated.itemLines, `Request ${updated.id} has been prepared by ${managerName} and is ready for physical count and release.<br/><a href="${chrisUrl}">Review & sign</a>`)
  });
  res.json(updated);
});

// ---------- STOCK OUT IN BATCHES (partial releases verified by Chris) ----------
// The custodian records how many she has taken so far; each batch goes to Chris
// to count & sign. Stock only drops when Chris signs that batch. Repeats until
// everything Paola approved has been taken.
function batchLines(r) {
  return Array.isArray(r.itemLines) ? r.itemLines : [];
}
function batchReleased(r) {
  const out = batchLines(r).map(() => 0);
  (r.releaseBatches || []).filter((b) => b.status === 'Verified').forEach((b) => b.lines.forEach((l) => { out[l.lineIndex] += l.quantity; }));
  return out;
}
function batchTotals(r) {
  const rel = batchReleased(r);
  const total = batchLines(r).reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const done = rel.reduce((s, n) => s + n, 0);
  return { rel, total, done };
}
function batchStatusText(r) {
  const { total, done } = batchTotals(r);
  const pending = (r.releaseBatches || []).find((b) => b.status === 'Awaiting Chris');
  if (pending) return `Partly Released (${done} of ${total}) - Batch ${pending.number} Awaiting Chris`;
  return `Partly Released (${done} of ${total})`;
}
function canBatch(r) {
  return r && r.type === 'Stock Out - Giveaway/Merchandise' && r.status && (r.status.includes('Awaiting Manager Preparation') || r.status.startsWith('Partly Released'));
}

app.post('/api/requests/:id/release-batch', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (!canBatch(r)) return res.status(400).json({ error: 'This request is not ready for items to be recorded (it must be approved by Paola, and not yet finished).' });
  if ((r.releaseBatches || []).some((b) => b.status === 'Awaiting Chris')) return res.status(400).json({ error: 'A batch is still waiting for Chris. Wait for him to sign, or cancel it first.' });
  const { managerName, managerSignatureDataUrl } = req.body;
  if (!managerName || !managerSignatureDataUrl) return res.status(400).json({ error: 'Your name and signature are required.' });
  const quantities = Array.isArray(req.body.quantities) ? req.body.quantities : [];
  const rel = batchReleased(r);
  const lines = [];
  for (let i = 0; i < batchLines(r).length; i++) {
    const q = Math.floor(Number(quantities[i]) || 0);
    if (q < 0) return res.status(400).json({ error: 'Quantities cannot be negative.' });
    if (!q) continue;
    const l = r.itemLines[i];
    const left = (Number(l.quantity) || 0) - rel[i];
    if (q > left) return res.status(400).json({ error: `${l.itemId}: only ${left} left to take (approved ${l.quantity}, already taken ${rel[i]}).` });
    if (l.itemId && db.getItem(l.itemId) && db.currentStock(l.itemId) < q) return res.status(400).json({ error: `${l.itemId}: not enough stock (${db.currentStock(l.itemId)} in stock).` });
    lines.push({ lineIndex: i, itemId: l.itemId, description: l.description, size: l.size, colour: l.colour, quantity: q });
  }
  if (!lines.length) return res.status(400).json({ error: 'Enter how many you took for at least one item.' });
  const number = (r.releaseBatches || []).length + 1;
  const sigPath = db.saveSignature(`manager-batch-${r.id}-${number}`, managerSignatureDataUrl);
  const batch = { id: `B${number}`, number, token: db.generateApprovalToken(), status: 'Awaiting Chris', lines, note: String(req.body.note || '').slice(0, 300), managerName, managerSignaturePath: sigPath, createdAt: new Date().toISOString() };
  let updated = db.updateRequest(r.id, { releaseBatches: [...(r.releaseBatches || []), batch], managerName, managerSignaturePath: sigPath, managerSignedAt: batch.createdAt });
  updated = db.updateRequest(r.id, { status: batchStatusText(updated) });
  const url = `${BASE_URL}/confirm-release.html?batch=${batch.token}`;
  await sendEmail({
    to: process.env.CHRIS_EMAIL,
    subject: `Physical Count & Release Needed - ${updated.id} (Batch ${number})`,
    html: irfEmailHtml(updated, lines.map((l) => ({ ...l })), `Batch ${number} of request ${updated.id} has been taken by ${managerName}. Please count these item(s) and sign to confirm.<br/><a href="${url}">Review & sign</a>`)
  });
  res.json(updated);
});

app.post('/api/requests/:id/release-batch/:batchId/cancel', requireAdmin, (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const b = (r.releaseBatches || []).find((x) => x.id === req.params.batchId);
  if (!b || b.status !== 'Awaiting Chris') return res.status(400).json({ error: 'Only a batch waiting for Chris can be cancelled.' });
  b.status = 'Cancelled'; b.cancelledAt = new Date().toISOString();
  let updated = db.updateRequest(r.id, { releaseBatches: r.releaseBatches });
  updated = db.updateRequest(r.id, { status: batchTotals(updated).done ? batchStatusText(updated) : 'Approved by Paola - Awaiting Manager Preparation' });
  res.json(updated);
});

// Close early: some approved items will not be taken.
app.post('/api/requests/:id/release-batch-close', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (!r.status || !r.status.startsWith('Partly Released')) return res.status(400).json({ error: 'Only a partly released request can be closed early.' });
  if ((r.releaseBatches || []).some((b) => b.status === 'Awaiting Chris')) return res.status(400).json({ error: 'A batch is still waiting for Chris.' });
  const updated = db.updateRequest(r.id, { status: 'Fulfilled', closedEarly: true, closedEarlyNote: String(req.body.note || '').slice(0, 300), closedEarlyAt: new Date().toISOString() });
  res.json(updated);
});

function findBatch(token) {
  for (const r of db.getRequests()) {
    const b = (r.releaseBatches || []).find((x) => x.token === token);
    if (b) return { r, b };
  }
  return null;
}
app.get('/api/release-batch/:token', (req, res) => {
  const f = findBatch(req.params.token);
  if (!f) return res.status(404).json({ error: 'Invalid or expired link' });
  const { r, b } = f;
  const { total, done } = batchTotals(r);
  res.json({ id: r.id, type: r.type, requesterName: r.requesterName, approverName: r.approverName, eventProject: r.eventProject, purpose: r.purpose, signerName: CHRIS_NAME, batch: { number: b.number, status: b.status, managerName: b.managerName, lines: b.lines, chrisName: b.chrisName, chrisSignedAt: b.chrisSignedAt }, progress: { done, total } });
});
app.post('/api/release-batch/:token', async (req, res) => {
  const f = findBatch(req.params.token);
  if (!f) return res.status(404).json({ error: 'Invalid or expired link' });
  const { r, b } = f;
  if (b.status !== 'Awaiting Chris') return res.status(400).json({ error: `This batch was already ${b.status}.` });
  const { decision, signatureDataUrl } = req.body;
  if (!signatureDataUrl || !['Approved', 'Rejected'].includes(decision)) return res.status(400).json({ error: 'Signature required' });
  const sigPath = db.saveSignature(`chris-${r.id}-${b.id}`, signatureDataUrl);
  b.chrisName = CHRIS_NAME; b.chrisSignaturePath = sigPath; b.chrisSignedAt = new Date().toISOString();
  if (decision === 'Approved') {
    // Re-check: never release more than is left.
    const rel = batchReleased(r);
    for (const l of b.lines) {
      const left = (Number(r.itemLines[l.lineIndex].quantity) || 0) - rel[l.lineIndex];
      if (l.quantity > left) return res.status(400).json({ error: `${l.itemId}: more than what is left to take.` });
    }
    b.status = 'Verified';
    for (const l of b.lines) {
      db.addMovement({ itemId: l.itemId, type: 'Stock Out', quantityChange: -Math.abs(l.quantity), requestId: r.id, performedBy: CHRIS_NAME, notes: `Batch ${b.number} - physical count & release confirmed by Chris` });
    }
  } else b.status = 'Rejected';
  let updated = db.updateRequest(r.id, { releaseBatches: r.releaseBatches });
  const t = batchTotals(updated);
  if (decision === 'Approved') {
    const pdfPath = await generateIRFPdf({ ...updated, id: `${updated.id}-${b.id}`, managerName: b.managerName, managerSignaturePath: b.managerSignaturePath, managerSignedAt: b.createdAt, chrisName: CHRIS_NAME, chrisSignaturePath: sigPath, chrisSignedAt: b.chrisSignedAt }, b.lines);
    b.pdfPath = pdfPath;
    const complete = t.done >= t.total;
    updated = db.updateRequest(r.id, { releaseBatches: updated.releaseBatches.map((x) => (x.id === b.id ? { ...x, pdfPath } : x)), status: complete ? 'Fulfilled' : batchStatusText(updated), ...(complete ? { irfPdfPath: pdfPath } : {}) });
    await regenerateLiveExcel();
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Items Released (Batch ${b.number}) - ${updated.id}`,
      html: brandedHtml(`<p>Batch ${b.number} of your request ${updated.id} has been counted and released (${t.done} of ${t.total} items so far).${complete ? ' All approved items have now been released.' : ''} The signed form is attached.</p>`),
      attachments: [{ filename: `IRF-${updated.id}-${b.id}.pdf`, path: pdfPath }]
    });
  } else {
    updated = db.updateRequest(r.id, { status: t.done ? batchStatusText(updated) : 'Approved by Paola - Awaiting Manager Preparation' });
  }
  res.json({ id: updated.id, status: updated.status });
});

// ---------- Container/Inventory Custodian: confirm receipt of personal/non-company item ----------
// Signs to confirm the item has physically been received into the container.
// Only after this signature does the final waiver (both signatures) get
// generated and emailed - it is not sent at submission time any more.
app.post('/api/requests/:id/confirm-item-receipt', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const { managerName, managerSignatureDataUrl } = req.body;
  if (!managerSignatureDataUrl || !managerName) {
    return res.status(400).json({ error: 'Manager name and signature are required' });
  }
  const sigPath = db.saveSignature(`manager-receipt-${r.id}`, managerSignatureDataUrl);
  let updated = db.updateRequest(r.id, {
    managerName,
    managerSignaturePath: sigPath,
    managerSignedAt: new Date().toISOString(),
    status: 'Approved - Stored'
  });
  const waiverPath = await generateWaiverPdf(updated);
  updated = db.updateRequest(r.id, { waiverPdfPath: waiverPath });
  await sendEmail({
    to: updated.requesterEmail,
    extraCc: APPROVAL_CC, // custodian's own copy
    subject: `Signed Waiver - ${updated.id}`,
    html: brandedHtml(`<p>Hello ${updated.requesterName},</p><p>Attached is your signed waiver for storing a personal/non-company item in the container. Physical receipt of the item has been confirmed by the Container/Inventory Custodian. A copy has also been sent to the custodian.</p>`),
    attachments: [{ filename: `Waiver-${updated.id}.pdf`, path: waiverPath }]
  });
  res.json(updated);
});

// ---------- GENERIC ADMIN ACTION: approve/reject/fulfill ----------
app.patch('/api/requests/:id', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const { action, managerSignatureDataUrl, managerName, notes } = req.body;

  if (action === 'fulfill') {
    if (Array.isArray(r.itemLines) && r.itemLines.length > 0 && !managerSignatureDataUrl) {
      return res.status(400).json({ error: 'Manager signature is required to fulfill this request' });
    }
    let managerSignaturePath = r.managerSignaturePath;
    if (managerSignatureDataUrl) {
      managerSignaturePath = db.saveSignature(`manager-${r.id}`, managerSignatureDataUrl);
    }
    if (Array.isArray(r.itemLines)) {
      for (const line of r.itemLines) {
        db.addMovement({
          itemId: line.itemId,
          type: 'Stock Out',
          quantityChange: -Math.abs(Number(line.quantity) || 0),
          requestId: r.id,
          performedBy: managerName || 'Container/Inventory Custodian',
          notes: notes || ''
        });
      }
    }
    const irfPath = await generateIRFPdf({ ...r, managerName, managerSignedAt: new Date().toISOString(), managerSignaturePath }, r.itemLines);
    const updated = db.updateRequest(r.id, {
      status: 'Fulfilled',
      managerName,
      managerSignaturePath,
      managerSignedAt: new Date().toISOString(),
      irfPdfPath: irfPath
    });
    await regenerateLiveExcel();
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Items Ready for Collection - ${updated.id}`,
      html: brandedHtml(`<p>Your items for request ${updated.id} have been released and are ready for collection. The fully signed Inventory Request Form is attached.</p>`),
      attachments: [{ filename: `IRF-${updated.id}.pdf`, path: irfPath }]
    });
    return res.json(updated);
  }

  if (action === 'reject') {
    const updated = db.updateRequest(r.id, { status: 'Rejected' });
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Request Rejected - ${updated.id}`,
      html: brandedHtml(`<p>Your request ${updated.id} was rejected. ${notes ? 'Reason: ' + notes : ''}</p>`)
    });
    return res.json(updated);
  }

  if (action === 'approve') {
    const updated = db.updateRequest(r.id, { status: 'Approved' });
    return res.json(updated);
  }

  res.status(400).json({ error: 'Unknown action' });
});

app.post('/api/requests/:id/ready-for-collection', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const updated = db.updateRequest(r.id, { status: 'Ready for Collection' });
  await sendEmail({
    to: updated.requesterEmail,
    subject: `Ready for Collection - ${updated.id}`,
    html: brandedHtml(`<p>Your request ${updated.id} is ready for collection.</p>`)
  });
  res.json(updated);
});

// ---------- Request Available Inventory: send catalog ----------
app.post('/api/requests/:id/send-inventory', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const items = db.getItems();
  const wantsAllCategories = Array.isArray(r.categories) && r.categories.includes('All');
  const wantsAllSubs = !Array.isArray(r.subCategories) || r.subCategories.length === 0 || r.subCategories.includes('All');
  const wantsAllOwners = !Array.isArray(r.owners) || r.owners.length === 0 || r.owners.includes('All');
  const filtered = items.filter((i) => {
    // (older requests stored the product type in "categories", so match either level)
    const categoryMatch = wantsAllCategories || (r.categories || []).includes(i.category) || (r.categories || []).includes(i.subCategory);
    const subMatch = wantsAllSubs || (r.subCategories || []).includes(i.subCategory);
    const ownerMatch = wantsAllOwners || (r.owners || []).includes(i.owner);
    return categoryMatch && subMatch && ownerMatch;
  });
  const rows = filtered.map(itemAvailabilityLine).join('');
  const scopeText = [
    wantsAllCategories ? 'all categories' : (r.categories || []).join(', '),
    wantsAllSubs ? null : `Sub Category: ${(r.subCategories || []).join(', ')}`,
    wantsAllOwners ? null : `Owner: ${(r.owners || []).join(', ')}`
  ].filter(Boolean).join(' | ');
  const html = brandedHtml(`
    <p>Hi ${r.requesterName},</p>
    <p>Here is the current available inventory for ${scopeText}:</p>
    <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;">
      <tr style="background:#f2f2f2;"><th>Photo</th><th>Item ID</th><th>Description</th><th>Category</th><th>Sub Category</th><th>Brand</th><th>Size</th><th>Colour</th><th>Owner</th><th>Available</th></tr>
      ${rows || '<tr><td colspan="10">No items found</td></tr>'}
    </table>
    <p><a href="${BASE_URL}">Submit a request for the items you need</a></p>
  `);
  await sendEmail({ to: r.requesterEmail, subject: `Available Inventory - ${r.id}`, html });
  const updated = db.updateRequest(r.id, { status: 'Sent' });
  res.json(updated);
});

// ---------- Stock In: tick items one by one ----------
app.post('/api/requests/:id/stockin-log-items', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const { indexes, performedBy } = req.body; // array of item-line indexes to log now
  if (!Array.isArray(indexes) || indexes.length === 0) return res.status(400).json({ error: 'No items selected' });

  const alreadyDone = new Set(r.fulfilledItemIndexes || []);
  const newlyLogged = [];
  for (const idx of indexes) {
    if (alreadyDone.has(idx)) continue;
    const line = r.itemLines[idx];
    if (!line) continue;
    let item = db.getItem(line.itemId);
    if (!item) {
      item = db.addItem({ itemId: line.itemId, description: line.description || line.itemId, ...classify(line.category, line.subCategory, line.itemId), owner: line.owner || '', size: line.size || '', colour: line.colour || '' });
    }
    db.addMovement({
      itemId: line.itemId,
      type: 'Stock In',
      quantityChange: Math.abs(Number(line.quantity) || 0),
      requestId: r.id,
      performedBy: performedBy || 'Container/Inventory Custodian',
      notes: `Stock In from request ${r.id}`
    });
    alreadyDone.add(idx);
    newlyLogged.push(line);
  }

  const allDone = r.itemLines.every((_, i) => alreadyDone.has(i));
  const updated = db.updateRequest(r.id, {
    fulfilledItemIndexes: Array.from(alreadyDone),
    status: allDone ? 'Completed' : 'Partially Received'
  });
  await regenerateLiveExcel();

  if (newlyLogged.length) {
    const rows = newlyLogged.map((l, i) => `<tr><td>${i + 1}</td><td>${l.itemId}</td><td>${l.description || ''}</td><td>${l.quantity}</td></tr>`).join('');
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Stock In Logged - ${updated.id}`,
      html: brandedHtml(`
        <p>The following item(s) from your Stock In request ${updated.id} have been received and logged:</p>
        <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;width:100%;">
          <tr style="background:#f2f2f2;"><th>#</th><th>Item ID</th><th>Description</th><th>Qty</th></tr>
          ${rows}
        </table>
        <p>Status: ${updated.status}</p>
      `)
    });
  }
  res.json(updated);
});

// ---------- Return/Exchange fulfillment ----------
app.post('/api/requests/:id/exchange-fulfill', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const { returnedItemId, returnedQuantity, returnCondition, replacementItemId, replacementQuantity, performedBy } = req.body;

  const returnsToStock = ['Unused / New', 'Good condition'].includes(returnCondition);
  if (returnedItemId && returnedQuantity) {
    db.addMovement({
      itemId: returnedItemId,
      type: returnsToStock ? 'Exchange - Item Returned' : 'Damage / Write-Off',
      quantityChange: returnsToStock ? Math.abs(Number(returnedQuantity)) : 0,
      requestId: r.id,
      performedBy: performedBy || 'Container/Inventory Custodian',
      notes: `Condition: ${returnCondition || 'not specified'}`
    });
  }
  if (replacementItemId && replacementQuantity) {
    db.addMovement({
      itemId: replacementItemId,
      type: 'Exchange - Replacement Issued',
      quantityChange: -Math.abs(Number(replacementQuantity)),
      requestId: r.id,
      performedBy: performedBy || 'Container/Inventory Custodian',
      notes: `Replacement for exchange request ${r.id}`
    });
  }
  const updated = db.updateRequest(r.id, { status: 'Completed', returnedItemId, returnedQuantity, returnCondition, replacementItemId, replacementQuantity });
  await regenerateLiveExcel();
  await sendEmail({
    to: updated.requesterEmail,
    subject: `Return/Exchange Completed - ${updated.id}`,
    html: brandedHtml(`<p>Your return/exchange request ${updated.id} has been completed by the Container/Inventory Custodian.</p>`)
  });
  res.json(updated);
});

// ---------- Borrow Company Property ----------
// Keeps the Bike Register status in step with loans of company bikes.
function setBikeLoanStatus(itemId, status) {
  try {
    const it = db.getItem(itemId);
    if (it && it.bikeId) db.upsertBike({ bikeId: it.bikeId, status });
  } catch (e) { console.error('[loan] bike status not updated:', e.message); }
}
// Who borrowed what: one row per borrow request (company bikes, helmets and any other borrowed property).
function borrowLinesOf(r) {
  if (Array.isArray(r.borrowLines) && r.borrowLines.length) return r.borrowLines;
  return [{ itemId: r.itemId, description: r.itemDescription || '', size: r.itemSize || '', quantity: r.quantity || 1 }];
}
function loanRows() {
  const rows = [];
  for (const r of db.getRequests().filter((x) => x.type === 'Borrow Company Property')) {
    for (const l of borrowLinesOf(r)) {
      const it = db.getItem(l.itemId) || {};
      rows.push({
        requestId: r.id, who: r.requesterName || '', email: r.requesterEmail || '', itemId: l.itemId || '',
        item: l.description || it.description || '', size: l.size || it.size || '', bikeId: it.bikeId || '',
        qty: l.quantity || 1, requestedAt: r.createdAt, borrowedAt: r.borrowedAt || '', expectedReturn: r.expectedReturnDate || '',
        returnedAt: r.borrowReturnConfirmedAt || '', condition: r.returnCondition || '', status: r.status
      });
    }
  }
  return rows.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}
app.get('/api/loans', requireManagerOrMaintenance, (req, res) => res.json(loanRows()));

app.post('/api/requests/:id/borrow-approve', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const lines = borrowLinesOf(r);
  const need = {};
  for (const l of lines) {
    const it = l.itemId !== 'OTHER' && db.getItem(l.itemId);
    if (!it) continue;
    need[l.itemId] = (need[l.itemId] || 0) + (Number(l.quantity) || 1);
    if (db.currentStock(l.itemId) < need[l.itemId]) return res.status(400).json({ error: `${it.description} is already out on loan or out of stock, so this request cannot be approved yet.` });
  }
  for (const l of lines) {
    if (l.itemId === 'OTHER') continue;
    db.addMovement({
      itemId: l.itemId,
      type: 'Borrowed',
      quantityChange: -Math.abs(Number(l.quantity) || 1),
      requestId: r.id,
      performedBy: 'Container/Inventory Custodian',
      notes: `Borrowed, expected return ${r.expectedReturnDate || 'n/a'}`
    });
  }
  const updated = db.updateRequest(r.id, { status: 'Borrowed - Awaiting Return', borrowedAt: new Date().toISOString() });
  for (const l of lines) setBikeLoanStatus(l.itemId, `On loan - ${r.requesterName}`);
  await regenerateLiveExcel();
  const returnUrl = `${BASE_URL}/borrow-return.html?token=${updated.borrowReturnToken}`;
  await sendEmail({
    to: updated.requesterEmail,
    subject: `Approved for Collection - ${updated.id}`,
    html: brandedHtml(`
      <p>Your borrow request ${updated.id} has been approved. Please collect the item from the Container/Inventory Custodian.</p>
      <p>Once you have returned the item, click the button below to let us know:</p>
      <p><a href="${returnUrl}" style="background:#2ea3f2;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;">I have returned this item</a></p>
    `)
  });
  res.json(updated);
});

// Staff asked to borrow but did not go ahead: close the request, put stock back and free the bike.
async function cancelBorrow(r, note) {
  const out = !!r.borrowedAt && !r.borrowReturnConfirmedAt;
  if (out) {
    for (const l of borrowLinesOf(r)) {
      if (l.itemId === 'OTHER') continue;
      db.addMovement({ itemId: l.itemId, type: 'Borrow Return', quantityChange: Math.abs(Number(l.quantity) || 1), requestId: r.id, performedBy: 'Container/Inventory Custodian', notes: 'Cancelled - staff did not proceed' });
      setBikeLoanStatus(l.itemId, 'Available');
    }
  }
  return db.updateRequest(r.id, { status: 'Cancelled - Did Not Proceed', cancelledAt: new Date().toISOString(), cancelNote: note || '' });
}
app.post('/api/requests/:id/borrow-cancel', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || r.type !== 'Borrow Company Property') return res.status(404).json({ error: 'Borrow request not found' });
  if (r.status === 'Completed' || r.fullPullOut || String(r.status).startsWith('Cancelled')) return res.status(400).json({ error: 'This request is already closed.' });
  const updated = await cancelBorrow(r, req.body && req.body.note);
  regenerateLiveExcel().catch(() => {});
  if (req.body && req.body.notify !== false) {
    await sendEmail({ to: updated.requesterEmail, subject: `Request Closed - ${updated.id}`, html: brandedHtml(`<p>Hello ${updated.requesterName},</p><p>Your borrow request ${updated.id} has been closed because it did not go ahead. If you still need the item, please submit a new request.</p>`) });
  }
  res.json(updated);
});
// Clears a stuck "On loan" status on a bike (closes the open loan if there is one).
app.post('/api/bikes/:id/clear-loan', requireAdmin, async (req, res) => {
  const b = db.getBike(req.params.id);
  if (!b) return res.status(404).json({ error: 'Bike not found' });
  const itemIds = db.getItems().filter((i) => String(i.bikeId) === String(b.bikeId)).map((i) => i.itemId);
  const open = db.getRequests().filter((r) => r.type === 'Borrow Company Property' && r.borrowedAt && !r.borrowReturnConfirmedAt && !String(r.status).startsWith('Cancelled') && r.status !== 'Completed' && !r.fullPullOut && borrowLinesOf(r).some((l) => itemIds.includes(l.itemId)));
  for (const r of open) await cancelBorrow(r, 'Cleared from the bike register');
  db.upsertBike({ bikeId: b.bikeId, status: 'Available' });
  regenerateLiveExcel().catch(() => {});
  res.json({ closed: open.map((r) => r.id), bike: bikeView(db.getBike(b.bikeId)) });
});
// Custodian swaps the bike/helmet on a borrow request that is still waiting for approval.
app.post('/api/requests/:id/borrow-change', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || r.type !== 'Borrow Company Property') return res.status(404).json({ error: 'Borrow request not found' });
  const lines = borrowLinesOf(r).map((l) => ({ ...l }));
  const idx = Math.max(0, Math.min(lines.length - 1, Number(req.body.lineIndex) || 0));
  const it = db.getItem(String(req.body.itemId || '').trim());
  if (!it) return res.status(400).json({ error: 'Please choose the item from the list.' });
  const qty = Number(lines[idx].quantity) || 1;
  const already = lines.filter((l, n) => n !== idx && l.itemId === it.itemId).reduce((a, l) => a + (Number(l.quantity) || 1), 0);
  const stillOut = !!r.borrowedAt && !r.borrowReturnConfirmedAt;   // approved, bike currently with the staff member
  const notYetTaken = !r.borrowedAt;                                // still waiting for approval
  if ((stillOut || notYetTaken) && db.currentStock(it.itemId) < qty + already) return res.status(400).json({ error: `${it.description}${it.size ? ' (' + it.size + ')' : ''} is not available right now.` });
  const before = lines[idx];
  lines[idx] = { itemId: it.itemId, description: it.description, size: it.size || '', quantity: qty };
  const patch = { borrowLines: lines, borrowChanges: [...(r.borrowChanges || []), { at: new Date().toISOString(), from: before.itemId, to: it.itemId }] };
  if (idx === 0) Object.assign(patch, { itemId: it.itemId, itemDescription: it.description, itemSize: it.size || '' });
  const updated = db.updateRequest(r.id, patch);
  if (r.borrowedAt && before.itemId !== 'OTHER') {
    // Approved or completed: move the Borrowed / Borrow Return entries to the right bike so stock and history stay correct.
    db.reassignRequestMovements(r.id, before.itemId, it.itemId);
    if (stillOut) { setBikeLoanStatus(before.itemId, 'Available'); setBikeLoanStatus(it.itemId, `On loan - ${r.requesterName}`); }
  }
  regenerateLiveExcel().catch(() => {});
  await sendEmail({
    to: updated.requesterEmail,
    subject: `Request Updated - ${updated.id}`,
    html: brandedHtml(`<p>Hello ${updated.requesterName},</p><p>Your borrow request ${updated.id} was updated by the Container/Inventory Custodian: <strong>${before.description || before.itemId}</strong> was changed to <strong>${it.description}${it.size ? ' (' + it.size + ')' : ''}</strong>.</p><p>No action is needed from you.</p>`)
  });
  res.json(updated);
});

// Units of an item that are outside the inventory because of this request (borrowed or pulled out, net of any returns).
function unitsOutFor(requestId, itemId) {
  return -db.getMovements().filter((m) => m.requestId === requestId && m.itemId === itemId).reduce((a, m) => a + (Number(m.quantityChange) || 0), 0);
}
const lineLabel = (l) => `${l.description || l.itemId}${l.size ? ' (' + l.size + ')' : ''}`;

// Custodian corrects the quantity on a borrow line (e.g. 11 -> 14). Stock is adjusted by the difference and logged.
app.post('/api/requests/:id/borrow-quantity', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || r.type !== 'Borrow Company Property') return res.status(404).json({ error: 'Borrow request not found' });
  if (String(r.status).startsWith('Cancelled')) return res.status(400).json({ error: 'This request was closed as "Did not proceed", so its quantity cannot be changed.' });
  if (r.status === 'Completed' && !r.fullPullOut) return res.status(400).json({ error: 'The items were already returned. If they were not returned after all, use "Full pull-out" instead.' });
  const lines = borrowLinesOf(r).map((l) => ({ ...l }));
  const idx = Math.max(0, Math.min(lines.length - 1, Number(req.body.lineIndex) || 0));
  const newQty = Math.floor(Number(req.body.quantity));
  if (!Number.isFinite(newQty) || newQty < 1 || newQty > 100000) return res.status(400).json({ error: 'Please enter a quantity of 1 or more.' });
  const line = lines[idx];
  const oldQty = Number(line.quantity) || 1;
  const delta = newQty - oldQty;
  if (delta === 0) return res.status(400).json({ error: 'That is the same quantity as before.' });
  const real = line.itemId !== 'OTHER' && !!db.getItem(line.itemId);
  const hasMovements = !!r.borrowedAt;
  if (real) {
    if (hasMovements && delta > 0 && db.currentStock(line.itemId) < delta) return res.status(400).json({ error: `Not enough in stock: ${lineLabel(line)} has ${db.currentStock(line.itemId)} available but ${delta} more are needed.` });
    if (!hasMovements) {
      const others = lines.filter((l, n) => n !== idx && l.itemId === line.itemId).reduce((a, l) => a + (Number(l.quantity) || 1), 0);
      if (db.currentStock(line.itemId) < newQty + others) return res.status(400).json({ error: `Not enough in stock: ${lineLabel(line)} has ${db.currentStock(line.itemId)} available.` });
    }
    if (hasMovements) {
      db.addMovement({
        itemId: line.itemId, type: (r.fullPullOut && delta > 0) ? 'Full Pull Out' : 'Quantity Correction', quantityChange: -delta, requestId: r.id,
        performedBy: 'Container/Inventory Custodian', notes: `Quantity corrected from ${oldQty} to ${newQty}`
      });
    }
  }
  line.quantity = newQty;
  const patch = { borrowLines: lines, quantityChanges: [...(r.quantityChanges || []), { at: new Date().toISOString(), itemId: line.itemId, from: oldQty, to: newQty }] };
  if (idx === 0) patch.quantity = newQty;
  const updated = db.updateRequest(r.id, patch);
  regenerateLiveExcel().catch(() => {});
  if (req.body.notify !== false) {
    await sendEmail({ to: updated.requesterEmail, subject: `Request Updated - ${updated.id}`, html: brandedHtml(`<p>Hello ${updated.requesterName},</p><p>The quantity for <strong>${lineLabel(line)}</strong> on request ${updated.id} was corrected by the Container/Inventory Custodian from ${oldQty} to <strong>${newQty}</strong>.</p>`) });
  }
  res.json(updated);
});

// Full pull-out: the items leave the inventory for good (no return expected). Quantities can be corrected at the same time.
app.post('/api/requests/:id/borrow-pullout', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || r.type !== 'Borrow Company Property') return res.status(404).json({ error: 'Borrow request not found' });
  if (r.fullPullOut) return res.status(400).json({ error: 'This request is already recorded as a full pull-out.' });
  if (String(r.status).startsWith('Cancelled')) return res.status(400).json({ error: 'This request was closed as "Did not proceed".' });
  const lines = borrowLinesOf(r).map((l) => ({ ...l }));
  const given = Array.isArray(req.body.quantities) ? req.body.quantities : [];
  for (let n = 0; n < lines.length; n++) {
    const q = Math.floor(Number(given[n]));
    if (given[n] !== undefined && given[n] !== '' && (!Number.isFinite(q) || q < 1 || q > 100000)) return res.status(400).json({ error: 'Please enter a quantity of 1 or more for every item.' });
    lines[n].quantity = Number.isFinite(q) && q >= 1 ? q : (Number(lines[n].quantity) || 1);
  }
  const stillOut = !!r.borrowedAt && !r.borrowReturnConfirmedAt;
  const target = {};
  for (const l of lines) if (l.itemId !== 'OTHER' && db.getItem(l.itemId)) target[l.itemId] = (target[l.itemId] || 0) + l.quantity;
  const deltas = {};
  for (const id of Object.keys(target)) {
    deltas[id] = target[id] - unitsOutFor(r.id, id);
    if (deltas[id] > 0 && db.currentStock(id) < deltas[id]) {
      const it = db.getItem(id);
      return res.status(400).json({ error: `Not enough in stock: ${it.description}${it.size ? ' (' + it.size + ')' : ''} has ${db.currentStock(id)} available but ${deltas[id]} more must leave the inventory.` });
    }
  }
  if (stillOut) db.retagRequestMovements(r.id, 'Borrowed', 'Full Pull Out');
  for (const id of Object.keys(deltas)) {
    if (deltas[id] === 0) continue;
    db.addMovement({
      itemId: id, type: deltas[id] > 0 ? 'Full Pull Out' : 'Quantity Correction', quantityChange: -deltas[id], requestId: r.id,
      performedBy: 'Container/Inventory Custodian',
      notes: `Full pull-out from the inventory${req.body.note ? ': ' + String(req.body.note).slice(0, 200) : ''}`
    });
  }
  const note = String(req.body.note || '').trim().slice(0, 300);
  const updated = db.updateRequest(r.id, {
    borrowLines: lines, quantity: lines[0].quantity, itemId: lines[0].itemId, status: 'Completed - Full Pull Out', fullPullOut: true,
    pulledOutAt: new Date().toISOString(), pullOutNote: note, borrowedAt: r.borrowedAt || new Date().toISOString()
  });
  for (const l of lines) { const it = l.itemId !== 'OTHER' && db.getItem(l.itemId); if (it && it.bikeId) setBikeLoanStatus(l.itemId, 'Pulled out of inventory'); }
  regenerateLiveExcel().catch(() => {});
  if (req.body.notify !== false) {
    const list = lines.map((l) => `${l.itemId === 'OTHER' ? 'Other: ' : ''}${lineLabel(l)} x ${l.quantity}`).join('<br/>');
    await sendEmail({ to: updated.requesterEmail, subject: `Request Updated - ${updated.id}`, html: brandedHtml(`<p>Hello ${updated.requesterName},</p><p>Your request ${updated.id} has been recorded as a <strong>full pull-out from the inventory</strong>. Nothing needs to be returned.</p><p>${list}</p>${note ? `<p><strong>Note:</strong> ${note.replace(/</g, '&lt;')}</p>` : ''}`) });
  }
  res.json(updated);
});

app.get('/api/borrow-return/:token', (req, res) => {
  const r = db.getRequestByBorrowToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'Invalid or expired link' });
  res.json(r);
});

app.post('/api/borrow-return/:token', async (req, res) => {
  const r = db.getRequestByBorrowToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'Invalid or expired link' });
  if (r.fullPullOut) return res.status(400).json({ error: 'This request was recorded as a full pull-out from the inventory, so nothing needs to be returned.' });
  const returnPhotos = [];
  if (req.body && req.body.photo) { try { returnPhotos.push(db.saveIncidentPhoto(`return-${r.id}`, req.body.photo)); } catch (e) { /* ignore a bad photo */ } }
  const updated = db.updateRequest(r.id, { status: 'Return Reported - Awaiting Inspection', borrowReturnReportedAt: new Date().toISOString(), ...(returnPhotos.length ? { returnPhotos } : {}) });
  await sendEmail({
    to: process.env.CONTAINER_MANAGER_EMAIL,
    subject: `Item Reported Returned - ${updated.id}`,
    html: brandedHtml(`<p>${updated.requesterName} has reported returning the item for request ${updated.id}. Please inspect and confirm in the admin dashboard.</p>`)
  });
  res.json(updated);
});

app.post('/api/requests/:id/borrow-confirm-return', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (r.fullPullOut) return res.status(400).json({ error: 'This request is a full pull-out, so there is no return to confirm.' });
  const { returnCondition, performedBy } = req.body;
  const lines = borrowLinesOf(r);
  for (const l of lines) {
    if (l.itemId === 'OTHER') continue;
    db.addMovement({
      itemId: l.itemId,
      type: 'Borrow Return',
      quantityChange: Math.abs(Number(l.quantity) || 1),
      requestId: r.id,
      performedBy: performedBy || 'Container/Inventory Custodian',
      notes: `Condition on return: ${returnCondition || 'not specified'}`
    });
  }
  const updated = db.updateRequest(r.id, { status: 'Completed', borrowReturnConfirmedAt: new Date().toISOString(), returnCondition });
  for (const l of lines) setBikeLoanStatus(l.itemId, 'Available');
  await regenerateLiveExcel();
  await sendEmail({
    to: updated.requesterEmail,
    subject: `Return Confirmed - ${updated.id}`,
    html: brandedHtml(`<p>The Container/Inventory Custodian has confirmed receipt of your returned item for request ${updated.id}. Thank you!</p>`)
  });
  res.json(updated);
});

// ---------- Maintenance status pipeline ----------
const MAINTENANCE_ACTIONS = [
  'Acknowledged - Under Review',
  'Site Inspection Scheduled',
  'Contacting Contractor',
  'Contractor Scheduled',
  'Awaiting Parts / Approval',
  'In Progress',
  'On Hold',
  'Completed'
];
app.post('/api/requests/:id/maintenance-status', requireManagerOrMaintenance, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || !maintenanceScopeOk(req, r)) return res.status(404).json({ error: 'Not found' });
  const { newStatus, managerName, managerSignatureDataUrl, contractorName, contractorSignatureDataUrl, comment, expectedDate } = req.body;
  if (!MAINTENANCE_ACTIONS.includes(newStatus)) return res.status(400).json({ error: 'Invalid status' });
  const note = String(comment || '').trim();

  if (newStatus === 'Completed') {
    if (!note) return res.status(400).json({ error: 'A completion comment is required' });
    if (!managerSignatureDataUrl) return res.status(400).json({ error: 'Signature required to mark as Completed' });
  }
  if (newStatus === 'On Hold' && !note) return res.status(400).json({ error: 'Please add a comment explaining why it is on hold' });

  const updates = { maintenanceStatus: newStatus, status: newStatus };
  if (managerName) updates.managerName = managerName;
  if (managerSignatureDataUrl) {
    updates.managerSignaturePath = db.saveSignature(`maint-mgr-${r.id}`, managerSignatureDataUrl);
    updates.managerSignedAt = new Date().toISOString();
  }
  if (contractorName) updates.contractorName = contractorName;
  if (contractorSignatureDataUrl) {
    updates.contractorSignaturePath = db.saveSignature(`maint-contractor-${r.id}`, contractorSignatureDataUrl);
    updates.contractorSignedAt = new Date().toISOString();
  }
  // Keep a full history of every action so the log shows what happened and when.
  const history = Array.isArray(r.maintenanceLog) ? [...r.maintenanceLog] : [];
  history.push({
    at: new Date().toISOString(),
    status: newStatus,
    by: managerName || (req.role === 'maintenance' ? 'Maintenance' : 'Custodian'),
    comment: note,
    contractor: contractorName || '',
    expectedDate: expectedDate || ''
  });
  updates.maintenanceLog = history;
  if (newStatus === 'Completed') updates.completionComment = note;
  let updated = db.updateRequest(r.id, updates);

  const reportPath = await generateMaintenanceReportPdf(updated);
  updated = db.updateRequest(r.id, { maintenanceReportPath: reportPath });

  const details = `
    <p><strong>Request:</strong> ${updated.id} (${updated.maintenanceCategory || 'Maintenance'})<br/>
    <strong>Your report:</strong> ${updated.description || '-'}</p>`;
  const extra = `${contractorName ? `<br/><strong>Contractor:</strong> ${contractorName}` : ''}${expectedDate ? `<br/><strong>Expected date:</strong> ${expectedDate}` : ''}${note ? `<br/><strong>Comment:</strong> ${note}` : ''}`;
  if (newStatus === 'Completed') {
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Maintenance Completed - ${updated.id}`,
      html: brandedHtml(`<p>Hi ${updated.requesterName || ''},</p><p>Your maintenance/damage/safety report has been <strong>completed</strong>.</p>${details}<p><strong>Completion note:</strong> ${note}</p><p>The signed report is attached.</p>`),
      attachments: [{ filename: `Maintenance-${updated.id}.pdf`, path: reportPath }]
    });
  } else {
    await sendEmail({
      to: updated.requesterEmail,
      subject: `Maintenance Update - ${updated.id}: ${newStatus}`,
      html: brandedHtml(`<p>Hi ${updated.requesterName || ''},</p><p>There is an update on your maintenance/damage/safety report.</p>${details}<p><strong>Latest action:</strong> ${newStatus}${extra}</p>`)
    });
  }
  res.json(updated);
});

// ---------- INCIDENT / DAMAGE REPORT: review status ----------
const INCIDENT_STATUSES = ['Under Review', 'Action Taken', 'Resolved'];
app.post('/api/requests/:id/incident-status', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r || r.type !== 'Incident/Damage Report') return res.status(404).json({ error: 'Not found' });
  const { newStatus, comment } = req.body || {};
  if (!INCIDENT_STATUSES.includes(newStatus)) return res.status(400).json({ error: 'Invalid status' });
  const note = String(comment || '').trim();
  if (newStatus === 'Resolved' && !note) return res.status(400).json({ error: 'Please add a comment on how it was resolved' });
  const log = [...(r.incidentLog || []), { at: new Date().toISOString(), status: newStatus, comment: note }];
  const updated = db.updateRequest(r.id, { status: newStatus, incidentLog: log });
  await sendEmail({
    to: r.requesterEmail,
    subject: `Incident Report ${r.id} - ${newStatus}`,
    html: brandedHtml(`<p>Hi ${escapeHtml(r.requesterName)},</p><p>Your incident/damage report <strong>${r.id}</strong> is now <strong>${escapeHtml(newStatus)}</strong>.</p>${note ? `<p><strong>Comment:</strong> ${escapeHtml(note)}</p>` : ''}`),
    extraCc: incidentCcList()
  });
  res.json(updated);
});


// ---------- CONTAINER DOOR LOG ----------
// A quick scan-and-tap log for key holders (separate from the formal request
// portal). The public page only lists approved key holders; the manager sees
// the full log, who is inside and which bikes are out.
const DOOR_PURPOSES = ['Personal bike (Take out)', 'Personal bike (Bring back)', 'Collect an item', 'Drop off an item', 'Inspection / cleaning', 'Other (please write)'];
const DOOR_OTHER = 'Other (please write)';
function doorSummary() {
  const log = db.getDoorLog().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { entries: log.reverse() };
}
app.get('/api/door/options', (req, res) => {
  res.json({
    keyHolders: db.getKeyHolders().filter((k) => k.active !== false).map((k) => k.name).sort((a, b) => a.localeCompare(b)),
    purposes: DOOR_PURPOSES
  });
});
app.post('/api/door/log', (req, res) => {
  const b = req.body || {};
  const holder = db.getKeyHolders().find((k) => k.active !== false && k.name.toLowerCase() === String(b.name || '').trim().toLowerCase());
  if (!holder) return res.status(400).json({ error: 'Your name is not on the key holder list. Please ask the Container/Inventory Custodian to add you.' });
  const purpose = DOOR_PURPOSES.includes(b.purpose) ? b.purpose : '';
  if (!purpose) return res.status(400).json({ error: 'Please choose the purpose of your visit' });
  const note = String(b.note || '').trim().slice(0, 300);
  if (purpose === DOOR_OTHER && !note) return res.status(400).json({ error: 'Please write the purpose of your visit' });
  let photo = '';
  if (b.photo) { try { photo = db.saveIncidentPhoto('door', b.photo); } catch (e) { return res.status(400).json({ error: 'That photo could not be read. Please try another one.' }); } }
  const entry = db.addDoorEntry({ name: holder.name, direction: 'In', purpose, note, photo });
  regenerateLiveExcel().catch(() => {});
  res.json({ ok: true, entry });
});
app.get('/api/door/log', requireAdmin, (req, res) => {
  res.json({ ...doorSummary(), keyHolders: db.getKeyHolders() });
});
app.post('/api/door/keyholders', requireAdmin, (req, res) => {
  const name = String((req.body || {}).name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name is required' });
  res.json(db.upsertKeyHolder(name, 'manual'));
});
app.post('/api/door/keyholders/:id/active', requireAdmin, (req, res) => {
  const k = db.setKeyHolderActive(req.params.id, !!(req.body || {}).active);
  if (!k) return res.status(404).json({ error: 'Not found' });
  res.json(k);
});
app.get('/api/door/qr.png', async (req, res) => {
  try {
    const QRCode = require('qrcode');
    const buf = await QRCode.toBuffer(`${BASE_URL}/door.html`, { width: 700, margin: 2, errorCorrectionLevel: 'M' });
    res.type('png').send(buf);
  } catch (e) { res.status(500).send('QR failed'); }
});

// ---------- BIKE REGISTER + SERVICE LOG ----------
// Readable by the manager and by Yousef (maintenance); only the manager can
// add/import bikes. Both can log a service.
const SERVICE_TYPES = ['Basic service', 'Full service', 'Safety check', 'Repair', 'Inspection', 'Other'];
function addMonths(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  if (isNaN(d)) return '';
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
function bikeView(b) {
  b = { ...b, photoUrl: b.photo ? `/data/photos/${encodeURIComponent(b.photo)}` : '', bikePhotoUrl: b.bikePhoto ? `/data/photos/${encodeURIComponent(b.bikePhoto)}?v=${b.bikePhotoVersion || 1}` : '' };
  const services = [...(b.services || [])].sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const last = services[0] || null;
  const withNext = services.find((s) => s.nextServiceDate);
  const next = withNext ? withNext.nextServiceDate : '';
  const today = new Date().toISOString().slice(0, 10);
  let dueState = 'none';
  if (next) {
    const days = Math.round((new Date(next) - new Date(today)) / 86400000);
    dueState = days < 0 ? 'overdue' : days <= 14 ? 'soon' : 'ok';
  }
  return { ...b, services, lastServiceDate: last ? last.date : '', lastServiceType: last ? last.type : '', nextServiceDate: next, dueState };
}
app.get('/api/bikes', requireManagerOrMaintenance, (req, res) => {
  res.json(db.getBikes().map(bikeView));
});
app.get('/api/bikes/export', requireManagerOrMaintenance, async (req, res) => {
  try {
    const wb = sheets.bikeRegisterWorkbook(db.getBikes(), loanRows());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Bike-Register-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/bikes/:id', requireManagerOrMaintenance, (req, res) => {
  const b = db.getBike(req.params.id);
  if (!b) return res.status(404).json({ error: 'Bike not found' });
  res.json({ ...bikeView(b), loans: loanRows().filter((l) => String(l.bikeId) === String(b.bikeId)) });
});
// Photo of the bike itself (for staff reference). Optionally copied to every bike of the same brand/model/colour.
app.post('/api/bikes/:id/photo', requireAdmin, (req, res) => {
  try {
    const b = db.getBike(req.params.id);
    if (!b) return res.status(404).json({ error: 'Bike not found' });
    const norm = (x) => String(x || '').trim().toLowerCase();
    const targets = [b];
    if (req.body.sameModel && (norm(b.brand) || norm(b.model))) {
      for (const o of db.getBikes()) {
        if (o.bikeId !== b.bikeId && norm(o.brand) === norm(b.brand) && norm(o.model) === norm(b.model) && norm(o.colour) === norm(b.colour)) targets.push(o);
      }
    }
    const v = Date.now();
    for (const t of targets) {
      const key = 'BIKE-' + String(t.bikeId).replace(/[^A-Za-z0-9_-]/g, '_');
      db.savePhoto(key, req.body.photoDataUrl);
      db.upsertBike({ bikeId: t.bikeId, bikePhoto: key + '.jpg', bikePhotoVersion: v });
      for (const it of db.getItems()) if (String(it.bikeId) === String(t.bikeId)) db.savePhoto(it.itemId, req.body.photoDataUrl); // shows in the borrow list
    }
    res.json({ updated: targets.map((t) => t.bikeId), bike: bikeView(db.getBike(b.bikeId)) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/bikes', requireAdmin, (req, res) => {
  const b = req.body || {};
  if (!String(b.bikeId || '').trim()) return res.status(400).json({ error: 'Bike tag number is required' });
  const clean = {};
  for (const k of ['bikeId', 'description', 'brand', 'model', 'size', 'colour', 'serialNumber', 'location', 'status', 'owner', 'notes', 'itemId']) {
    if (b[k] !== undefined) clean[k] = String(b[k]).trim();
  }
  const saved = db.upsertBike(clean);
  regenerateLiveExcel().catch(() => {});
  res.json(bikeView(saved));
});
function cleanService(s, who) {
  const date = String(s.date || '').slice(0, 10);
  const type = SERVICE_TYPES.includes(s.type) ? s.type : 'Other';
  let nextServiceDate = String(s.nextServiceDate || '').slice(0, 10);
  if (!nextServiceDate && date) {
    if (type === 'Basic service') nextServiceDate = addMonths(date, 1);
    else if (type === 'Full service') nextServiceDate = addMonths(date, 12);
  }
  return {
    date, type,
    reportedFault: String(s.reportedFault || '').trim(),
    workDone: String(s.workDone || '').trim(),
    partsUsed: String(s.partsUsed || '').trim(),
    mechanic: String(s.mechanic || '').trim(),
    conditionAfter: String(s.conditionAfter || '').trim(),
    followUp: String(s.followUp || '').trim(),
    nextServiceDate,
    notes: String(s.notes || '').trim(),
    loggedBy: who
  };
}
app.post('/api/bikes/:id/services', requireManagerOrMaintenance, (req, res) => {
  const s = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s.date || ''))) return res.status(400).json({ error: 'Service date is required' });
  if (!String(s.workDone || '').trim() && !String(s.reportedFault || '').trim()) return res.status(400).json({ error: 'Please describe the work done or the fault reported' });
  const updated = db.addBikeService(req.params.id, cleanService(s, req.role === 'maintenance' ? 'Yousef' : 'Custodian'));
  if (!updated) return res.status(404).json({ error: 'Bike not found' });
  regenerateLiveExcel().catch(() => {});
  res.json(bikeView(updated));
});
// Bulk import (rows parsed from a CSV in the browser). Safe to run again: bikes
// are matched on tag number and identical service lines are not duplicated.
const BIKE_FIELD_ALIASES = {
  bikeId: ['bikeid', 'bike id', 'tag', 'tag number', 'tag no', 'bike tag', 'bike tag number', 'bike no', 'bike number', 'bike', 'id', 'asset tag', 'asset number'],
  description: ['description', 'name', 'bike name', 'details', 'bike details'],
  brand: ['brand', 'make', 'manufacturer'],
  model: ['model', 'type', 'bike model'],
  size: ['size', 'frame size'],
  colour: ['colour', 'color'],
  serialNumber: ['serial', 'serial number', 'serial no', 'frame number', 'frame no'],
  location: ['location', 'rack', 'storage location'],
  owner: ['owner', 'team'],
  status: ['status'],
  notes: ['notes', 'remarks', 'comment', 'comments'],
  date: ['service date', 'date', 'date serviced', 'date inspected', 'last service', 'last service date'],
  type: ['service type', 'service', 'type of service'],
  reportedFault: ['reported fault', 'fault', 'issue', 'problem'],
  workDone: ['work done', 'work completed', 'service done', 'work', 'service details'],
  partsUsed: ['parts used', 'parts', 'parts replaced'],
  mechanic: ['mechanic', 'service provider', 'serviced by', 'provider', 'mechanic or service provider'],
  conditionAfter: ['condition after service', 'condition', 'condition after'],
  followUp: ['follow-up action', 'follow up', 'follow-up', 'follow up action'],
  nextServiceDate: ['next service date', 'next service', 'next recommended service date', 'next due']
};
function pickField(row, field) {
  const norm = {};
  for (const k of Object.keys(row)) norm[String(k).trim().toLowerCase().replace(/\s+/g, ' ')] = row[k];
  for (const a of BIKE_FIELD_ALIASES[field]) if (norm[a] !== undefined && String(norm[a]).trim() !== '') return String(norm[a]).trim();
  return '';
}
function toIsoDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/); // day/month/year (UAE style)
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  const d = new Date(s);
  return isNaN(d) ? '' : d.toISOString().slice(0, 10);
}
app.post('/api/bikes/import', requireAdmin, (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  if (!rows.length) return res.status(400).json({ error: 'No rows to import' });
  let bikesAdded = 0, bikesUpdated = 0, servicesAdded = 0, skipped = 0;
  for (const row of rows) {
    const bikeId = pickField(row, 'bikeId');
    if (!bikeId) { skipped++; continue; }
    const existing = db.getBike(bikeId);
    const fields = { bikeId };
    for (const f of ['description', 'brand', 'model', 'size', 'colour', 'serialNumber', 'location', 'owner', 'status', 'notes']) {
      const v = pickField(row, f);
      if (v) fields[f] = v;
    }
    db.upsertBike(fields);
    existing ? bikesUpdated++ : bikesAdded++;
    const date = toIsoDate(pickField(row, 'date'));
    const workDone = pickField(row, 'workDone');
    const fault = pickField(row, 'reportedFault');
    if (date && (workDone || fault)) {
      const rawType = pickField(row, 'type');
      const type = SERVICE_TYPES.find((x) => x.toLowerCase() === rawType.toLowerCase()) || (/full/i.test(rawType) ? 'Full service' : /basic/i.test(rawType) ? 'Basic service' : 'Other');
      const svc = cleanService({
        date, type, reportedFault: fault, workDone,
        partsUsed: pickField(row, 'partsUsed'), mechanic: pickField(row, 'mechanic'),
        conditionAfter: pickField(row, 'conditionAfter'), followUp: pickField(row, 'followUp'),
        nextServiceDate: toIsoDate(pickField(row, 'nextServiceDate'))
      }, 'Imported');
      const cur = db.getBike(bikeId);
      const dup = (cur.services || []).some((x) => x.date === svc.date && x.type === svc.type && x.workDone === svc.workDone);
      if (!dup) { db.addBikeService(bikeId, svc); servicesAdded++; }
    }
  }
  regenerateLiveExcel().catch(() => {});
  res.json({ bikesAdded, bikesUpdated, servicesAdded, skipped });
});

// Signed PDFs (IRF, waiver, maintenance report) contain other people's
// signatures and personal detail, so - same as the Requests Log itself -
// these are manager-only downloads.
app.get('/api/requests/:id/maintenance-report', requireManagerOrMaintenance, async (req, res) => {
  const r = db.getRequest(req.params.id);
  const filePath = r && maintenanceScopeOk(req, r) && await db.ensureLocalFile(r.maintenanceReportPath);
  if (!filePath) return res.status(404).send('Not found');
  res.download(filePath);
});

app.get('/api/requests/:id/waiver', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  const filePath = r && await db.ensureLocalFile(r.waiverPdfPath);
  if (!filePath) return res.status(404).send('Not found');
  res.download(filePath);
});

app.get('/api/requests/:id/irf', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  const filePath = r && await db.ensureLocalFile(r.irfPdfPath);
  if (!filePath) return res.status(404).send('Not found');
  res.download(filePath);
});

app.get('/api/requests/:id/key-holder-waiver', requireAdmin, async (req, res) => {
  const r = db.getRequest(req.params.id);
  const filePath = r && await db.ensureLocalFile(r.keyHolderWaiverPdfPath);
  if (!filePath) return res.status(404).send('Not found');
  res.download(filePath);
});

// ---------- Reports ----------
app.get('/api/reports/generate', requireAdmin, async (req, res) => {
  const data = buildReportData(req.query.month);
  res.json({ data });
});
app.get('/api/reports/pdf', requireAdmin, async (req, res) => {
  const data = buildReportData(req.query.month);
  const pdfPath = await generateMonthlyReportPdf(data);
  res.download(pdfPath, `Container-Report-${data.period.key}.pdf`);
});
app.get('/api/reports/excel', requireAdmin, async (req, res) => {
  const wb = await sheets.reportWorkbook(req.query.month);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Container-Report-${analytics.periodRange(req.query.month).key}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});
app.get('/api/sheets/monthly-count', requireAdmin, async (req, res) => {
  const wb = await sheets.monthlyCountWorkbook(req.query.month);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Monthly-Count-Sheet-${analytics.periodRange(req.query.month).key}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});
app.get('/api/sheets/quarterly-audit', requireAdmin, async (req, res) => {
  const wb = await sheets.quarterlyAuditWorkbook(req.query.quarter);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Quarterly-Audit-Sheet-${analytics.quarterRange(req.query.quarter).key}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

app.post('/api/reports/send-now', requireAdmin, async (req, res) => {
  const data = buildReportData((req.body || {}).month);
  const pdfPath = await generateMonthlyReportPdf(data);
  await sendEmail({
    to: process.env.CONTAINER_MANAGER_EMAIL,
    subject: `Container Report - ${data.period.label}`,
    html: brandedHtml(reportSummaryHtml(data)),
    attachments: [{ filename: `Container-Report-${data.period.key}.pdf`, path: pdfPath }],
    includeManagerCc: true
  });
  res.json({ sent: true });
});

// ---------- Email check (manager) ----------
app.post('/api/admin/test-email', requireAdmin, async (req, res) => {
  const to = String((req.body || {}).to || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return res.status(400).json({ error: 'Type a valid email address' });
  const em = require('./email');
  const r = await em.sendEmail({ to, subject: 'WSE Container System - test email', html: brandedHtml('<p>This is a test email from the WSE Container Management System. If you can read this, email sending works.</p>'), includeManagerCc: false });
  res.json({
    delivered: !!r.delivered, error: r.error || null, mode: em.emailMode(),
    settings: { EMAIL_WEBHOOK_URL: em.WEBHOOK_URL_SET ? 'set' : 'MISSING', EMAIL_WEBHOOK_SECRET: em.WEBHOOK_SECRET_SET ? 'set' : 'MISSING' }
  });
});

app.get('/api/admin/email-log', requireAdmin, (req, res) => {
  const em = require('./email');
  res.json({ mode: em.emailMode(), log: em.getEmailLog().slice(0, 40) });
});
app.post('/api/admin/email-retry', requireAdmin, async (req, res) => {
  res.json(await require('./email').retryFailedEmails());
});

// ---------- Delete ONE request (e.g. a test order) ----------
app.get('/api/requests/:id/delete-preview', requireAdmin, (req, res) => {
  const r = db.getRequest(req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  res.json({ id: r.id, linkedMovements: db.linkedMovementIds(r.id).length });
});
app.delete('/api/requests/:id', requireAdmin, async (req, res) => {
  const b = req.body || {};
  if (b.confirm !== 'DELETE') return res.status(400).json({ error: 'Confirmation missing' });
  const result = db.deleteRequest(req.params.id, b.reverseStock === true);
  if (!result) return res.status(404).json({ error: 'Not found' });
  try { await db.flush(); } catch (e) { return res.status(500).json({ error: e.message }); }
  regenerateLiveExcel().catch(() => {});
  console.log(`[admin] Request ${req.params.id} deleted (${result.movementsRemoved} stock movement(s) removed)`);
  res.json({ ok: true, ...result });
});

// ---------- Clear test requests (before go-live) ----------
app.get('/api/admin/clear-requests/preview', requireAdmin, (req, res) => {
  res.json(db.previewClearRequests());
});
app.post('/api/admin/clear-requests', requireAdmin, async (req, res) => {
  const b = req.body || {};
  if (b.confirm !== 'DELETE') return res.status(400).json({ error: 'Type DELETE to confirm' });
  const result = db.clearRequests(b.reverseStock !== false);
  try { await db.flush(); } catch (e) { return res.status(500).json({ error: e.message }); }
  regenerateLiveExcel().catch(() => {});
  console.log(`[admin] Requests log cleared: ${result.requestsRemoved} requests, ${result.movementsRemoved} stock movements removed`);
  res.json({ ok: true, ...result });
});

// ---------- Fallback ----------
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Render stops the old server on every redeploy / spin-down: finish any save in progress first.
process.on('SIGTERM', async () => {
  try { await db.flush(8000); } catch (e) { console.error('[storage] Shutdown before save confirmed:', e.message); }
  process.exit(0);
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException] Server stayed alive:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection] Server stayed alive:', err);
});

app.listen(PORT, async () => {
  try {
    await db.init();
  } catch (e) {
    // Never run on empty/fallback data - fail loudly so the problem is fixed, not hidden.
    console.error('[storage] FATAL: could not open permanent storage:', e.message);
    process.exit(1);
  }
  console.log(`WSE Container Management System running on ${BASE_URL} (port ${PORT})`);
  if (ADMIN_PASSWORD === 'change-this-password') {
    console.warn('[warning] Using default ADMIN_PASSWORD - change this in your .env file!');
  }
  if (!process.env.EMAIL_HOST || !process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
    console.warn('[warning] SMTP is not configured - emails will be written to data/outbox/ instead of sent.');
  }
  if (!process.env.MANAGER_CC_EMAIL) {
    console.warn('[warning] MANAGER_CC_EMAIL is not set - no one will be CC\'d on request emails.');
  } else {
    console.log(`[info] Manager CC enabled for all request-lifecycle emails: ${process.env.MANAGER_CC_EMAIL}`);
  }
  try {
    await regenerateLiveExcel();
  } catch (e) {
    console.error('Failed initial Excel export:', e.message);
  }
});
