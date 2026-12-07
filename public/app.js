// public/app.js

// ---------- MANAGER MODE ----------
// Requesters get the Catalog + Request Portal only. Everything else
// (Dashboard, Movement Log, Requests Log, Reports, and the item Location
// field in the Catalog) is gated behind the Container/Inventory Custodian's password.
// The password itself is only ever held in memory + sessionStorage for this
// browser tab - it is sent as a header on manager-only calls, and the server
// independently re-checks it on every one of those routes, so hiding these
// tabs in the UI is a convenience, not the actual security boundary.
let managerPassword = sessionStorage.getItem('wse_manager_password') || '';
let isManager = false;
let isMaintenance = false; // Yousef: sees only maintenance requests
let isApprover = false;    // Paola: sees and signs only the requests waiting for her approval

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}
let catalogPassword = sessionStorage.getItem('wse_catalog_password') || '';
function adminHeaders() {
  const h = { 'x-admin-password': managerPassword };
  if (catalogPassword) h['x-catalog-password'] = catalogPassword;
  return h;
}

function applyManagerUI() {
  document.querySelectorAll('.manager-only').forEach((el) => {
    const show = isManager || (isMaintenance && ['requests', 'bikes'].includes(el.dataset.tab)) || (isApprover && el.dataset.tab === 'requests');
    el.classList.toggle('hidden', !show);
  });
  const loggedIn = isManager || isMaintenance || isApprover;
  document.getElementById('managerLoginBox').classList.toggle('hidden', loggedIn);
  document.getElementById('managerStatusBox').classList.toggle('hidden', !loggedIn);
  document.getElementById('modeLabel').textContent = isApprover ? 'Approver mode is on' : isMaintenance ? 'Maintenance mode is on' : 'Manager mode is on';
  if (isMaintenance || isApprover) switchTab('requests');
  if (!loggedIn) {
    // If a requester was sitting on a manager-only tab when logged out, bounce to the Request Portal.
    const activeTab = document.querySelector('nav.tabs button.active')?.dataset.tab;
    if (['dashboard', 'movements', 'requests', 'bikes', 'door', 'reports'].includes(activeTab)) {
      switchTab('portal');
    }
  }
  loadCatalog();
  checkStorageStatus();
}

// Manager-only warning if the server is running without permanent storage.
async function checkStorageStatus() {
  const banner = document.getElementById('storageBanner');
  if (!banner) return;
  banner.classList.add('hidden');
  if (!isManager) return;
  try {
    const st = await api('/api/storage-status', { headers: adminHeaders() });
    if (!st.persistent || st.warning) {
      banner.innerHTML = '<strong>Data may not be saved permanently.</strong> ' + (st.warning || 'See the README (Permanent storage).');
      banner.classList.remove('hidden');
    }
  } catch (e) { /* banner is advisory only */ }
}

async function managerLogin() {
  const pw = document.getElementById('managerPasswordInput').value;
  try {
    const v = await api('/api/admin/verify', { method: 'POST', headers: { 'x-admin-password': pw } });
    managerPassword = pw;
    sessionStorage.setItem('wse_manager_password', pw);
    isManager = v.role === 'manager';
    isMaintenance = v.role === 'maintenance';
    isApprover = v.role === 'approver';
    document.getElementById('managerPasswordInput').value = '';
    applyManagerUI();
  } catch (e) {
    alert('Incorrect manager password.');
  }
}
function managerLogout() {
  managerPassword = '';
  sessionStorage.removeItem('wse_manager_password');
  isManager = false;
  isMaintenance = false;
  isApprover = false;
  applyManagerUI();
}
document.getElementById('managerLoginBtn').addEventListener('click', managerLogin);
document.getElementById('managerLogoutBtn').addEventListener('click', managerLogout);
document.getElementById('managerPasswordInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') managerLogin();
});

async function restoreManagerSession() {
  if (!managerPassword) return;
  try {
    const v = await api('/api/admin/verify', { method: 'POST', headers: { 'x-admin-password': managerPassword } });
    isManager = v.role === 'manager';
    isMaintenance = v.role === 'maintenance';
    isApprover = v.role === 'approver';
    applyManagerUI();
  } catch (e) {
    managerPassword = '';
    sessionStorage.removeItem('wse_manager_password');
  }
}

// ---------- TABS ----------
function switchTab(tabName) {
  document.querySelectorAll('nav.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.getElementById('tab-' + tabName).classList.add('active');
  if (tabName === 'dashboard') loadDashboard();
  if (tabName === 'catalog') loadCatalog();
  if (tabName === 'movements') loadMovements();
  if (tabName === 'requests') loadRequests();
  if (tabName === 'bikes') loadBikes();
  if (tabName === 'door') loadDoor();
  if (tabName === 'reports' && typeof loadEmailLog === 'function') loadEmailLog();
}
document.getElementById('tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-tab]');
  if (!btn) return;
  if (btn.classList.contains('manager-only') && !isManager && !(isMaintenance && ['requests', 'bikes'].includes(btn.dataset.tab)) && !(isApprover && btn.dataset.tab === 'requests')) return; // safety net, shouldn't be reachable anyway
  switchTab(btn.dataset.tab);
});

// ---------- DASHBOARD ----------
const charts = {};
const PALETTE = ['#2ea3f2', '#0f2a3d', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#dc2626', '#65a30d'];
function mkChart(id, config) {
  const el = document.getElementById(id);
  if (!el || typeof Chart === 'undefined') return;
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart(el, config);
}
const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : 'never');
async function loadDashboard() {
  const d = await api('/api/dashboard', { headers: adminHeaders() });
  const k = d.kpis;
  document.getElementById('dashStamp').textContent = 'Live numbers as of ' + new Date(d.generatedAt).toLocaleString('en-GB');
  const kpi = (label, value, sub, cls) => `<div class="kpi ${cls || ''}"><div class="k">${label}</div><div class="v">${value}</div><div class="s">${sub || ''}</div></div>`;
  document.getElementById('kpiGrid').innerHTML = [
    kpi('Items tracked', k.totalItems, 'different item lines'),
    kpi('Units in container', k.totalUnits.toLocaleString(), `+${k.unitsIn30} in / -${k.unitsOut30} out (30 days)`),
    kpi('Open requests', k.openRequests, `${k.awaitingApproval} awaiting approval`, k.openRequests ? 'warn' : 'good'),
    kpi('Borrowed out', k.borrowedOut, 'company property not yet returned', k.borrowedOut ? 'warn' : 'good'),
    kpi('Low stock', k.lowStock, `${k.outOfStock} items at zero`, k.lowStock ? 'bad' : 'good'),
    kpi('Expiry', (k.expired || 0) + (k.expiringSoon || 0), `${k.expired || 0} expired, ${k.expiringSoon || 0} expiring soon`, k.expired ? 'bad' : k.expiringSoon ? 'warn' : 'good'),
    kpi('Bikes', k.bikes, k.bikesOverdue ? `${k.bikesOverdue} service overdue` : 'all services up to date', k.bikesOverdue ? 'bad' : 'good'),
    kpi('Door entries', k.doorEntriesMonth, 'logged this month'),
    kpi('Requests, all time', k.totalRequests, 'since go-live')
  ].join('');

  const maxU = Math.max(1, ...d.owners.map((o) => o.units));
  document.getElementById('ownerCards').innerHTML = d.owners.map((o) =>
    `<div class="owner-card"><div class="n">${escHtml(o.owner)}</div><div class="u">${o.units.toLocaleString()}</div><div class="i">units across ${o.items} item line${o.items === 1 ? '' : 's'}</div><div class="bar"><span style="width:${Math.max(3, Math.round(o.units / maxU * 100))}%"></span></div></div>`).join('');

  document.getElementById('topNote').textContent = 'Excludes ' + d.excludedFromRanking.join(', ') + '.';
  mkChart('topChart', {
    type: 'bar',
    data: { labels: d.topItems.map((i) => `${i.description}${i.size ? ' (' + i.size + ')' : ''}`.slice(0, 38)), datasets: [{ data: d.topItems.map((i) => i.units), backgroundColor: '#2ea3f2', borderRadius: 4 }] },
    options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { afterLabel: (c) => { const i = d.topItems[c.dataIndex]; return `${i.itemId} | ${i.owner}`; } } } }, scales: { x: { grid: { color: '#eef2f6' } }, y: { grid: { display: false }, ticks: { font: { size: 11 } } } } }
  });
  mkChart('categoryChart', {
    type: 'doughnut',
    data: { labels: d.categories.map((c) => c.name), datasets: [{ data: d.categories.map((c) => c.units), backgroundColor: PALETTE }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
  });
  mkChart('reqMonthChart', {
    type: 'bar',
    data: { labels: d.reqPerMonth.map((m) => m.month), datasets: [{ data: d.reqPerMonth.map((m) => m.count), backgroundColor: '#0f2a3d', borderRadius: 4 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } } }
  });
  const st = Object.entries(d.byStatus).sort((a, b) => b[1] - a[1]);
  const maxS = Math.max(1, ...st.map((x) => x[1]));
  document.getElementById('statusList').innerHTML = st.length ? st.map(([n, c]) => `<div class="status-row"><div style="width:200px;">${escHtml(n)}</div><div class="bar"><span style="width:${Math.round(c / maxS * 100)}%"></span></div><div class="c">${c}</div></div>`).join('') : '<p class="small">No requests yet.</p>';

  document.getElementById('attentionBody').innerHTML = d.attention.map((r) => `<tr><td>${r.id}</td><td>${escHtml(r.type)}</td><td>${escHtml(r.requester)}</td><td><span class="status-pill ${statusClass(r.status)}">${escHtml(r.status)}</span></td><td>${r.ageDays}d</td></tr>`).join('') || '<tr><td colspan="5">Nothing waiting. All requests are closed.</td></tr>';
  document.getElementById('expiryBody').innerHTML = (d.expiryList || []).map((i) => `<tr><td>${i.itemId} - ${escHtml(i.description)}</td><td>${i.stock}</td><td>${escHtml(i.expiryDate || '-')}</td><td>${expiryBadge(i)}</td></tr>`).join('') || '<tr><td colspan="4">None. No stocked item is expired or close to expiry.</td></tr>';
  document.getElementById('lowStockBody').innerHTML = d.lowStock.map((i) => `<tr><td>${i.itemId} - ${escHtml(i.description)}</td><td>${escHtml(i.owner)}</td><td class="neg"><strong>${i.stock}</strong></td><td>${i.reorderLevel}</td></tr>`).join('') || '<tr><td colspan="4">None. Every item is above its reorder level.</td></tr>';
  document.getElementById('slowBody').innerHTML = d.slowMovers.map((i) => `<tr><td>${i.itemId} - ${escHtml(i.description)}</td><td>${escHtml(i.owner)}</td><td>${i.stock}</td><td>${fmtDay(i.lastMovement)}</td></tr>`).join('') || '<tr><td colspan="4">None.</td></tr>';
  document.getElementById('recentActivityBody').innerHTML = d.recentMovements.map((m) => `<tr><td>${new Date(m.date).toLocaleDateString('en-GB')}</td><td>${m.itemId}</td><td>${escHtml(m.type)}</td><td class="${m.quantityChange < 0 ? 'neg' : 'pos'}">${m.quantityChange > 0 ? '+' : ''}${m.quantityChange}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>';
}
document.getElementById('dashRefresh').addEventListener('click', loadDashboard);

// ---------- CATALOG ----------
// Requesters (not logged in as manager) see only: Item ID, Owner, Brand,
// Description, Colour, Size, Stock. Location is internal and only shown to
// the Container/Inventory Custodian - the server also refuses to send it unless the
// manager password header is present, so this isn't just a display filter.
function showCatalogLock(locked) {
  document.getElementById('catalogLock').classList.toggle('hidden', !locked);
  document.getElementById('catalogContent').classList.toggle('hidden', locked);
}
async function unlockCatalog() {
  const pw = document.getElementById('catalogPasswordInput').value;
  const msg = document.getElementById('catalogLockMsg');
  try {
    await api('/api/catalog/unlock', { method: 'POST', headers: { 'x-catalog-password': pw } });
    catalogPassword = pw;
    sessionStorage.setItem('wse_catalog_password', pw);
    document.getElementById('catalogPasswordInput').value = '';
    msg.textContent = '';
    loadCatalog();
  } catch (e) {
    msg.textContent = 'Incorrect password. Please try again or ask the Container / Inventory Custodian.';
  }
}
document.getElementById('catalogUnlockBtn').addEventListener('click', unlockCatalog);
document.getElementById('catalogPasswordInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') unlockCatalog(); });

function expiryBadge(i) {
  const st = i.expiryStatus || 'No date';
  const cls = st === 'Expired' ? 'bad' : st === 'Expiring soon' ? 'warn' : st === 'Valid' ? 'good' : 'none';
  const extra = st === 'Expired' ? ` (${Math.abs(i.daysToExpiry)}d ago)` : st === 'Expiring soon' ? ` (${i.daysToExpiry}d)` : '';
  return `<span class="exp-badge ${cls}">${st}${extra}</span>`;
}
async function loadCatalog() {
  let items;
  try {
    items = await api('/api/items', { headers: adminHeaders() });
  } catch (e) {
    catalogPassword = '';
    sessionStorage.removeItem('wse_catalog_password');
    showCatalogLock(true);
    return;
  }
  showCatalogLock(false);
  const filterText = (document.getElementById('catalogSearch').value || '').toLowerCase();
  // Searches every column people can see (owner, brand, colour, size included).
  // Several words must all match, so "colnago black" narrows the list.
  const words = filterText.split(/\s+/).filter(Boolean);
  const filtered = items.filter((i) => {
    if (!words.length) return true;
    const hay = [i.itemId, i.owner, i.brand, i.description, i.colour, i.size, i.category, i.subCategory, isManager ? i.location : '']
      .map((x) => String(x == null ? '' : x)).join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });

  const head = document.getElementById('catalogHead');
  // Category is now visible to everyone - it matches the "Which categories
  // would you like to see?" question on the Request Available Inventory
  // portal form. Location/Reorder Level/Last Movement stay manager-only.
  const baseCols = ['Photo', 'Item ID', 'Owner', 'Brand', 'Description', 'Colour', 'Size', 'Stock', 'Expiry', 'Category', 'Sub Category'];
  const managerCols = ['Location', 'Reorder Level', 'Last Movement'];
  const cols = isManager ? baseCols.concat(managerCols) : baseCols;
  head.innerHTML = '<tr>' + cols.map((c) => `<th>${c}</th>`).join('') + '</tr>';

  loadStorageNotices();
  document.getElementById('catalogBody').innerHTML = filtered.map((i) => {
    const thumb = i.photo ? `<a href="${i.photo}" target="_blank" rel="noopener"><img class="item-thumb" src="${i.photo}" alt="" loading="lazy" /></a>` : '';
    const photoBtn = isManager ? `<div><button class="btn-link photo-btn" data-id="${encodeURIComponent(i.itemId)}">${i.photo ? 'Change photo' : 'Add photo'}</button></div>` : '';
    let row = `<td class="photo-cell">${thumb}${photoBtn}</td><td>${i.itemId}</td><td>${i.owner || ''}</td><td>${i.brand || ''}</td><td>${i.description}</td><td>${i.colour || ''}</td><td>${i.size || ''}</td><td>${i.stock}</td><td>${i.tracksExpiry ? expiryBadge(i) + '<div class="small">' + (i.expiryDate || '') + '</div>' + (isManager ? `<div><input type="date" class="exp-input" data-id="${encodeURIComponent(i.itemId)}" value="${i.expiryDate || ''}" title="Set expiry date" /></div>` : '') : ''}</td><td>${i.category || ''}</td><td>${i.subCategory || ''}</td>`;
    if (isManager) {
      row += `<td>${i.location || ''}</td><td>${i.reorderLevel ?? ''}</td><td>${i.lastMovementDate ? new Date(i.lastMovementDate).toLocaleDateString() : '-'}</td>`;
    }
    return `<tr>${row}</tr>`;
  }).join('');
}
document.getElementById('catalogSearch').addEventListener('input', loadCatalog);

// ---- stored for others (storage notices; not inventory) ----
async function loadStorageNotices() {
  const list = await api('/api/storage-notices', { headers: adminHeaders() }).catch(() => []);
  const cols = ['Owner / team', 'Items stored', 'Expected removal', 'Noted on'].concat(isManager ? ['Where', 'Notes', 'Informed by', ''] : []);
  document.getElementById('storageHead').innerHTML = '<tr>' + cols.map((c) => `<th>${c}</th>`).join('') + '</tr>';
  document.getElementById('storageEmpty').classList.toggle('hidden', list.length > 0);
  document.getElementById('storageBody').innerHTML = list.map((n) => {
    let row = `<td>${escHtml(n.owner)}</td><td style="white-space:pre-line">${escHtml(n.items)}</td><td>${escHtml(n.expectedRemoval || '-')}</td><td>${new Date(n.notedAt).toLocaleDateString()}</td>`;
    if (isManager) row += `<td>${escHtml(n.location || '-')}</td><td>${escHtml(n.notes || '-')}</td><td>${escHtml(n.informedBy)}</td><td><button class="btn secondary" onclick="markStorageRemoved('${n.id}')">Mark as removed</button></td>`;
    return `<tr>${row}</tr>`;
  }).join('');
}
async function markStorageRemoved(id) {
  if (!confirm('Mark these items as removed from storage?')) return;
  try {
    await api(`/api/requests/${id}/storage-removed`, { method: 'POST', headers: adminHeaders() });
    loadStorageNotices();
  } catch (e) { alert(e.message); }
}

// ---- item photos (manager) ----
// Photos are shrunk in the browser first (max 900px, JPEG) so phone pictures
// upload quickly and don't fill the database.
function resizeImageToDataUrl(file, maxSize = 900) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the photo.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That file is not a picture.'));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
async function uploadItemPhoto(itemId, file) {
  const photoDataUrl = await resizeImageToDataUrl(file);
  return api(`/api/items/${encodeURIComponent(itemId)}/photo`, {
    method: 'POST', headers: adminHeaders(), body: JSON.stringify({ photoDataUrl })
  });
}
document.getElementById('catalogBody').addEventListener('change', async (e) => {
  const inp = e.target.closest('.exp-input');
  if (!inp) return;
  try { await api(`/api/items/${inp.dataset.id}/expiry`, { method: 'PUT', headers: adminHeaders(), body: JSON.stringify({ expiryDate: inp.value }) }); await loadCatalog(); }
  catch (err) { alert(err.message); }
});
document.getElementById('catalogBody').addEventListener('click', (e) => {
  const btn = e.target.closest('.photo-btn');
  if (!btn) return;
  const itemId = decodeURIComponent(btn.dataset.id);
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*';
  input.onchange = async () => {
    if (!input.files[0]) return;
    btn.textContent = 'Uploading…'; btn.disabled = true;
    try { await uploadItemPhoto(itemId, input.files[0]); await loadCatalog(); }
    catch (err) { btn.textContent = 'Failed - try again'; btn.disabled = false; }
  };
  input.click();
});
document.getElementById('addItemBtn').addEventListener('click', async () => {
  const msg = document.getElementById('addItemMsg');
  try {
    await api('/api/items', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        itemId: document.getElementById('newItemId').value.trim(),
        description: document.getElementById('newItemDesc').value.trim(),
        category: document.getElementById('newItemCategory').value.trim(),
        subCategory: document.getElementById('newItemSubCategory').value.trim(),
        owner: document.getElementById('newItemOwner').value.trim(),
        brand: document.getElementById('newItemBrand').value.trim(),
        size: document.getElementById('newItemSize').value.trim(),
        colour: document.getElementById('newItemColour').value.trim(),
        location: document.getElementById('newItemLocation').value.trim(),
        reorderLevel: document.getElementById('newItemReorder').value || null,
        expiryDate: document.getElementById('newItemExpiry').value || ''
      })
    });
    msg.textContent = 'Item added.';
    const photoFile = document.getElementById('newItemPhoto').files[0];
    if (photoFile) {
      try { await uploadItemPhoto(document.getElementById('newItemId').value.trim(), photoFile); msg.textContent = 'Item added with photo.'; document.getElementById('newItemPhoto').value = ''; }
      catch (pe) { msg.textContent = 'Item added, but the photo did not upload: ' + pe.message + ' Use "Add photo" in the list below.'; }
    }
    loadCatalog();
  } catch (e) {
    msg.textContent = 'Error: ' + e.message;
  }
});

// ---------- MOVEMENTS (manager only) ----------
async function loadMovements() {
  const movements = await api('/api/movements', { headers: adminHeaders() });
  document.getElementById('movementsBody').innerHTML = movements.map((m) => `
    <tr>
      <td>${new Date(m.date).toLocaleString()}</td><td>${m.itemId}</td><td>${m.type}</td>
      <td>${m.previousQty != null ? m.previousQty : '-'}</td><td>${m.quantityChange}</td><td>${m.newQty != null ? m.newQty : '-'}</td><td>${m.requestId || '-'}</td><td>${m.performedBy || ''}</td><td>${m.notes || ''}</td>
    </tr>`).join('');
}
document.getElementById('addMovementBtn').addEventListener('click', async () => {
  const msg = document.getElementById('addMovementMsg');
  try {
    await api('/api/movements', {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        itemId: document.getElementById('mvItemId').value.trim(),
        type: document.getElementById('mvType').value,
        quantityChange: document.getElementById('mvQty').value,
        performedBy: document.getElementById('mvPerformedBy').value,
        notes: document.getElementById('mvNotes').value
      })
    });
    msg.textContent = 'Movement logged.';
    loadMovements();
  } catch (e) {
    msg.textContent = 'Error: ' + e.message;
  }
});

// ---------- SIGNATURE PAD HELPER ----------
function setupSigPad(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#0f2a3d';
  let drawing = false;
  function pos(e) {
    const rect = canvas.getBoundingClientRect();
    const point = e.touches ? e.touches[0] : e;
    return { x: point.clientX - rect.left, y: point.clientY - rect.top };
  }
  function start(e) { drawing = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); e.preventDefault(); }
  function move(e) { if (!drawing) return; const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); e.preventDefault(); }
  function end() { drawing = false; }
  canvas.addEventListener('mousedown', start);
  canvas.addEventListener('mousemove', move);
  window.addEventListener('mouseup', end);
  canvas.addEventListener('touchstart', start, { passive: false });
  canvas.addEventListener('touchmove', move, { passive: false });
  canvas.addEventListener('touchend', end);

  // Option to upload a picture of a signature instead of drawing it.
  (function addUpload() {
    if (!canvas.parentNode) return;
    const lab = document.createElement('label');
    lab.className = 'btn secondary sig-upload';
    lab.style.cssText = 'display:inline-block;cursor:pointer;margin-left:8px;';
    lab.innerHTML = 'Upload a signature image<input type="file" accept="image/*" style="display:none;" />';
    let nx = canvas.nextElementSibling; while (nx && nx.tagName !== 'BUTTON' && nx.tagName !== 'LABEL') nx = nx.nextElementSibling;
    if (nx && nx.tagName === 'BUTTON') nx.insertAdjacentElement('afterend', lab); else canvas.parentNode.appendChild(lab);
    lab.querySelector('input').addEventListener('change', (ev) => {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        const img = new Image();
        img.onload = () => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          const sc = Math.min(canvas.width / img.width, canvas.height / img.height, 1);
          const w = img.width * sc, h = img.height * sc;
          ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
          canvas.classList.remove('invalid');
        };
        img.onerror = () => alert('That file is not a picture.');
        img.src = rd.result;
      };
      rd.readAsDataURL(f); ev.target.value = '';
    });
  })();
  return {
    clear: () => ctx.clearRect(0, 0, canvas.width, canvas.height),
    isEmpty: () => {
      const blank = document.createElement('canvas');
      blank.width = canvas.width; blank.height = canvas.height;
      return canvas.toDataURL() === blank.toDataURL();
    },
    dataUrl: () => canvas.toDataURL('image/png')
  };
}

// ---------- REQUEST PORTAL: dynamic fields ----------
const requestTypeSelect = document.getElementById('requestType');
const dynamicFields = document.getElementById('dynamicFields');
let currentSigPad = null;
let itemLineCount = 0;

// Categories come from the catalog itself (one standard list on the server),
// so the form can never offer a category that doesn't exist or returns nothing.
let standardCategories = [];   // Categories (broad groups)
let categoryTree = {};        // Category -> [Sub Categories]
function subOptionsFor(cat) {
  const subs = categoryTree[cat] || [];
  return '<option value="">' + (cat ? 'Select sub category…' : 'Select category first…') + '</option>' + subs.map((c) => `<option>${c}</option>`).join('');
}
// Keeps a Sub Category dropdown in step with its Category dropdown.
function linkCategorySelects(catSel, subSel) {
  if (!catSel || !subSel) return;
  catSel.onchange = () => { subSel.innerHTML = subOptionsFor(catSel.value); };
}
async function loadStandardCategories() {
  try { categoryTree = await api('/api/categories/tree'); } catch (e) { categoryTree = {}; }
  standardCategories = Object.keys(categoryTree);
  const sel = document.getElementById('newItemCategory');
  if (sel) {
    sel.innerHTML = '<option value="">Select category…</option>' + standardCategories.map((c) => `<option>${c}</option>`).join('');
    linkCategorySelects(sel, document.getElementById('newItemSubCategory'));
  }
}
async function loadSubCategoryOptions() {
  const container = document.getElementById('reqSubCategories');
  if (!container) return;
  const chosen = getMultiSelectValues('reqCategories').filter((c) => c !== 'All');
  try {
    const subs = await api('/api/subcategories' + (chosen.length ? '?categories=' + encodeURIComponent(chosen.join(',')) : ''));
    container.innerHTML = renderMultiSelectOptions('reqSubCategories', ['All', ...subs]);
    wireMultiSelectAllLogic('reqSubCategories');
  } catch (e) {
    container.innerHTML = '<span class="small">Could not load sub categories.</span>';
  }
}
async function loadCategoryOptions() {
  const container = document.getElementById('reqCategories');
  if (!container) return;
  try {
    const cats = await api('/api/categories');
    container.innerHTML = renderMultiSelectOptions('reqCategories', ['All', ...cats]);
    wireMultiSelectAllLogic('reqCategories');
    // the Sub Category list follows whichever Categories are ticked
    container.querySelectorAll('input').forEach((b) => b.addEventListener('change', loadSubCategoryOptions));
    loadSubCategoryOptions();
  } catch (e) {
    container.innerHTML = '<span class="small">Could not load categories.</span>';
  }
}
function renderMultiSelectOptions(id, options) {
  return options.map((c) => `
    <label style="display:flex;align-items:center;gap:6px;font-weight:normal;">
      <input type="checkbox" class="${id}-checkbox" value="${c}" /> ${c}
    </label>`).join('');
}
// Owner list comes from the catalog itself (whoever owns items right now),
// so it's fetched live rather than hardcoded like categories.
async function loadOwnerOptions() {
  const container = document.getElementById('reqOwners');
  if (!container) return;
  try {
    const owners = await api('/api/owners');
    container.innerHTML = renderMultiSelectOptions('reqOwners', ['All', ...owners]);
    wireMultiSelectAllLogic('reqOwners');
  } catch (e) {
    container.innerHTML = '<span class="small">Could not load owners.</span>';
  }
}
function wireMultiSelectAllLogic(id) {
  const boxes = document.querySelectorAll(`.${id}-checkbox`);
  boxes.forEach((box) => {
    box.addEventListener('change', () => {
      if (box.value === 'All' && box.checked) {
        boxes.forEach((b) => { if (b.value !== 'All') { b.checked = false; b.disabled = true; } });
      } else if (box.value === 'All' && !box.checked) {
        boxes.forEach((b) => { if (b.value !== 'All') b.disabled = false; });
      }
    });
  });
}
function getMultiSelectValues(id) {
  return Array.from(document.querySelectorAll(`.${id}-checkbox:checked`)).map((b) => b.value);
}

// Stock In lines also capture Owner + Category (used to create the item in
// the catalog if it's not already there) - other request types don't need
// these, so they're only added when opts.includeOwnerCategory is set.
let currentItemLineOpts = {};
function makeItemLineRow(idx, opts = {}) {
  const extra = opts.includeOwnerCategory ? `
      <div class="field"><label>Owner</label><input class="line-owner" /></div>
      <div class="field"><label>Category</label><select class="line-category"><option value="">Select category…</option>${standardCategories.map((c) => `<option>${c}</option>`).join('')}</select></div>
      <div class="field"><label>Sub Category</label><select class="line-subcategory"><option value="">Select category first…</option></select></div>` : '';
  return `
  <div class="item-line-row" data-idx="${idx}">
    <div class="form-grid">
      <div class="field"><label>Item (type the name or Item ID)</label><input class="line-itemid" data-idx="${idx}" placeholder="Type the item name or Item ID" autocomplete="off" /></div>
      <div class="field"><label>Quantity</label><input class="line-qty" type="number" min="1" value="1" /></div>
      <div class="field"><label>Size (optional)</label><input class="line-size" /></div>
      <div class="field"><label>Colour (optional)</label><input class="line-colour" /></div>
      ${extra}
    </div>
    <div class="availability-note" data-idx="${idx}"></div>
  </div>`;
}
function itemLinesField(opts = {}) {
  itemLineCount = 1;
  currentItemLineOpts = opts;
  return `
  <div class="field">
    <label>Items</label>
    <div id="itemLinesContainer">${makeItemLineRow(0, opts)}</div>
    <button type="button" class="btn secondary" id="addLineBtn">+ Add Another Item</button>
  </div>`;
}
function wireItemLines() {
  const container = document.getElementById('itemLinesContainer');
  if (!container) return;
  document.getElementById('addLineBtn')?.addEventListener('click', () => {
    itemLineCount++;
    container.insertAdjacentHTML('beforeend', makeItemLineRow(itemLineCount - 1, currentItemLineOpts));
    wireLineAvailability();
  });
  wireLineAvailability();
}
function wireLineAvailability() {
  document.querySelectorAll('.item-line-row').forEach((row) => linkCategorySelects(row.querySelector('.line-category'), row.querySelector('.line-subcategory')));
  document.querySelectorAll('.line-itemid').forEach((input) => {
    input.oninput = async () => {
      const idx = input.dataset.idx;
      const note = document.querySelector(`.availability-note[data-idx="${idx}"]`);
      const row = input.closest('.item-line-row');
      const ownerEl = row?.querySelector('.line-owner');
      const categoryEl = row?.querySelector('.line-category');
      const subEl = row?.querySelector('.line-subcategory');
      const val = input.value.trim();
      if (!val) { note.textContent = ''; return; }
      try {
        const info = await api(`/api/items/${encodeURIComponent(val)}/availability`);
        note.textContent = `${info.description} — Available: ${info.stock}`;
        note.className = 'availability-note ' + (info.stock > 0 ? 'ok' : 'low');
        // Existing item - Owner/Category are already known, so auto-fill them
        // (Stock In only) rather than making the person retype them.
        if (ownerEl) { ownerEl.value = info.owner || ''; ownerEl.disabled = true; }
        if (categoryEl) { categoryEl.value = info.category || ''; categoryEl.disabled = true; }
        if (subEl) { subEl.innerHTML = subOptionsFor(info.category); subEl.value = info.subCategory || ''; subEl.disabled = true; }
      } catch (e) {
        note.textContent = 'Item not found - this will be logged as a brand new item. Please fill in Owner and Category below.';
        note.className = 'availability-note low';
        // New item - let the person type Owner/Category themselves (clear
        // out anything auto-filled from a previous, different Item ID).
        if (ownerEl) { ownerEl.disabled = false; ownerEl.value = ''; }
        if (categoryEl) { categoryEl.disabled = false; categoryEl.value = ''; }
        if (subEl) { subEl.disabled = false; subEl.innerHTML = subOptionsFor(''); }
      }
    };
  });
}
function collectItemLines() {
  const rows = document.querySelectorAll('.item-line-row');
  return Array.from(rows).map((row) => {
    const line = {
      itemId: row.querySelector('.line-itemid').value.trim(),
      quantity: Number(row.querySelector('.line-qty').value) || 1,
      size: row.querySelector('.line-size').value.trim(),
      colour: row.querySelector('.line-colour').value.trim()
    };
    const ownerEl = row.querySelector('.line-owner');
    const categoryEl = row.querySelector('.line-category');
    if (ownerEl) line.owner = ownerEl.value.trim();
    if (categoryEl) line.category = categoryEl.value.trim();
    const subEl = row.querySelector('.line-subcategory');
    if (subEl) line.subCategory = subEl.value.trim();
    return line;
  }).filter((l) => l.itemId);
}

function signatureField(canvasId, label) {
  return `
  <div class="field">
    <label>${label}</label>
    <canvas id="${canvasId}" class="sigpad" width="360" height="120"></canvas><br/>
    <button type="button" class="btn secondary" id="${canvasId}-clear">Clear Signature</button>
  </div>`;
}
function wireSignaturePad(canvasId) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const pad = setupSigPad(canvas);
  document.getElementById(canvasId + '-clear')?.addEventListener('click', () => pad.clear());
  return pad;
}

// Requests that must come with a photo as proof.
const PHOTO_REQUIRED_TYPES = ['Maintenance/Damage/Safety Report', 'Return Company Property', 'Giveaway/Merchandise Return or Exchange'];
function borrowRowHtml() {
  return `<div class="borrow-row" style="border:1px solid #e3e7ec;border-radius:8px;padding:10px;margin-bottom:8px;">
    <div class="form-grid">
      <div class="field"><label>Item to borrow (type the name to search)</label><input class="borrow-itemid" placeholder="Click for bikes and helmets, or type an item name" autocomplete="off" /></div>
      <div class="field"><label>Quantity</label><input class="borrow-qty" type="number" min="1" value="1" /></div>
      <div class="field borrow-other" style="display:none;grid-column:1/-1;"><label>What company property do you need? (describe it)</label><input class="borrow-otherdesc" placeholder="e.g. Event tent 3x3 m, folding tables, speaker" maxlength="300" /></div>
    </div>
    <button type="button" class="btn-link borrow-remove" style="display:none;">Remove this item</button>
  </div>`;
}
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.classList && t.classList.contains('borrow-itemid')) {
    const n = t.closest('.field').querySelector('.borrow-chosen');
    if (n && n.dataset.id !== t.value) n.textContent = '';
  }
});
function refreshBorrowRemove() {
  const rows = document.querySelectorAll('.borrow-row');
  rows.forEach((r) => { r.querySelector('.borrow-remove').style.display = rows.length > 1 ? '' : 'none'; });
}
document.addEventListener('click', (e) => {
  if (e.target.id === 'addBorrowRowBtn') {
    document.getElementById('borrowRows').insertAdjacentHTML('beforeend', borrowRowHtml());
    refreshBorrowRemove();
    const last = document.querySelector('.borrow-row:last-child .borrow-itemid'); if (last) last.focus();
  } else if (e.target.classList && e.target.classList.contains('borrow-remove')) {
    e.target.closest('.borrow-row').remove(); refreshBorrowRemove();
  }
});
function renderDynamicFields() {
  const type = requestTypeSelect.value;
  let html = '';
  if (type === 'Request Available Inventory') {
    html = `<div class="field"><label>Which categories would you like to see?</label><div id="reqCategories">Loading categories…</div></div>` +
      `<div class="field"><label>Which sub categories (product types) would you like to see?</label><div id="reqSubCategories">Loading sub categories…</div></div>` +
      `<div class="field"><label>Which owner would you like to see?</label><div id="reqOwners">Loading owners…</div></div>`;
  } else if (type === 'Stock Out - Giveaway/Merchandise') {
    html = `
      <div class="form-grid">
        <div class="field"><label>Event/Project</label><input id="fEventProject" /></div>
        <div class="field"><label>Purpose</label><input id="fPurpose" /></div>
        <div class="field"><label>Required Date</label><input id="fRequiredDate" type="date" /></div>
      </div>
      ${itemLinesField()}
      ${signatureField('sigPad1', 'Requester Signature')}
    `;
  } else if (type === 'Stock In') {
    html = `
      <div class="field"><label>What are you doing?</label>
        <select id="fStockInMode">
          <option value="Inventory">1. Add new stock to the company inventory</option>
          <option value="Storage Notice">2. Inform that items were put in for storage (NOT recorded in the inventory tracker)</option>
        </select>
      </div>
      <div id="stockInInventory">
        <div class="field"><label>Supplier</label><input id="fSupplier" /></div>
        ${itemLinesField({ includeOwnerCategory: true })}
      </div>
      <div id="stockInNotice" class="hidden">
        <p class="small">For items that belong to a team (for example Marketing) and should not be counted in the inventory. This only informs the Container/Inventory Custodian. No stock is changed.</p>
        <div class="field"><label>Owner / team</label><input id="fStorageOwner" placeholder="e.g. Marketing" /></div>
        <div class="field"><label>Items being stored (what and how many)</label><textarea id="fStorageItems" rows="4"></textarea></div>
        <div class="field"><label>Where in the container (optional)</label><input id="fStorageLocation" /></div>
        <div class="field"><label>Expected removal date (optional)</label><input id="fStorageUntil" type="date" /></div>
        <div class="field"><label>Notes (optional)</label><textarea id="fStorageNotes" rows="2"></textarea></div>
        <label style="display:flex;gap:10px;align-items:flex-start;background:#fff8e6;border:1px solid #f0d58a;border-radius:8px;padding:12px;font-weight:400;">
          <input type="checkbox" id="fStorageAck" style="width:auto;margin-top:3px;" />
          <span>I understand these items are <strong>not recorded in the inventory tracker</strong> and are stored at the owner's own care. The Custodian does not track them, so the owner is responsible for any loss or damage.</span>
        </label>
      </div>
    `;
    setTimeout(() => {
      const sel = document.getElementById('fStockInMode');
      if (!sel) return;
      sel.addEventListener('change', () => {
        const notice = sel.value === 'Storage Notice';
        document.getElementById('stockInNotice').classList.toggle('hidden', !notice);
        document.getElementById('stockInInventory').classList.toggle('hidden', notice);
      });
    }, 0);
  } else if (type === 'Giveaway/Merchandise Return or Exchange') {
    html = `
      <div class="form-grid">
        <div class="field"><label>Return or Exchange?</label>
          <select id="fSubType">
            <option value="Return">1. Return</option>
            <option value="Exchange">2. Exchange</option>
          </select>
        </div>
        <div class="field"><label>Original Request ID (if known)</label><input id="fOriginalRequestId" /></div>
        <div class="field"><label>Original Item (name or Item ID)</label><input id="fOriginalItemId" placeholder="Type the item name or Item ID" autocomplete="off" /></div>
        <div class="field"><label>Original Quantity</label><input id="fOriginalQuantity" type="number" min="1" value="1" /></div>
        <div class="field"><label>Original Size (optional)</label><input id="fOriginalSize" /></div>
        <div class="field"><label>Original Colour (optional)</label><input id="fOriginalColour" /></div>
        <div class="field"><label>Reason</label>
          <select id="fReason">
            <option>Wrong size</option><option>Size change</option><option>Wrong colour</option>
            <option>Wrong item issued</option><option>Changed mind</option><option>Item no longer required</option>
            <option>Item defective</option><option>Unused item returned</option><option>Other</option>
          </select>
        </div>
      </div>
      <div id="exchangeDetails" class="hidden">
        <div class="form-grid">
          <div class="field"><label>Replacement Item (name or Item ID)</label><input id="fReplacementItemId" placeholder="Type the item name or Item ID" autocomplete="off" /></div>
          <div class="field"><label>Replacement Quantity</label><input id="fReplacementQuantity" type="number" min="1" value="1" /></div>
          <div class="field"><label>Replacement Size</label><input id="fReplacementSize" /></div>
          <div class="field"><label>Replacement Colour</label><input id="fReplacementColour" /></div>
        </div>
        ${signatureField('sigPad1', 'Requester Signature (required for Exchange)')}
      </div>`;
  } else if (type === 'Borrow Company Property') {
    html = `
      <p class="small">Company bikes and loan helmets for staff use. Click the box to see the company bikes and helmets, or <strong>type the name of any item</strong> to search (for example "bike 05", "helmet M", "tent" or "speaker"). Choose the item from the list, including its size. Not listed? Choose <strong>Other</strong> at the top. Need more than one item? Use <strong>+ Add another item</strong>.</p>
      <div id="borrowRows">${borrowRowHtml()}</div>
      <button type="button" class="btn secondary" id="addBorrowRowBtn">+ Add another item</button>
      <div class="form-grid" style="margin-top:12px;">
        <div class="field"><label>Expected Return Date</label><input id="fExpectedReturnDate" type="date" /></div>
      </div>`;
  } else if (type === 'Return Company Property') {
    html = `
      <div class="form-grid">
        <div class="field"><label>Item (type the name or Item ID)</label><input id="fItemId" placeholder="Type the item name or Item ID" autocomplete="off" /></div>
        <div class="field"><label>Quantity</label><input id="fQuantity" type="number" min="1" value="1" /></div>
        <div class="field"><label>Condition</label><input id="fCondition" /></div>
      </div>`;
  } else if (type === 'Personal/Non-Company Item Storage') {
    html = `
      <div class="field"><label>Item Description</label><textarea id="fItemDescription"></textarea></div>
      <div class="field"><label>Expected Removal Date</label><input id="fExpectedRemovalDate" type="date" /></div>
      <div class="waiver-box">
        <strong>Waiver Statement - please read before signing</strong>
        I confirm that the item(s) described above are my personal property (or third-party property I am
        responsible for) and are being stored temporarily inside the WSE container with the knowledge of the
        Container/Inventory Custodian. I understand that the company accepts no liability for loss, theft or damage to
        personal/non-company items while stored, and that items must be removed by the agreed date.
      </div>
      ${signatureField('sigPad1', 'Signature (I have read and agree to the waiver above)')}
    `;
  } else if (type === 'Maintenance/Damage/Safety Report') {
    html = `
      <div class="field"><label>Category</label>
        <select id="fMaintenanceCategory">
          <option>Damaged equipment</option><option>Maintenance requirement</option><option>Missing inventory</option>
          <option>Stock discrepancy</option><option>Unsafe equipment</option><option>Container damage</option>
          <option>Unauthorized access</option><option>Other</option>
        </select>
      </div>
      <div class="field"><label>Description</label><textarea id="fDescription"></textarea></div>
      ${signatureField('sigPad1', 'Requester Signature')}
    `;
  } else if (type === 'Key Holder Waiver Record') {
    html = `
      <div class="form-grid">
        <div class="field"><label>What is this for?</label>
          <select id="fKeyHolderSubType">
            <option value="Key Holder Waiver">1. Register as an Authorized Key Holder (Waiver)</option>
            <option value="Access Request">2. Request to Access the Container</option>
          </select>
        </div>
        <div class="field"><label>Role / Department</label><input id="fKeyHolderRole" /></div>
      </div>
      <div id="keyHolderWaiverFields">
        <div class="form-grid">
          <div class="field"><label>Reason for Container Access</label><input id="fAccessReason" /></div>
          <div class="field"><label>Date Access Granted</label><input id="fAccessDate" type="date" /></div>
        </div>
        <div class="waiver-box">
          <strong>Key Holder Waiver Statement - please read before signing</strong>
          This confirms that I have been granted authorized physical access to the WSE container and hold a
          key/access credential to it. I agree to keep the container secured, to report any loss of access
          immediately, and to use container access only for legitimate company purposes.
        </div>
        <p class="small">This also requires sign-off from Paola and Shameera - both will receive an email link to sign after you submit.</p>
      </div>
      <div id="accessRequestFields" class="hidden">
        <div class="form-grid">
          <div class="field"><label>Purpose</label><input id="fAccessPurpose" /></div>
          <div class="field"><label>Date Required</label><input id="fDateRequired" type="date" /></div>
        </div>
        <p class="small">This will be sent directly to the Container/Inventory Custodian (CC'd to the team) for review - no separate sign-off is needed.</p>
      </div>
      ${signatureField('sigPad1', 'Signature')}
    `;
  } else if (type === 'Incident/Damage Report') {
    html = `
      <div class="waiver-box"><strong>Report any damage, missing item, accident, injury, attempted break-in or unauthorized access straight away.</strong>
      Do not use any item involved until it has been assessed and cleared. For an emergency, call 999 first.</div>
      <div class="form-grid">
        <div class="field"><label>What type of incident?</label>
          <select id="fIncidentType">
            <option>Damage</option><option>Missing or lost item</option><option>Accident or injury</option>
            <option>Attempted break-in or unauthorized access</option><option>Safety concern</option><option>Other</option>
          </select></div>
        <div class="field"><label>Date and time it happened</label><input id="fIncidentDateTime" type="datetime-local" /></div>
        <div class="field"><label>Location</label><input id="fIncidentLocation" placeholder="e.g. Container, left shelf" /></div>
        <div class="field"><label>Item or asset affected</label><input id="fItemAffected" placeholder="e.g. Bike tag 12, or JER-001" /></div>
      </div>
      <div class="field"><label>Description of the incident</label><textarea id="fDescription" rows="4"></textarea></div>
      <div class="form-grid">
        <div class="field"><label>Immediate action taken</label><textarea id="fImmediateAction" rows="2"></textarea></div>
        <div class="field"><label>Recommended follow-up</label><textarea id="fRecommendedFollowUp" rows="2"></textarea></div>
      </div>
      <div class="field"><label>Photos (optional, up to 4)</label><input id="fIncidentPhotos" type="file" accept="image/*" multiple /></div>
      <p class="small">This goes straight to the Container/Inventory Custodian, with management and Shameera copied.</p>
    `;
  } else {
    html = `<div class="field"><label>Description</label><textarea id="fDescription"></textarea></div>`;
  }
  dynamicFields.innerHTML = html;
  if (type !== 'Incident/Damage Report') {
    const need = PHOTO_REQUIRED_TYPES.includes(type);
    dynamicFields.insertAdjacentHTML('beforeend', `<div class="field" style="margin-top:12px;"><label>Photos ${need ? '(required as proof, up to 4)' : '(optional, up to 4)'}</label><input id="fProofPhotos" type="file" accept="image/*" multiple data-required="${need ? 1 : 0}" /></div>`);
  }
  wireItemLines();
  if (type === 'Request Available Inventory') { loadCategoryOptions(); loadOwnerOptions(); }
  currentSigPad = wireSignaturePad('sigPad1');
  document.getElementById('fSubType')?.addEventListener('change', (e) => {
    document.getElementById('exchangeDetails')?.classList.toggle('hidden', e.target.value !== 'Exchange');
  });
  document.getElementById('fKeyHolderSubType')?.addEventListener('change', (e) => {
    const isWaiver = e.target.value !== 'Access Request';
    document.getElementById('keyHolderWaiverFields')?.classList.toggle('hidden', !isWaiver);
    document.getElementById('accessRequestFields')?.classList.toggle('hidden', isWaiver);
  });
}
requestTypeSelect.addEventListener('change', renderDynamicFields);
renderDynamicFields();

// Marks every unfilled required field in red. Fields whose label says "optional" / "if known" are skipped.
const OPTIONAL_FIELD_IDS = new Set(['fReplacementSize', 'fReplacementColour', 'fSupplier', 'fCondition', 'fImmediateAction', 'fRecommendedFollowUp', 'fItemAffected', 'fOriginalRequestId']);
function validateRequestForm() {
  document.querySelectorAll('#tab-portal .invalid').forEach((e) => e.classList.remove('invalid'));
  const bad = [];
  const els = document.querySelectorAll('#reqName, #reqEmail, #dynamicFields input, #dynamicFields textarea');
  els.forEach((el) => {
    if (['file', 'checkbox', 'radio', 'hidden', 'button'].includes(el.type)) return;
    if (!el.offsetParent || OPTIONAL_FIELD_IDS.has(el.id)) return;
    if (el.closest('.item-line-row') && !el.classList.contains('line-itemid') && !el.classList.contains('line-qty')) return;
    const label = (el.closest('.field') && el.closest('.field').querySelector('label') || {}).textContent || '';
    if (/optional|if known|if any/i.test(label)) return;
    const v = String(el.value || '').trim();
    if (!v || (el.type === 'email' && !/^\S+@\S+\.\S+$/.test(v))) bad.push(el);
  });
  document.querySelectorAll('#dynamicFields .sigpad').forEach((c) => {
    if (c.offsetParent && currentSigPad && c.id === 'sigPad1' && currentSigPad.isEmpty()) bad.push(c);
  });
  const pp = document.getElementById('fProofPhotos');
  if (pp && pp.dataset.required === '1' && !(pp.files && pp.files.length)) bad.push(pp);
  const ack = document.getElementById('fStorageAck');
  if (ack && ack.offsetParent && !ack.checked) bad.push(ack.closest('label') || ack);
  bad.forEach((el) => el.classList.add('invalid'));
  if (bad.length) bad[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
  return !bad.length;
}
document.addEventListener('input', (e) => { if (e.target.classList && e.target.classList.contains('invalid')) e.target.classList.remove('invalid'); });
document.addEventListener('change', (e) => { if (e.target.classList && e.target.classList.contains('invalid')) e.target.classList.remove('invalid'); });
document.addEventListener('pointerdown', (e) => { if (e.target.classList && e.target.classList.contains('sigpad')) e.target.classList.remove('invalid'); });
document.getElementById('submitRequestBtn').addEventListener('click', async () => {
  const msg = document.getElementById('submitRequestMsg');
  const sbtn = document.getElementById('submitRequestBtn');
  if (sbtn.disabled) return;
  const type = requestTypeSelect.value;
  const payload = {
    type,
    requesterName: document.getElementById('reqName').value.trim(),
    requesterEmail: document.getElementById('reqEmail').value.trim()
  };
  if (!validateRequestForm()) { msg.textContent = 'Please fill in the fields marked in red.'; msg.style.color = 'red'; return; }
  sbtn.disabled = true;
  sbtn.innerHTML = '<span class="spinner"></span> Submitting, please wait...';
  msg.textContent = ''; 
  let submitted = false;
  try {
    if (type === 'Request Available Inventory') {
      payload.categories = getMultiSelectValues('reqCategories');
      payload.subCategories = getMultiSelectValues('reqSubCategories');
      payload.owners = getMultiSelectValues('reqOwners');
    } else if (type === 'Stock Out - Giveaway/Merchandise') {
      payload.eventProject = document.getElementById('fEventProject').value;
      payload.purpose = document.getElementById('fPurpose').value;
      payload.requiredDate = document.getElementById('fRequiredDate').value;
      payload.itemLines = collectItemLines();
      if (!currentSigPad || currentSigPad.isEmpty()) throw new Error('Please sign before submitting.');
      payload.requesterSignatureDataUrl = currentSigPad.dataUrl();
    } else if (type === 'Stock In') {
      if (document.getElementById('fStockInMode').value === 'Storage Notice') {
        payload.subType = 'Storage Notice';
        payload.storageOwner = document.getElementById('fStorageOwner').value;
        payload.storageItems = document.getElementById('fStorageItems').value;
        payload.storageLocation = document.getElementById('fStorageLocation').value;
        payload.storageUntil = document.getElementById('fStorageUntil').value;
        payload.storageNotes = document.getElementById('fStorageNotes').value;
        if (!payload.storageItems.trim()) throw new Error('Please describe the items being stored.');
        if (!document.getElementById('fStorageAck').checked) throw new Error('Please tick the box to confirm you understand the storage terms.');
        payload.storageAcknowledged = true;
      } else {
        payload.supplier = document.getElementById('fSupplier').value;
        payload.itemLines = collectItemLines();
      }
    } else if (type === 'Giveaway/Merchandise Return or Exchange') {
      const subType = document.getElementById('fSubType').value;
      payload.subType = subType;
      payload.originalRequestId = document.getElementById('fOriginalRequestId').value;
      payload.originalItemId = document.getElementById('fOriginalItemId').value;
      payload.originalQuantity = document.getElementById('fOriginalQuantity').value;
      payload.originalSize = document.getElementById('fOriginalSize').value;
      payload.originalColour = document.getElementById('fOriginalColour').value;
      payload.reason = document.getElementById('fReason').value;
      if (subType === 'Exchange') {
        payload.replacementItemId = document.getElementById('fReplacementItemId').value;
        payload.replacementQuantity = document.getElementById('fReplacementQuantity').value;
        payload.replacementSize = document.getElementById('fReplacementSize').value;
        payload.replacementColour = document.getElementById('fReplacementColour').value;
        if (!currentSigPad || currentSigPad.isEmpty()) throw new Error('Please sign before submitting an exchange request.');
        payload.requesterSignatureDataUrl = currentSigPad.dataUrl();
      }
    } else if (type === 'Key Holder Waiver Record') {
      const khSubType = document.getElementById('fKeyHolderSubType').value;
      payload.subType = khSubType;
      payload.role = document.getElementById('fKeyHolderRole').value;
      if (khSubType === 'Access Request') {
        payload.purpose = document.getElementById('fAccessPurpose').value;
        payload.requiredDate = document.getElementById('fDateRequired').value;
      } else {
        payload.accessReason = document.getElementById('fAccessReason').value;
        payload.accessDate = document.getElementById('fAccessDate').value;
      }
      if (!currentSigPad || currentSigPad.isEmpty()) throw new Error('Please sign before submitting.');
      payload.requesterSignatureDataUrl = currentSigPad.dataUrl();
    } else if (type === 'Borrow Company Property') {
      payload.borrowLines = Array.from(document.querySelectorAll('.borrow-row')).map((r) => ({
        itemId: r.querySelector('.borrow-itemid').value, quantity: r.querySelector('.borrow-qty').value, otherDescription: r.querySelector('.borrow-otherdesc').value
      }));
      payload.expectedReturnDate = document.getElementById('fExpectedReturnDate').value;
    } else if (type === 'Return Company Property') {
      payload.itemId = document.getElementById('fItemId').value;
      payload.quantity = document.getElementById('fQuantity').value;
      payload.condition = document.getElementById('fCondition').value;
    } else if (type === 'Personal/Non-Company Item Storage') {
      payload.itemDescription = document.getElementById('fItemDescription').value;
      payload.expectedRemovalDate = document.getElementById('fExpectedRemovalDate').value;
      if (!currentSigPad || currentSigPad.isEmpty()) throw new Error('Please sign the waiver before submitting.');
      payload.requesterSignatureDataUrl = currentSigPad.dataUrl();
    } else if (type === 'Maintenance/Damage/Safety Report') {
      payload.maintenanceCategory = document.getElementById('fMaintenanceCategory').value;
      payload.description = document.getElementById('fDescription').value;
      if (!currentSigPad || currentSigPad.isEmpty()) throw new Error('Please sign before submitting.');
      payload.requesterSignatureDataUrl = currentSigPad.dataUrl();
    } else if (type === 'Incident/Damage Report') {
      payload.incidentType = document.getElementById('fIncidentType').value;
      payload.incidentDateTime = document.getElementById('fIncidentDateTime').value;
      payload.incidentLocation = document.getElementById('fIncidentLocation').value;
      payload.itemAffected = document.getElementById('fItemAffected').value;
      payload.description = document.getElementById('fDescription').value;
      payload.immediateAction = document.getElementById('fImmediateAction').value;
      payload.recommendedFollowUp = document.getElementById('fRecommendedFollowUp').value;
      if (!payload.description.trim()) throw new Error('Please describe what happened.');
      payload.photos = [];
      for (const f of Array.from(document.getElementById('fIncidentPhotos').files || []).slice(0, 4)) {
        payload.photos.push(await resizeImageToDataUrl(f, 1000));
      }
    } else {
      payload.description = document.getElementById('fDescription')?.value || '';
    }

    const proofInput = document.getElementById('fProofPhotos');
    if (proofInput && proofInput.files.length) payload.proofPhotos = await Promise.all(Array.from(proofInput.files).slice(0, 4).map((f) => resizeImageToDataUrl(f, 1000)));
    const result = await api('/api/requests', { method: 'POST', body: JSON.stringify(payload) });
    msg.textContent = `Submitted! Your request ID is ${result.id}. Check your email for confirmation.`;
    msg.style.color = 'green';
    submitted = true;
    sbtn.innerHTML = 'Submitted &#10003;';
    const again = document.createElement('button');
    again.type = 'button'; again.className = 'btn secondary'; again.style.marginLeft = '10px'; again.textContent = 'Submit another request';
    again.onclick = () => { again.remove(); msg.textContent = ''; sbtn.disabled = false; sbtn.textContent = 'Submit Request'; renderDynamicFields(); };
    msg.appendChild(again);
  } catch (e) {
    msg.textContent = 'Error: ' + e.message;
    msg.style.color = 'red';
  } finally {
    if (!submitted) { sbtn.disabled = false; sbtn.textContent = 'Submit Request'; }
  }
});

// ---------- REQUESTS LOG / ADMIN ACTIONS (manager only) ----------
async function loadRequests() {
  const requests = await api('/api/requests', { headers: adminHeaders() });
  const container = document.getElementById('requestsList');
  container.innerHTML = requests.map((r) => `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <div><strong>${r.id}</strong> — ${r.type}${r.subType ? ` (${r.subType})` : ''}<br/><span class="small">${r.requesterName} (${r.requesterEmail})</span></div>
        <span><span class="status-pill ${statusClass(r.status)}">${r.status}</span>${isManager ? ` <button class="btn danger" style="margin-left:8px;padding:4px 10px;" onclick="deleteRequest('${r.id}')">Delete this request</button>` : ''}</span>
      </div>
      <div class="small" style="margin-top:6px;">Created: ${new Date(r.createdAt).toLocaleString()}</div>
      ${requestDetailsHtml(r)}${maintenanceDetailsHtml(r)}${incidentDetailsHtml(r)}
      <div style="margin-top:10px;" id="actions-${r.id}"></div>
    </div>
  `).join('') || '<p>No requests yet.</p>';

  requests.forEach((r) => buildActionsForRequest(r));
}
function escHtml(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
// Full request details + action history for maintenance reports.
function maintenanceDetailsHtml(r) {
  if (r.type === 'Stock In' && r.subType === 'Storage Notice') return `<div style="margin-top:8px;padding:10px;background:#f7f6fa;border-radius:8px;font-size:14px;"><div><strong>Storage notice - not recorded in the inventory tracker</strong></div><div><strong>Owner / team:</strong> ${escHtml(r.storageOwner || '-')}</div><div><strong>Items:</strong> ${escHtml(r.storageItems || '-')}</div><div><strong>Where:</strong> ${escHtml(r.storageLocation || '-')} | <strong>Expected removal:</strong> ${escHtml(r.storageUntil || '-')}</div><div><strong>Terms accepted:</strong> ${r.storageAcknowledged ? 'Yes - not in the inventory tracker, owner responsible' : 'No'}</div>${r.notes ? `<div><strong>Notes:</strong> ${escHtml(r.notes)}</div>` : ''}</div>`;
  if (r.type !== 'Maintenance/Damage/Safety Report') return '';
  const log = (r.maintenanceLog || []).map((h) => `<li>${new Date(h.at).toLocaleString()} - <strong>${escHtml(h.status)}</strong>${h.by ? ' (' + escHtml(h.by) + ')' : ''}${h.contractor ? ' - Contractor: ' + escHtml(h.contractor) : ''}${h.expectedDate ? ' - Expected: ' + escHtml(h.expectedDate) : ''}${h.comment ? '<br/>' + escHtml(h.comment) : ''}</li>`).join('');
  return `<div style="margin-top:8px;padding:10px;background:#f7f6fa;border-radius:8px;font-size:14px;">
    <div><strong>Category:</strong> ${escHtml(r.maintenanceCategory || '-')}</div>
    <div><strong>Reported by:</strong> ${escHtml(r.requesterName)} (${escHtml(r.requesterEmail)})</div>
    <div><strong>Description:</strong> ${escHtml(r.description || '-')}</div>
    <div><strong>Current status:</strong> ${escHtml(r.maintenanceStatus || r.status)}${r.contractorName ? ' | <strong>Contractor:</strong> ' + escHtml(r.contractorName) : ''}</div>
    ${r.completionComment ? `<div><strong>Completion comment:</strong> ${escHtml(r.completionComment)}</div>` : ''}
    ${log ? `<div style="margin-top:6px;"><strong>Action history</strong><ul style="margin:4px 0 0 18px;">${log}</ul></div>` : ''}
  </div>`;
}
// Full request details: who, why, and every item with photo and quantity.
function requestDetailsHtml(r) {
  const rows = [];
  if (r.eventProject) rows.push(['Event / project', r.eventProject]);
  if (r.purpose) rows.push(['Purpose', r.purpose]);
  if (r.requiredDate) rows.push(['Date needed', r.requiredDate]);
  if (r.reason) rows.push(['Reason', r.reason]);
  if (r.role) rows.push(['Role / department', r.role]);
  if (r.accessReason) rows.push(['Reason for access', r.accessReason]);
  if (r.accessDate) rows.push(['Access date', r.accessDate]);
  if (r.type === 'Borrow Company Property' && r.itemId) {
    const bl = (r.borrowLines && r.borrowLines.length) ? r.borrowLines : [{ itemId: r.itemId, description: r.itemDescription, size: r.itemSize, quantity: r.quantity }];
    bl.forEach((l, n) => rows.push([bl.length > 1 ? `Item ${n + 1}` : 'Item', (l.itemId === 'OTHER' ? `Other: ${l.description || ''}` : `${l.itemId} - ${l.description || ''}${l.size ? ' (size ' + l.size + ')' : ''}`) + ` x ${l.quantity || 1}`]));
    if (r.fullPullOut) rows.push(['Outcome', 'Full pull-out from the inventory (not returned)' + (r.pullOutNote ? ' - ' + r.pullOutNote : '')]);
    else if (r.expectedReturnDate) rows.push(['Expected return', r.expectedReturnDate]);
  }
  const lines = r.itemLines || [];
  const takenByLine = lines.map(() => 0);
  (r.releaseBatches || []).filter((b) => b.status === 'Verified').forEach((b) => b.lines.forEach((bl) => { takenByLine[bl.lineIndex] += bl.quantity; }));
  if (!rows.length && !lines.length && !(r.proofPhotos || []).length && !(r.returnPhotos || []).length) return '';
  const info = rows.map(([k, v]) => `<div><strong>${k}:</strong> ${escHtml(v)}</div>`).join('');
  const table = lines.length ? `<div style="overflow-x:auto;margin-top:8px;"><table><thead><tr><th>#</th><th>Photo</th><th>Item</th><th>Qty</th><th>Size</th><th>Colour</th></tr></thead><tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td><a href="/data/photos/${encodeURIComponent(l.itemId)}.jpg" target="_blank" rel="noopener"><img src="/data/photos/${encodeURIComponent(l.itemId)}.jpg" alt="" style="width:90px;height:auto;border-radius:6px;display:block;" onerror="this.parentNode.replaceWith(document.createTextNode('No photo'))"></a></td><td><strong>${escHtml(l.itemId)}</strong>${l.description ? '<br/>' + escHtml(l.description) : ''}${l.lineType ? '<br/><span class="small">(' + escHtml(l.lineType) + ')</span>' : ''}</td><td><strong>${escHtml(l.quantity)}</strong>${(r.releaseBatches || []).length ? `<br/><span class="small">taken ${takenByLine[i]}</span>` : ''}</td><td>${escHtml(l.size || '')}</td><td>${escHtml(l.colour || '')}</td></tr>`).join('')}</tbody></table></div>` : '';
  const batchHist = (r.releaseBatches || []).length ? `<div style="margin-top:8px;"><strong>Release batches</strong><ul style="margin:4px 0 0 18px;">${r.releaseBatches.map((b) => `<li>Batch ${b.number} - ${b.lines.reduce((n, x) => n + x.quantity, 0)} item(s): ${b.lines.map((x) => escHtml(x.itemId) + ' x' + x.quantity).join(', ')} - <strong>${b.status === 'Verified' ? 'Verified by Chris ' + new Date(b.chrisSignedAt).toLocaleString() : escHtml(b.status)}</strong></li>`).join('')}</ul>${r.closedEarly ? `<div class="small">Closed early${r.closedEarlyNote ? ': ' + escHtml(r.closedEarlyNote) : ''}</div>` : ''}</div>` : '';
  const proof = (r.proofPhotos || []).map((f) => `<a href="/data/photos/${encodeURIComponent(f)}" target="_blank"><img src="/data/photos/${encodeURIComponent(f)}" style="height:90px;border-radius:6px;margin:6px 6px 0 0;" /></a>`).join('');
  const ret = (r.returnPhotos || []).map((f) => `<a href="/data/photos/${encodeURIComponent(f)}" target="_blank"><img src="/data/photos/${encodeURIComponent(f)}" style="height:90px;border-radius:6px;margin:6px 6px 0 0;" /></a>`).join('');
  return `<div style="margin-top:8px;padding:10px;background:#f4f8fb;border-radius:8px;font-size:14px;">${info}${table}${batchHist}${proof ? `<div><strong>Photos:</strong><br/>${proof}</div>` : ''}${ret ? `<div><strong>Photos of the returned item:</strong><br/>${ret}</div>` : ''}</div>`;
}
function incidentDetailsHtml(r) {
  if (r.type !== 'Incident/Damage Report') return '';
  const photos = (r.incidentPhotos || []).map((f) => `<a href="/data/photos/${encodeURIComponent(f)}" target="_blank"><img src="/data/photos/${encodeURIComponent(f)}" style="height:90px;border-radius:6px;margin:4px 6px 0 0;" /></a>`).join('');
  const log = (r.incidentLog || []).map((h) => `<li>${new Date(h.at).toLocaleString()} - <strong>${escHtml(h.status)}</strong>${h.comment ? '<br/>' + escHtml(h.comment) : ''}</li>`).join('');
  return `<div style="margin-top:8px;padding:10px;background:#fff7f0;border-radius:8px;font-size:14px;">
    <div><strong>${escHtml(r.incidentType || 'Incident')}</strong> | ${r.incidentDateTime ? new Date(r.incidentDateTime).toLocaleString() : 'time not given'} | ${escHtml(r.incidentLocation || '-')}</div>
    <div><strong>Item or asset:</strong> ${escHtml(r.itemAffected || '-')}</div>
    <div><strong>What happened:</strong> ${escHtml(r.description || '-')}</div>
    <div><strong>Immediate action:</strong> ${escHtml(r.immediateAction || '-')} | <strong>Recommended follow-up:</strong> ${escHtml(r.recommendedFollowUp || '-')}</div>
    ${photos ? `<div>${photos}</div>` : ''}
    ${log ? `<div style="margin-top:6px;"><strong>Review history</strong><ul style="margin:4px 0 0 18px;">${log}</ul></div>` : ''}
  </div>`;
}
function statusClass(status) {
  const s = (status || '').toLowerCase();
  if (s.includes('approved') || s.includes('completed') || s.includes('fulfilled')) return 'approved';
  if (s.includes('rejected') || s.includes('cancelled')) return 'rejected';
  if (s.includes('pending') || s.includes('submitted') || s.includes('reported')) return 'pending';
  return '';
}

function buildActionsForRequest(r) {
  const el = document.getElementById(`actions-${r.id}`);
  if (!el) return;
  let html = '';

  if (isApprover) {
    if (!r.approverDecision) {
      html = `<button class="btn" onclick="openApproverModal('${r.id}','Approved')">Approve &amp; Sign</button> <button class="btn danger" onclick="openApproverModal('${r.id}','Rejected')">Reject</button>`;
    } else {
      html = `<span class="small">${r.approverDecision} by ${escHtml(r.approverName || '')} on ${new Date(r.approverSignedAt).toLocaleString()}</span>`;
    }
    el.innerHTML = html;
    return;
  }

  if (r.type === 'Request Available Inventory' && r.status !== 'Sent') {
    html += `<button class="btn" onclick="sendInventory('${r.id}')">Send Available Inventory</button> `;
  }
  if (r.type === 'Stock In' && r.itemLines && r.status !== 'Completed') {
    html += `<button class="btn" onclick="openStockInModal('${r.id}')">Review &amp; Log Items</button> `;
  }
  if (r.type === 'Stock Out - Giveaway/Merchandise' && !['Fulfilled', 'Rejected'].includes(r.status)) {
    const pendingBatch = (r.releaseBatches || []).find((b) => b.status === 'Awaiting Chris');
    if (r.status && r.status.startsWith('Partly Released')) {
      if (pendingBatch) {
        html += `<span class="small">Batch ${pendingBatch.number} is waiting for Chris to sign</span> <button class="btn secondary" onclick="copyBatchLink('${pendingBatch.token}')">Copy Chris link</button> <button class="btn danger" onclick="cancelReleaseBatch('${r.id}','${pendingBatch.id}')">Cancel batch</button> `;
      } else {
        html += `<button class="btn" onclick="openReleaseBatch('${r.id}')">Record items taken</button> <button class="btn secondary" onclick="closeBatchEarly('${r.id}')">Close early</button> `;
      }
    } else if (r.status && r.status.includes('Awaiting Manager Preparation')) {
      html += `<button class="btn" onclick="openReleaseBatch('${r.id}')">Record items taken</button> <button class="btn secondary" onclick="openPrepareModal('${r.id}')">Prepare all &amp; Sign</button> `;
    } else if (r.status && r.status.includes('Awaiting Chris Release')) {
      html += `<span class="small">Prepared - waiting on Chris to do the physical count &amp; release</span>`;
    } else {
      html += `<span class="small">Waiting on Paola's approval</span> <button class="btn" onclick="openApproverModal('${r.id}','Approved')">Paola: Approve &amp; Sign</button> <button class="btn danger" onclick="openApproverModal('${r.id}','Rejected')">Paola: Reject</button> <button class="btn secondary" onclick="resendApproval('${r.id}')">Resend email to Paola</button> <button class="btn secondary" onclick="copyApprovalLink('${r.approvalToken}')">Copy approval link</button> `;
    }
  }
  if (r.type === 'Giveaway/Merchandise Return or Exchange' && r.subType === 'Exchange' && !['Completed', 'Rejected'].includes(r.status)) {
    if (r.status && r.status.includes('Manager Preparation')) {
      html += `<button class="btn" onclick="openPrepareModal('${r.id}')">Prepare &amp; Sign</button> `;
    } else if (r.status && r.status.includes('Awaiting Chris Release')) {
      html += `<span class="small">Prepared - waiting on Chris to do the physical count &amp; release</span>`;
    } else {
      html += `<span class="small">${r.status}</span>`;
    }
  }
  if (r.type === 'Giveaway/Merchandise Return or Exchange' && r.subType !== 'Exchange' && r.status !== 'Completed') {
    html += `<button class="btn" onclick="openExchangeModal('${r.id}')">Process Return</button> `;
  }
  if (r.type === 'Personal/Non-Company Item Storage' && r.status !== 'Approved - Stored') {
    html += `<button class="btn" onclick="openConfirmReceiptModal('${r.id}')">Confirm Receipt &amp; Send Waiver</button> `;
  }
  if (r.type === 'Key Holder Waiver Record' && !['Completed', 'Rejected'].includes(r.status)) {
    html += `<span class="small">${r.status}</span> `;
    if (r.status === 'Pending Paola Signature') html += `<button class="btn" onclick="openApproverModal('${r.id}','Approved')">Paola: Sign</button> <button class="btn secondary" onclick="resendApproval('${r.id}')">Resend email to Paola</button> <button class="btn secondary" onclick="copyApprovalLink('${r.approvalToken}')">Copy approval link</button> `;
  }
  if (r.type === 'Borrow Company Property' && r.status === 'Pending Approval') {
    html += `<button class="btn" onclick="borrowApprove('${r.id}')">Approve &amp; Log Borrow</button> `;
  }
  if (r.type === 'Borrow Company Property' && r.status === 'Borrowed - Awaiting Return') {
    html += `<button class="btn secondary" onclick="copyReturnLink('${r.borrowReturnToken}')">Copy return link</button> `;
  }
  if (r.type === 'Borrow Company Property' && (r.status === 'Pending Approval' || r.status === 'Borrowed - Awaiting Return')) {
    html += `<button class="btn danger" onclick="borrowCancel('${r.id}')">Did not proceed</button> `;
  }
  if (r.type === 'Borrow Company Property' && !r.fullPullOut && !String(r.status).startsWith('Cancelled')) {
    html += `${((r.borrowLines && r.borrowLines.length) ? r.borrowLines : [0]).map((l, n, a) => `<button class="btn secondary" onclick="openBorrowChange('${r.id}',${n})">Change item${a.length > 1 ? ' ' + (n + 1) : ''}</button>`).join(' ')}`;
  }
  if (r.type === 'Borrow Company Property' && !String(r.status).startsWith('Cancelled') && (r.status !== 'Completed' || r.fullPullOut)) {
    const bl = (r.borrowLines && r.borrowLines.length) ? r.borrowLines : [0];
    html += bl.map((l, n, a) => `<button class="btn secondary" onclick="openBorrowQuantity('${r.id}',${n})">Change quantity${a.length > 1 ? ' ' + (n + 1) : ''}</button>`).join(' ') + ' ';
  }
  if (r.type === 'Borrow Company Property' && !r.fullPullOut && !String(r.status).startsWith('Cancelled')) {
    html += `<button class="btn" onclick="openBorrowPullOut('${r.id}')">Full pull-out</button> `;
  }
  if (r.type === 'Borrow Company Property' && r.status && r.status.includes('Return Reported')) {
    html += `<button class="btn" onclick="borrowConfirmReturn('${r.id}')">Confirm Return</button> `;
  }
  if (r.type === 'Maintenance/Damage/Safety Report' && r.status !== 'Completed') {
    html += `<button class="btn" onclick="openMaintenanceModal('${r.id}','${r.maintenanceStatus || 'Reported'}')">Update Status</button> `;
  }
  if (r.type === 'Incident/Damage Report' && r.status !== 'Resolved') {
    html += `<button class="btn" onclick="openIncidentModal('${r.id}')">Update Status</button> `;
  }
  if (!isMaintenance && r.type !== 'Incident/Damage Report' && !['Fulfilled', 'Completed', 'Rejected', 'Sent', 'Noted - Not in Inventory', 'Removed from Storage', 'Completed - Full Pull Out', 'Cancelled - Did Not Proceed'].includes(r.status)) {
    html += `<button class="btn danger" onclick="rejectRequest('${r.id}')">Reject</button>`;
  }
  if (r.irfPdfPath) {
    html += ` <button class="btn secondary" onclick="downloadFile('/api/requests/${r.id}/irf', 'IRF-${r.id}.pdf')">Download Signed IRF</button>`;
  }
  if (r.waiverPdfPath) {
    html += ` <button class="btn secondary" onclick="downloadFile('/api/requests/${r.id}/waiver', 'Waiver-${r.id}.pdf')">Download Waiver</button>`;
  }
  if (r.maintenanceReportPath) {
    html += ` <button class="btn secondary" onclick="downloadFile('/api/requests/${r.id}/maintenance-report', 'Maintenance-${r.id}.pdf')">Download Maintenance Report</button>`;
  }
  if (r.keyHolderWaiverPdfPath) {
    html += ` <button class="btn secondary" onclick="downloadFile('/api/requests/${r.id}/key-holder-waiver', 'KeyHolderWaiver-${r.id}.pdf')">Download Key Holder Waiver</button>`;
  }
  el.innerHTML = html;
}

// Manager-only PDF downloads (IRF, waiver, maintenance report) require the
// admin password header, so a plain <a href> won't carry it - fetch the
// file as a blob (with the header) and hand it to the browser to save.
async function downloadFile(url, filename) {
  try {
    const res = await fetch(url, { headers: adminHeaders() });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Download failed');
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  } catch (e) {
    alert('Could not download file: ' + e.message);
  }
}

async function copyReturnLink(token) {
  const url = `${location.origin}/borrow-return.html?token=${token}`;
  try { await navigator.clipboard.writeText(url); alert('Return link copied. Send it to the staff member so they can report the return:\n\n' + url); }
  catch (e) { prompt('Copy this return link and send it to the staff member:', url); }
}
async function borrowCancel(id) {
  if (!confirm('Close this request as "Did not proceed"?\n\nThe bike or item goes back to Available, stock is put back, and the staff member is told by email.')) return;
  try { await api(`/api/requests/${id}/borrow-cancel`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({}) }); loadRequests(); }
  catch (e) { alert(e.message); }
}
async function deleteRequest(id) {
  try {
    const pv = await api(`/api/requests/${id}/delete-preview`, { headers: adminHeaders() });
    const extra = pv.linkedMovements ? `\n\nThis also undoes the ${pv.linkedMovements} stock movement(s) it created, so stock goes back to what it was.` : '';
    if (!confirm(`Delete request ${id} permanently?${extra}\n\nThis cannot be undone.`)) return;
    await api(`/api/requests/${id}`, { method: 'DELETE', headers: adminHeaders(), body: JSON.stringify({ confirm: 'DELETE', reverseStock: true }) });
    loadRequests();
  } catch (e) { alert('Could not delete: ' + e.message); }
}
async function copyApprovalLink(token) {
  const url = `${location.origin}/approve.html?token=${token}`;
  try { await navigator.clipboard.writeText(url); alert('Approval link copied. Send it to Paola (WhatsApp, Teams or email):\n\n' + url); }
  catch (e) { prompt('Copy this approval link and send it to Paola:', url); }
}
async function resendApproval(id) {
  if (!confirm(`Send the approval email for ${id} to Paola again?`)) return;
  try {
    const r = await api(`/api/requests/${id}/resend-approval`, { method: 'POST', headers: adminHeaders() });
    alert('Approval email sent to ' + r.sentTo);
  } catch (e) { alert('Could not send: ' + e.message); }
}
async function sendInventory(id) {
  try {
    await api(`/api/requests/${id}/send-inventory`, { method: 'POST', headers: adminHeaders() });
    loadRequests();
  } catch (e) { alert(e.message); }
}
async function rejectRequest(id) {
  const notes = prompt('Reason for rejection (optional):') || '';
  try {
    await api(`/api/requests/${id}`, { method: 'PATCH', headers: adminHeaders(), body: JSON.stringify({ action: 'reject', notes }) });
    loadRequests();
  } catch (e) { alert(e.message); }
}
async function borrowApprove(id) {
  try {
    await api(`/api/requests/${id}/borrow-approve`, { method: 'POST', headers: adminHeaders() });
    loadRequests();
  } catch (e) { alert(e.message); }
}
async function borrowConfirmReturn(id) {
  const returnCondition = prompt('Condition on return:', 'Good') || 'Good';
  try {
    await api(`/api/requests/${id}/borrow-confirm-return`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ returnCondition }) });
    loadRequests();
  } catch (e) { alert(e.message); }
}

// Generic modal helper
function openGenericModal(title, bodyHtml, onSubmit) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal-box"><h3>${title}</h3>${bodyHtml}
    <div style="margin-top:14px;display:flex;gap:8px;">
      <button class="btn" id="modalSubmitBtn">Submit</button>
      <button class="btn secondary" id="modalCancelBtn">Cancel</button>
    </div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('#modalCancelBtn').addEventListener('click', () => overlay.remove());
  overlay.querySelector('#modalSubmitBtn').addEventListener('click', async () => {
    try {
      await onSubmit(overlay);
      overlay.remove();
      loadRequests();
    } catch (e) {
      alert(e.message);
    }
  });
  return overlay;
}

async function openBorrowQuantity(id, lineIndex = 0) {
  let r;
  try { r = await api(`/api/requests/${id}`, { headers: adminHeaders() }); } catch (e) { alert(e.message); return; }
  const lines = (r.borrowLines && r.borrowLines.length) ? r.borrowLines : [{ itemId: r.itemId, description: r.itemDescription, size: r.itemSize, quantity: r.quantity }];
  const l = lines[lineIndex] || lines[0];
  const overlay = openGenericModal('Change the quantity', `
    <p class="small"><strong>${escHtml(l.description || l.itemId)}</strong>${l.size ? ' (' + escHtml(l.size) + ')' : ''}<br/>Now recorded: <strong>${escHtml(l.quantity || 1)}</strong>. Stock is adjusted by the difference and logged in the Movement Log.</p>
    <div class="field"><label>Correct total quantity</label><input id="bqNew" type="number" min="1" value="${escHtml(l.quantity || 1)}" /></div>
    <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="bqNotify" checked style="width:auto;" /> Tell the requester by email</label>
  `, async () => {
    await api(`/api/requests/${id}/borrow-quantity`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ lineIndex, quantity: document.getElementById('bqNew').value, notify: document.getElementById('bqNotify').checked }) });
  });
  overlay.querySelector('#modalSubmitBtn').textContent = 'Save quantity';
}
async function openBorrowPullOut(id) {
  let r;
  try { r = await api(`/api/requests/${id}`, { headers: adminHeaders() }); } catch (e) { alert(e.message); return; }
  const lines = (r.borrowLines && r.borrowLines.length) ? r.borrowLines : [{ itemId: r.itemId, description: r.itemDescription, size: r.itemSize, quantity: r.quantity }];
  const rows = lines.map((l, n) => `<div class="field"><label>${escHtml(l.itemId === 'OTHER' ? 'Other: ' + (l.description || '') : (l.itemId + ' - ' + (l.description || '')))}${l.size ? ' (' + escHtml(l.size) + ')' : ''} - total taken</label><input class="po-qty" data-n="${n}" type="number" min="1" value="${escHtml(l.quantity || 1)}" /></div>`).join('');
  const overlay = openGenericModal('Full pull-out from the inventory', `
    <p class="small">Use this when the items are <strong>not coming back</strong>. They are taken out of the inventory permanently, the request is closed, and no return link is needed. Correct the total quantity below if it is not right.</p>
    ${rows}
    <div class="field"><label>Note (optional)</label><input id="poNote" maxlength="300" placeholder="e.g. used at the event, not returned" /></div>
    <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="poNotify" checked style="width:auto;" /> Tell the requester by email</label>
  `, async () => {
    const quantities = Array.from(document.querySelectorAll('.po-qty')).map((i) => i.value);
    await api(`/api/requests/${id}/borrow-pullout`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ quantities, note: document.getElementById('poNote').value, notify: document.getElementById('poNotify').checked }) });
  });
  overlay.querySelector('#modalSubmitBtn').textContent = 'Record full pull-out';
}
function openBorrowChange(id, lineIndex = 0) {
  const overlay = openGenericModal('Change the borrowed item', `
    <p class="small">Pick the bike or helmet to use instead. The requester is told by email.</p>
    <div class="field"><label>New item (type the name to search)</label><input class="borrow-itemid" data-loan="1" id="bcItem" placeholder="Click to choose, or type e.g. bike 08" autocomplete="off" /></div>
  `, async () => {
    const itemId = document.getElementById('bcItem').value.trim();
    if (!itemId || itemId.toUpperCase() === 'OTHER') throw new Error('Please choose the bike or helmet from the list.');
    await api(`/api/requests/${id}/borrow-change`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ itemId, lineIndex }) });
  });
  overlay.querySelector('#modalSubmitBtn').textContent = 'Change item';
}
function openApproverModal(id, decision) {
  const approve = decision === 'Approved';
  const overlay = openGenericModal(approve ? 'Approve request' : 'Reject request', `
    <p class="small">${isManager ? '<strong>Paola must sign here herself.</strong> ' : ''}${approve ? 'By signing you approve this request. It then goes to the Custodian to prepare the items.' : 'The requester will be told the request was not approved.'}</p>
    <div class="field"><label>Approver</label><div style="font-weight:700;font-size:16px;">PAOLA ACOSTA</div></div>
    <canvas id="apvSigPad" class="sigpad" width="360" height="120"></canvas><br/>
    <button type="button" class="btn secondary" id="apvSigClear">Clear</button>
  `, async () => {
    const pad = overlay._pad;
    if (!pad || pad.isEmpty()) throw new Error('Please sign before submitting.');
    await api(`/api/requests/${id}/approver-decision`, {
      method: 'POST', headers: adminHeaders(),
      body: JSON.stringify({ decision, signatureDataUrl: pad.dataUrl() })
    });
  });
  overlay.querySelector('#modalSubmitBtn').textContent = approve ? 'Approve' : 'Reject';
  overlay._pad = setupSigPad(overlay.querySelector('#apvSigPad'));
  overlay.querySelector('#apvSigClear').addEventListener('click', () => overlay._pad.clear());
}

async function openReleaseBatch(id) {
  let r;
  try { r = await api(`/api/requests/${id}`, { headers: adminHeaders() }); } catch (e) { alert(e.message); return; }
  const taken = (r.itemLines || []).map(() => 0);
  (r.releaseBatches || []).filter((b) => b.status === 'Verified').forEach((b) => b.lines.forEach((bl) => { taken[bl.lineIndex] += bl.quantity; }));
  const rows = (r.itemLines || []).map((l, i) => {
    const left = (Number(l.quantity) || 0) - taken[i];
    return `<tr><td>${escHtml(l.itemId)}${l.size ? ' ' + escHtml(l.size) : ''}</td><td>${escHtml(l.quantity)}</td><td>${taken[i]}</td><td>${left > 0 ? `<input class="rb-qty" data-n="${i}" type="number" min="0" max="${left}" value="0" style="width:70px;" />` : 'done'}</td></tr>`;
  }).join('');
  const n = (r.releaseBatches || []).length + 1;
  const overlay = openGenericModal(`Record items taken - Batch ${n}`, `
    <p class="small">Enter how many you took <strong>this time</strong>. Chris gets a link to count and sign. Stock only goes down once he signs.</p>
    <div style="overflow-x:auto;"><table><thead><tr><th>Item</th><th>Approved</th><th>Taken so far</th><th>Taking now</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="field"><label>Custodian Name</label><input id="rbName" value="Rona Mier" /></div>
    <canvas id="rbSigPad" class="sigpad" width="360" height="120"></canvas><br/>
    <button type="button" class="btn secondary" id="rbSigClear">Clear</button>
  `, async () => {
    const pad = overlay._pad;
    if (!pad || pad.isEmpty()) throw new Error('Please sign before sending.');
    const quantities = (r.itemLines || []).map(() => 0);
    document.querySelectorAll('.rb-qty').forEach((i) => { quantities[Number(i.dataset.n)] = Number(i.value) || 0; });
    await api(`/api/requests/${id}/release-batch`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ quantities, managerName: document.getElementById('rbName').value, managerSignatureDataUrl: pad.dataUrl() }) });
  });
  overlay.querySelector('#modalSubmitBtn').textContent = 'Send to Chris';
  overlay._pad = setupSigPad(overlay.querySelector('#rbSigPad'));
  overlay.querySelector('#rbSigClear').addEventListener('click', () => overlay._pad.clear());
}
async function cancelReleaseBatch(id, batchId) {
  if (!confirm('Cancel this batch? Chris will no longer be able to sign it.')) return;
  try { await api(`/api/requests/${id}/release-batch/${batchId}/cancel`, { method: 'POST', headers: adminHeaders() }); loadRequests(); } catch (e) { alert(e.message); }
}
function closeBatchEarly(id) {
  const overlay = openGenericModal('Close request early', `
    <p class="small">Use this when the rest of the approved items will <strong>not</strong> be taken. The request is closed as Fulfilled with what has been released so far.</p>
    <div class="field"><label>Note (optional)</label><input id="ceNote" maxlength="300" /></div>
  `, async () => {
    await api(`/api/requests/${id}/release-batch-close`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ note: document.getElementById('ceNote').value }) });
  });
  overlay.querySelector('#modalSubmitBtn').textContent = 'Close request';
}
function copyBatchLink(token) {
  const url = `${location.origin}/confirm-release.html?batch=${token}`;
  (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => alert('Link copied.'), () => prompt('Copy this link:', url));
}

function openPrepareModal(id) {
  const overlay = openGenericModal('Prepare Items (Container/Inventory Custodian)', `
    <p class="small">Confirm you have pulled and prepared the item(s) below for release, then sign. This sends the request to Chris for the physical count and release - stock is not deducted at this step.</p>
    <div class="field"><label>Custodian Name</label><input id="mgrName" /></div>
    <canvas id="mgrSigPad" class="sigpad" width="360" height="120"></canvas><br/>
    <button type="button" class="btn secondary" id="mgrSigClear">Clear</button>
  `, async () => {
    const pad = overlay._pad;
    if (!pad || pad.isEmpty()) throw new Error('Manager signature is required.');
    await api(`/api/requests/${id}/prepare`, {
      method: 'POST', headers: adminHeaders(),
      body: JSON.stringify({
        managerName: document.getElementById('mgrName').value,
        managerSignatureDataUrl: pad.dataUrl()
      })
    });
  });
  const canvas = overlay.querySelector('#mgrSigPad');
  overlay._pad = setupSigPad(canvas);
  overlay.querySelector('#mgrSigClear').addEventListener('click', () => overlay._pad.clear());
}

function openConfirmReceiptModal(id) {
  const overlay = openGenericModal('Confirm Item Receipt (Container/Inventory Custodian)', `
    <p class="small">Confirm you have physically received this personal/non-company item into the container, then sign. The signed waiver (both signatures) is then emailed to the requester, with a copy to you.</p>
    <div class="field"><label>Custodian Name</label><input id="mgrReceiptName" value="Rona Mier" /></div>
    <canvas id="mgrReceiptSigPad" class="sigpad" width="360" height="120"></canvas><br/>
    <button type="button" class="btn secondary" id="mgrReceiptSigClear">Clear</button>
  `, async () => {
    const pad = overlay._pad;
    if (!pad || pad.isEmpty()) throw new Error('Manager signature is required.');
    await api(`/api/requests/${id}/confirm-item-receipt`, {
      method: 'POST', headers: adminHeaders(),
      body: JSON.stringify({
        managerName: document.getElementById('mgrReceiptName').value,
        managerSignatureDataUrl: pad.dataUrl()
      })
    });
  });
  const canvas = overlay.querySelector('#mgrReceiptSigPad');
  overlay._pad = setupSigPad(canvas);
  overlay.querySelector('#modalSubmitBtn').textContent = 'Sign & send waiver';
  overlay.querySelector('#mgrReceiptSigClear').addEventListener('click', () => overlay._pad.clear());
}

function openStockInModal(id) {
  api(`/api/requests/${id}`, { headers: adminHeaders() }).then((r) => {
    const rows = (r.itemLines || []).map((l, i) => `
      <label style="display:flex;gap:8px;align-items:center;">
        <input type="checkbox" class="stockin-check" value="${i}" ${((r.fulfilledItemIndexes || []).includes(i)) ? 'checked disabled' : ''} />
        ${l.itemId} — ${l.quantity} ${l.size || ''} ${l.colour || ''}
      </label>`).join('<br/>');
    openGenericModal('Review Stock In Items', `
      <div class="field"><label>Performed By</label><input id="stockinPerformedBy" /></div>
      <div>${rows}</div>
    `, async () => {
      const indexes = Array.from(document.querySelectorAll('.stockin-check:checked:not(:disabled)')).map((c) => Number(c.value));
      if (!indexes.length) throw new Error('Select at least one item.');
      await api(`/api/requests/${id}/stockin-log-items`, {
        method: 'POST', headers: adminHeaders(),
        body: JSON.stringify({ indexes, performedBy: document.getElementById('stockinPerformedBy').value })
      });
    });
  });
}

function openExchangeModal(id) {
  openGenericModal('Process Return / Exchange', `
    <div class="field"><label>Returned Item ID</label><input id="exReturnedItemId" /></div>
    <div class="field"><label>Returned Quantity</label><input id="exReturnedQty" type="number" min="1" value="1" /></div>
    <div class="field"><label>Condition</label>
      <select id="exCondition">
        <option>Unused / New</option><option>Good condition</option><option>Used</option>
        <option>Damaged</option><option>Defective</option><option>Not suitable for reissue</option>
      </select>
    </div>
    <div class="field"><label>Replacement Item ID (optional)</label><input id="exReplacementItemId" /></div>
    <div class="field"><label>Replacement Quantity</label><input id="exReplacementQty" type="number" min="1" /></div>
    <div class="field"><label>Performed By</label><input id="exPerformedBy" /></div>
  `, async () => {
    await api(`/api/requests/${id}/exchange-fulfill`, {
      method: 'POST', headers: adminHeaders(),
      body: JSON.stringify({
        returnedItemId: document.getElementById('exReturnedItemId').value,
        returnedQuantity: document.getElementById('exReturnedQty').value,
        returnCondition: document.getElementById('exCondition').value,
        replacementItemId: document.getElementById('exReplacementItemId').value,
        replacementQuantity: document.getElementById('exReplacementQty').value,
        performedBy: document.getElementById('exPerformedBy').value
      })
    });
  });
}

function openIncidentModal(id) {
  openGenericModal('Update Incident Report', `
    <div class="field"><label>Status</label>
      <select id="incStatus"><option>Under Review</option><option>Action Taken</option><option>Resolved</option></select></div>
    <div class="field"><label>Comment (sent to the reporter, copied to management and Shameera)</label><textarea id="incComment" rows="3"></textarea></div>
    <p class="small">A comment is required to mark it Resolved.</p>
  `, async () => {
    await api(`/api/requests/${id}/incident-status`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify({
      newStatus: document.getElementById('incStatus').value, comment: document.getElementById('incComment').value
    }) });
  });
}

function openMaintenanceModal(id, currentStatus) {
  const actions = [
    'Acknowledged - Under Review', 'Site Inspection Scheduled', 'Contacting Contractor', 'Contractor Scheduled',
    'Awaiting Parts / Approval', 'In Progress', 'On Hold', 'Completed'
  ];
  const overlay = openGenericModal('Update Maintenance Request', `
    <div class="field"><label>Next action / status</label>
      <select id="maintAction">${actions.map((a) => `<option>${a}</option>`).join('')}</select>
    </div>
    <div class="field"><label>Your name</label><input id="maintMgrName" /></div>
    <div class="field" id="maintContractorRow"><label>Contractor name (optional)</label><input id="maintContractorName" /></div>
    <div class="field"><label>Expected date (optional)</label><input type="date" id="maintExpectedDate" /></div>
    <div class="field"><label id="maintCommentLabel">Comment (sent to the requester)</label><textarea id="maintComment" rows="3"></textarea></div>
    <div id="maintSigBox" style="display:none;">
      <label>Signature (required to complete)</label><br/>
      <canvas id="maintMgrSigPad" class="sigpad" width="360" height="120"></canvas><br/>
      <button type="button" class="btn secondary" id="maintMgrSigClear">Clear</button>
    </div>
    <p class="small">The requester is emailed automatically with this update.</p>
  `, async () => {
    const newStatus = document.getElementById('maintAction').value;
    const comment = document.getElementById('maintComment').value.trim();
    const body = {
      newStatus,
      managerName: document.getElementById('maintMgrName').value,
      contractorName: document.getElementById('maintContractorName').value,
      expectedDate: document.getElementById('maintExpectedDate').value,
      comment
    };
    if (newStatus === 'Completed') {
      if (!comment) throw new Error('Please add a completion comment.');
      const pad = overlay._pad;
      if (!pad || pad.isEmpty()) throw new Error('Signature required to mark Completed.');
      body.managerSignatureDataUrl = pad.dataUrl();
    }
    if (newStatus === 'On Hold' && !comment) throw new Error('Please add a comment explaining why it is on hold.');
    await api(`/api/requests/${id}/maintenance-status`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify(body) });
  });
  const sel = overlay.querySelector('#maintAction');
  const sigBox = overlay.querySelector('#maintSigBox');
  overlay._pad = null;
  sel.addEventListener('change', () => {
    const done = sel.value === 'Completed';
    sigBox.style.display = done ? 'block' : 'none';
    overlay.querySelector('#maintCommentLabel').textContent = done ? 'Completion comment (required, sent to the requester)' : 'Comment (sent to the requester)';
    if (done && !overlay._pad) {
      overlay._pad = setupSigPad(overlay.querySelector('#maintMgrSigPad'));
      overlay.querySelector('#maintMgrSigClear').addEventListener('click', () => overlay._pad.clear());
    }
  });
}

// ---------- BIKE REGISTER + SERVICE LOG (manager and maintenance) ----------
let bikesCache = [];
const SERVICE_TYPE_OPTIONS = ['Basic service', 'Full service', 'Safety check', 'Repair', 'Inspection', 'Other'];
function dueBadge(b) {
  if (!b.nextServiceDate) return '<span class="small">Not set</span>';
  const colour = { overdue: '#b42318', soon: '#b54708', ok: '#067647', none: '#667085' }[b.dueState];
  const label = { overdue: 'Overdue', soon: 'Due soon', ok: 'On track', none: '' }[b.dueState];
  return `${escHtml(b.nextServiceDate)} <span style="color:${colour};font-weight:600;font-size:12px;">${label}</span>`;
}
async function loadBikes() {
  document.querySelectorAll('.bike-admin').forEach((el) => el.classList.toggle('hidden', !isManager));
  try {
    bikesCache = await api('/api/bikes', { headers: adminHeaders() });
  } catch (e) { bikesCache = []; }
  renderBikes();
  loadLoans();
}
let loansCache = [];
async function loadLoans() {
  try { loansCache = await api('/api/loans', { headers: adminHeaders() }); } catch (e) { loansCache = []; }
  renderLoans();
}
function renderLoans() {
  const q = (document.getElementById('loanSearch').value || '').toLowerCase();
  const list = loansCache.filter((l) => !q || [l.who, l.item, l.itemId, l.size, l.status, l.requestId].join(' ').toLowerCase().includes(q));
  document.getElementById('loanEmpty').style.display = loansCache.length ? 'none' : 'block';
  document.getElementById('loanBody').innerHTML = list.map((l) => `<tr>
    <td>${escHtml(l.who)}</td><td>${escHtml(l.item)}${l.size ? ' <span class="small">(size ' + escHtml(l.size) + ')</span>' : ''}<br/><span class="small">${escHtml(l.itemId)}</span></td>
    <td>${l.borrowedAt ? new Date(l.borrowedAt).toLocaleDateString('en-GB') : '<span class="small">not yet approved</span>'}</td>
    <td>${escHtml(l.expectedReturn || '-')}</td><td>${l.returnedAt ? new Date(l.returnedAt).toLocaleDateString('en-GB') : '-'}</td>
    <td><span class="status-pill ${statusClass(l.status)}">${escHtml(l.status)}</span></td><td>${escHtml(l.requestId)}</td></tr>`).join('');
}
document.getElementById('loanSearch').addEventListener('input', renderLoans);
function renderBikes() {
  const q = (document.getElementById('bikeSearch').value || '').toLowerCase();
  const list = bikesCache.filter((b) => !q || [b.bikeId, b.brand, b.model, b.colour, b.size, b.location, b.description, b.status].join(' ').toLowerCase().includes(q));
  const overdue = bikesCache.filter((b) => b.dueState === 'overdue').length;
  const soon = bikesCache.filter((b) => b.dueState === 'soon').length;
  document.getElementById('bikeSummary').textContent = `${bikesCache.length} bike${bikesCache.length === 1 ? '' : 's'} registered | ${overdue} overdue for service | ${soon} due within 14 days`;
  document.getElementById('bikesEmpty').style.display = bikesCache.length ? 'none' : 'block';
  document.getElementById('bikesBody').innerHTML = list.map((b) => `
    <tr>
      <td><strong>${escHtml(b.bikeId)}</strong></td>
      <td style="white-space:nowrap;">${b.bikePhotoUrl ? `<img src="${b.bikePhotoUrl}" alt="" style="width:56px;height:42px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:8px;" />` : ''}${escHtml([b.brand, b.model, b.size, b.colour].filter(Boolean).join(' ') || b.description || '-')}</td>
      <td>${escHtml(b.location || '-')}</td>
      <td>${escHtml(b.status || '-')}</td>
      <td>${b.lastServiceDate ? escHtml(b.lastServiceDate) + '<br/><span class="small">' + escHtml(b.lastServiceType || '') + '</span>' : '<span class="small">No service logged</span>'}</td>
      <td>${dueBadge(b)}</td>
      <td><button class="btn secondary" data-bike="${encodeURIComponent(b.bikeId)}">Open</button></td>
    </tr>`).join('');
}
document.getElementById('bikeSearch').addEventListener('input', renderBikes);
document.getElementById('bikesBody').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-bike]');
  if (btn) openBikeModal(decodeURIComponent(btn.dataset.bike));
});

// small modal used by the bike screens (reloads the bike list when closed after a save)
function openBikeDialog(title, bodyHtml, submitLabel, onSubmit) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal-box" style="max-height:90vh;overflow:auto;max-width:760px;"><h3>${title}</h3>${bodyHtml}
    <div style="margin-top:14px;display:flex;gap:8px;">
      ${submitLabel ? `<button class="btn" id="bikeDlgSubmit">${submitLabel}</button>` : ''}
      <button class="btn secondary" id="bikeDlgClose">${submitLabel ? 'Cancel' : 'Close'}</button>
    </div><div class="small" id="bikeDlgMsg" style="color:#b42318;margin-top:6px;"></div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('#bikeDlgClose').addEventListener('click', () => overlay.remove());
  const sub = overlay.querySelector('#bikeDlgSubmit');
  if (sub) sub.addEventListener('click', async () => {
    try { await onSubmit(overlay); overlay.remove(); await loadBikes(); } catch (e) { overlay.querySelector('#bikeDlgMsg').textContent = e.message; }
  });
  return overlay;
}
const val = (root, id) => root.querySelector('#' + id).value.trim();

function openAddBikeModal(existing) {
  const b = existing || {};
  openBikeDialog(existing ? 'Edit bike details' : 'Add a bike', `
    <div class="form-grid">
      <div class="field"><label>Tag number</label><input id="bkId" value="${escHtml(b.bikeId || '')}" ${existing ? 'readonly' : ''} /></div>
      <div class="field"><label>Brand</label><input id="bkBrand" value="${escHtml(b.brand || '')}" /></div>
      <div class="field"><label>Model / type</label><input id="bkModel" value="${escHtml(b.model || '')}" /></div>
      <div class="field"><label>Size</label><input id="bkSize" value="${escHtml(b.size || '')}" /></div>
      <div class="field"><label>Colour</label><input id="bkColour" value="${escHtml(b.colour || '')}" /></div>
      <div class="field"><label>Serial / frame number</label><input id="bkSerial" value="${escHtml(b.serialNumber || '')}" /></div>
      <div class="field"><label>Location / rack</label><input id="bkLocation" value="${escHtml(b.location || '')}" /></div>
      <div class="field"><label>Owner / team</label><input id="bkOwner" value="${escHtml(b.owner || '')}" /></div>
    </div>
    <div class="field"><label>Notes</label><textarea id="bkNotes" rows="2">${escHtml(b.notes || '')}</textarea></div>
  `, 'Save bike', async (o) => {
    await api('/api/bikes', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({
      bikeId: val(o, 'bkId'), brand: val(o, 'bkBrand'), model: val(o, 'bkModel'), size: val(o, 'bkSize'), colour: val(o, 'bkColour'),
      serialNumber: val(o, 'bkSerial'), location: val(o, 'bkLocation'), owner: val(o, 'bkOwner'), notes: val(o, 'bkNotes')
    }) });
  });
}
document.getElementById('exportBikesBtn').addEventListener('click', async () => {
  const btn = document.getElementById('exportBikesBtn'); btn.disabled = true; btn.textContent = 'Preparing...';
  try {
    const res = await fetch('/api/bikes/export', { headers: adminHeaders() });
    if (!res.ok) throw new Error('Could not create the file');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'Bike-Register-' + new Date().toISOString().slice(0, 10) + '.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
  } catch (e) { alert(e.message); }
  btn.disabled = false; btn.textContent = 'Export to Excel';
});
document.getElementById('addBikeBtn').addEventListener('click', () => openAddBikeModal());

async function openBikeModal(bikeId) {
  let b;
  try { b = await api('/api/bikes/' + encodeURIComponent(bikeId), { headers: adminHeaders() }); } catch (e) { alert(e.message); return; }
  const rows = (b.services || []).map((s) => `<tr>
      <td>${escHtml(s.date)}</td><td>${escHtml(s.type)}</td>
      <td>${escHtml(s.reportedFault || '')}${s.reportedFault && s.workDone ? '<br/>' : ''}${escHtml(s.workDone || '')}</td>
      <td>${escHtml(s.partsUsed || '-')}</td><td>${escHtml(s.mechanic || '-')}</td><td>${escHtml(s.conditionAfter || '-')}</td>
      <td>${escHtml(s.followUp || '-')}</td><td>${escHtml(s.nextServiceDate || '-')}</td></tr>`).join('');
  const o = openBikeDialog(`Bike ${escHtml(b.bikeId)}`, `
    ${b.bikePhotoUrl ? `<p style="margin:0 0 8px;"><img src="${b.bikePhotoUrl}" alt="Bike ${escHtml(b.bikeId)}" style="max-width:100%;width:360px;border-radius:8px;border:1px solid #ddd;" /></p>` : ''}
    ${isManager ? `<div class="small" style="margin-bottom:8px;"><label class="btn secondary" style="display:inline-block;cursor:pointer;">${b.bikePhotoUrl ? 'Change photo' : 'Add photo of this bike'}<input type="file" id="bikePhotoFile" accept="image/*" style="display:none;" /></label>
      <label style="margin-left:8px;"><input type="checkbox" id="bikePhotoSame" /> Use for all bikes of the same model and colour</label> <span id="bikePhotoMsg"></span></div>` : ''}
    <div style="font-size:14px;line-height:1.6;">
      <div><strong>${escHtml([b.brand, b.model, b.size, b.colour].filter(Boolean).join(' ') || b.description || '-')}</strong></div>
      <div>Serial: ${escHtml(b.serialNumber || '-')} | Location: ${escHtml(b.location || '-')} | Owner: ${escHtml(b.owner || '-')} | Status: ${escHtml(b.status || '-')}</div>
      <div>Last service: ${escHtml(b.lastServiceDate || 'none')} | Next due: ${dueBadge(b)}</div>
      ${b.notes ? `<div>Notes: ${escHtml(b.notes)}</div>` : ''}
      ${b.damages ? `<div>Damages / condition: ${escHtml(b.damages)}</div>` : ''}
    </div>
    ${(b.components && b.components.length) || b.photoUrl ? `<details style="margin:10px 0;"><summary style="cursor:pointer;font-weight:600;">Bike card (components${b.photoUrl ? ' and signed card' : ''})</summary>
      ${b.components && b.components.length ? `<table style="font-size:13px;margin-top:6px;"><thead><tr><th>Component</th><th>Detail</th><th>Spec</th></tr></thead><tbody>${b.components.map((c) => `<tr><td>${escHtml(c.part)}</td><td>${escHtml(c.detail || '')}</td><td>${escHtml(c.spec || '')}</td></tr>`).join('')}</tbody></table>` : ''}
      ${b.photoUrl ? `<p style="margin:8px 0;"><a href="${b.photoUrl}" target="_blank" rel="noopener"><img src="${b.photoUrl}" alt="Signed bike card" style="max-width:100%;width:420px;border:1px solid #ddd;border-radius:6px;" /></a><br/><span class="small">Signed bike card (tap to enlarge)</span></p>` : ''}
    </details>` : ''}
    <div style="margin:10px 0;display:flex;gap:8px;"><button class="btn" id="logServiceBtn">Log a service</button>${isManager ? '<button class="btn secondary" id="editBikeBtn">Edit details</button>' : ''}</div>
    ${isManager && /^on loan/i.test(b.status || '') ? `<p style="margin:10px 0 0;"><button class="btn danger" id="clearLoanBtn">Clear "${escHtml(b.status)}" (not borrowed)</button></p>` : ''}
    <h4 style="margin:10px 0 6px;">Staff use (who borrowed this bike)</h4>
    ${(b.loans || []).length ? `<table style="font-size:13px;"><thead><tr><th>Who</th><th>Borrowed</th><th>Expected back</th><th>Returned</th><th>Status</th></tr></thead><tbody>${b.loans.map((l) => `<tr><td>${escHtml(l.who)}</td><td>${l.borrowedAt ? new Date(l.borrowedAt).toLocaleDateString('en-GB') : '-'}</td><td>${escHtml(l.expectedReturn || '-')}</td><td>${l.returnedAt ? new Date(l.returnedAt).toLocaleDateString('en-GB') : '-'}</td><td>${escHtml(l.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="small">Not borrowed yet.</p>'}
    <h4 style="margin:10px 0 6px;">Service history</h4>
    ${rows ? `<table style="font-size:13px;"><thead><tr><th>Date</th><th>Type</th><th>Fault / work done</th><th>Parts</th><th>Mechanic</th><th>Condition</th><th>Follow-up</th><th>Next due</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="small">No services logged yet.</p>'}
  `, null);
  const cl = o.querySelector('#clearLoanBtn');
  if (cl) cl.addEventListener('click', async () => {
    if (!confirm('Clear the loan status for this bike? Use this when the staff member did not actually take it. The bike becomes Available and the open request is closed as "Did not proceed".')) return;
    try { await api('/api/bikes/' + encodeURIComponent(b.bikeId) + '/clear-loan', { method: 'POST', headers: adminHeaders(), body: '{}' }); o.remove(); await loadBikes(); } catch (e) { alert(e.message); }
  });
  const pf = o.querySelector('#bikePhotoFile');
  if (pf) pf.addEventListener('change', async () => {
    const msg = o.querySelector('#bikePhotoMsg'); const f = pf.files[0]; if (!f) return;
    msg.textContent = 'Uploading...';
    try {
      const photoDataUrl = await resizeImageToDataUrl(f, 900);
      const res = await api('/api/bikes/' + encodeURIComponent(b.bikeId) + '/photo', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ photoDataUrl, sameModel: o.querySelector('#bikePhotoSame').checked }) });
      o.remove(); await loadBikes(); openBikeModal(b.bikeId);
    } catch (e) { msg.textContent = e.message; }
  });
  o.querySelector('#logServiceBtn').addEventListener('click', () => { o.remove(); openServiceModal(b); });
  const eb = o.querySelector('#editBikeBtn');
  if (eb) eb.addEventListener('click', () => { o.remove(); openAddBikeModal(b); });
}

function openServiceModal(b) {
  const today = new Date().toISOString().slice(0, 10);
  openBikeDialog(`Log a service - bike ${escHtml(b.bikeId)}`, `
    <div class="form-grid">
      <div class="field"><label>Service date</label><input id="svDate" type="date" value="${today}" /></div>
      <div class="field"><label>Type of service</label><select id="svType">${SERVICE_TYPE_OPTIONS.map((x) => `<option>${x}</option>`).join('')}</select></div>
    </div>
    <div class="field"><label>Reported fault (if any)</label><input id="svFault" /></div>
    <div class="field"><label>Work done</label><textarea id="svWork" rows="3" placeholder="e.g. Wash, gear indexing, brake adjustment, tyre pressure"></textarea></div>
    <div class="form-grid">
      <div class="field"><label>Parts used</label><input id="svParts" /></div>
      <div class="field"><label>Mechanic / service provider</label><input id="svMech" placeholder="e.g. Wolfi's" /></div>
      <div class="field"><label>Condition after service</label><select id="svCond"><option>Good</option><option>Fair</option><option>Needs follow-up</option><option>Out of service</option></select></div>
      <div class="field"><label>Next service date</label><input id="svNext" type="date" /></div>
    </div>
    <div class="field"><label>Follow-up action (if any)</label><input id="svFollow" /></div>
    <p class="small">Leave the next service date empty and it is set automatically: Basic service +1 month, Full service +12 months (as in the SOP).</p>
  `, 'Save service', async (o) => {
    await api('/api/bikes/' + encodeURIComponent(b.bikeId) + '/services', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({
      date: val(o, 'svDate'), type: val(o, 'svType'), reportedFault: val(o, 'svFault'), workDone: val(o, 'svWork'), partsUsed: val(o, 'svParts'),
      mechanic: val(o, 'svMech'), conditionAfter: val(o, 'svCond'), nextServiceDate: val(o, 'svNext'), followUp: val(o, 'svFollow')
    }) });
  });
}

// ---- CSV import (bike details and past services) ----
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  if (clean.length < 2) return [];
  const head = clean[0].map((h) => h.trim());
  return clean.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}
document.getElementById('importBikesBtn').addEventListener('click', () => {
  const o = openBikeDialog('Import bikes and service history from CSV', `
    <p class="small">One row per bike, or one row per service (repeat the tag number). Recognised columns include: Tag number, Brand, Model, Size, Colour, Serial number, Location, Service date, Service type, Work done, Parts used, Mechanic, Condition after service, Follow-up, Next service date. Running it again does not create duplicates.</p>
    <input type="file" id="bikeCsvFile" accept=".csv,text/csv" />
    <p style="margin-top:8px;"><button class="btn secondary" id="bikeTemplateBtn" type="button">Download a blank template</button></p>
    <div id="bikeImportResult" class="small"></div>
  `, 'Import', async (ov) => {
    const f = ov.querySelector('#bikeCsvFile').files[0];
    if (!f) throw new Error('Choose a CSV file first.');
    const rows = parseCsv(await f.text());
    if (!rows.length) throw new Error('No rows found in that file.');
    const r = await api('/api/bikes/import', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ rows }) });
    alert(`Imported: ${r.bikesAdded} new bikes, ${r.bikesUpdated} updated, ${r.servicesAdded} services added${r.skipped ? ', ' + r.skipped + ' rows skipped (no tag number)' : ''}.`);
  });
  o.querySelector('#bikeTemplateBtn').addEventListener('click', () => {
    const csv = 'Tag number,Brand,Model,Size,Colour,Serial number,Location,Service date,Service type,Work done,Parts used,Mechanic,Condition after service,Follow-up,Next service date\n';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'bike-register-template.csv';
    a.click();
  });
});

// ---------- REPORTS ----------
// ---------- REPORTS + SHEETS ----------
const thisMonth = new Date().toISOString().slice(0, 7);
document.getElementById('reportMonth').value = thisMonth;
document.getElementById('countMonth').value = thisMonth;
(function fillQuarters() {
  const sel = document.getElementById('auditQuarter');
  const now = new Date(); let y = now.getUTCFullYear(); let q = Math.floor(now.getUTCMonth() / 3) + 1;
  for (let i = 0; i < 8; i++) { sel.insertAdjacentHTML('beforeend', `<option value="${y}-Q${q}">Q${q} ${y}</option>`); q--; if (q === 0) { q = 4; y--; } }
})();
async function downloadFile(url, fallbackName) {
  const msg = document.getElementById('reportMsg');
  msg.textContent = 'Preparing file...';
  try {
    const res = await fetch(url, { headers: adminHeaders() });
    if (!res.ok) throw new Error('Could not create the file');
    const blob = await res.blob();
    const cd = res.headers.get('Content-Disposition') || '';
    const name = (/filename="?([^";]+)"?/.exec(cd) || [])[1] || fallbackName;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    msg.textContent = 'Downloaded ' + name;
  } catch (e) { msg.textContent = 'Error: ' + e.message; }
}
const repMonth = () => document.getElementById('reportMonth').value || thisMonth;
document.getElementById('reportPdfBtn').addEventListener('click', () => downloadFile('/api/reports/pdf?month=' + repMonth(), 'Container-Report.pdf'));
document.getElementById('reportXlsBtn').addEventListener('click', () => downloadFile('/api/reports/excel?month=' + repMonth(), 'Container-Report.xlsx'));
document.getElementById('countSheetBtn').addEventListener('click', () => downloadFile('/api/sheets/monthly-count?month=' + (document.getElementById('countMonth').value || thisMonth), 'Monthly-Count-Sheet.xlsx'));
document.getElementById('auditSheetBtn').addEventListener('click', () => downloadFile('/api/sheets/quarterly-audit?quarter=' + document.getElementById('auditQuarter').value, 'Quarterly-Audit-Sheet.xlsx'));
document.getElementById('sendReportBtn').addEventListener('click', async () => {
  const msg = document.getElementById('reportMsg');
  msg.textContent = 'Sending...';
  try {
    await api('/api/reports/send-now', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ month: repMonth() }) });
    msg.textContent = 'Report emailed to the Custodian.';
  } catch (e) { msg.textContent = 'Error: ' + e.message; }
});
function repTable(cols, rows) {
  return `<table><thead><tr>${cols.map((c) => `<th class="${c.n ? 'num' : ''}">${c.h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td class="${cols[i].n ? 'num' : ''}">${v == null ? '' : v}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
document.getElementById('generateReportBtn').addEventListener('click', async () => {
  const msg = document.getElementById('reportMsg');
  msg.textContent = 'Building report...';
  try {
    const { data: d } = await api('/api/reports/generate?month=' + repMonth(), { headers: adminHeaders() });
    msg.textContent = '';
    const T = d.totals;
    const net = T.closing - T.opening;
    const kp = (l, v, c, sub) => `<div class="kpi ${c || ''}"><div class="k">${l}</div><div class="v">${v}</div><div class="s">${sub || ''}</div></div>`;
    const stockCols = [{ h: 'Name' }, { h: 'Lines', n: 1 }, { h: 'Opening', n: 1 }, { h: 'In', n: 1 }, { h: 'Out', n: 1 }, { h: 'Closing', n: 1 }];
    const detail = (groups, who) => groups.map((g) => `<details class="rep-owner"><summary>${escHtml(g.name)} <span class="m">${g.skus} lines | opening ${g.opening} | in ${g.inQty} | out ${g.outQty} | <strong>closing ${g.closing}</strong></span></summary><div class="tbl">${repTable(
      [{ h: 'Item ID' }, { h: 'Description' }, { h: who }, { h: 'Size / colour' }, { h: 'Open', n: 1 }, { h: 'In', n: 1 }, { h: 'Out', n: 1 }, { h: 'Close', n: 1 }],
      g.items.map((i) => [i.itemId, escHtml(i.description), escHtml(who === 'Category' ? i.category : i.owner), escHtml([i.size, i.colour].filter(Boolean).join(' / ')), i.opening, i.inQty, i.outQty, `<strong>${i.closing}</strong>`]))}</div></details>`).join('');
    document.getElementById('reportView').innerHTML = `
      <div class="rep-hero"><h2>Container Report - ${escHtml(d.period.label)}</h2><div class="s">WSE Container Management System | Aurora Vision Group</div></div>
      <div class="kpi-grid">${kp('Units at month end', T.closing.toLocaleString(), '', `${net >= 0 ? '+' : ''}${net} vs start`)}${kp('Received', T.inQty, 'good')}${kp('Issued', T.outQty, 'warn')}${kp('Requests', T.requests, '', `${T.requestsCompleted} completed, ${T.requestsRejected} rejected`)}${kp('Open now', T.openNow, T.openNow ? 'warn' : 'good')}${kp('Low stock', T.lowStock, T.lowStock ? 'bad' : 'good')}</div>
      <p class="rep-sum" style="margin-top:14px;">Stock moved from <strong>${T.opening}</strong> to <strong>${T.closing}</strong> units: ${T.inQty} received, ${T.outQty} issued. ${T.requests} request${T.requests === 1 ? '' : 's'} received, ${T.requestsCompleted} completed. ${T.doorEntries} container entries logged.</p>
      <h3 class="rep-sec">1. Stock by owner</h3>${repTable(stockCols, d.byOwner.map((g) => [escHtml(g.name), g.skus, g.opening, g.inQty, g.outQty, `<strong>${g.closing}</strong>`]))}
      <h3 class="rep-sec">2. Stock by category</h3>${repTable(stockCols, d.byCategory.map((g) => [escHtml(g.name), g.skus, g.opening, g.inQty, g.outQty, `<strong>${g.closing}</strong>`]))}
      <h3 class="rep-sec">3. Requests this month</h3>${d.byType.length ? repTable([{ h: 'Type' }, { h: 'Received', n: 1 }, { h: 'Completed', n: 1 }, { h: 'Open', n: 1 }, { h: 'Rejected', n: 1 }], d.byType.map((t) => [escHtml(t.type), t.total, t.done, t.open, t.rejected])) : '<p class="small">No requests this month.</p>'}
      <h3 class="rep-sec">4. Low stock</h3>${d.lowStock.length ? repTable([{ h: 'Item' }, { h: 'Owner' }, { h: 'Stock', n: 1 }, { h: 'Reorder at', n: 1 }], d.lowStock.map((i) => [`${i.itemId} - ${escHtml(i.description)}`, escHtml(i.owner), `<span class="neg"><strong>${i.current}</strong></span>`, i.reorderLevel])) : '<p class="small">None. All items are above their reorder level.</p>'}
      <h3 class="rep-sec">5. Bikes</h3><p class="small">${d.bikes.total} registered | ${d.bikes.overdue} service overdue | ${d.bikes.soon} due within 14 days</p>
      ${repTable([{ h: 'Tag' }, { h: 'Bike' }, { h: 'Last service' }, { h: 'Next due' }, { h: 'Status' }], d.bikes.list.map((b) => [b.tag, escHtml(b.name), b.lastService || '-', b.next || '-', b.state === 'overdue' ? '<span class="badge-over">OVERDUE</span>' : b.state === 'soon' ? 'Due soon' : b.state === 'ok' ? 'OK' : '-']))}
      <h3 class="rep-sec">6. Container access</h3>${d.doorByPerson.length ? repTable([{ h: 'Key holder' }, { h: 'Entries logged', n: 1 }], d.doorByPerson.map(([n, c]) => [escHtml(n), c])) : '<p class="small">No entries logged this month.</p>'}
      <h3 class="rep-sec">7. Itemized stock by owner <span class="small">(tap an owner to open)</span></h3>${detail(d.byOwner, 'Category')}
      <h3 class="rep-sec">8. Itemized stock by category</h3>${detail(d.byCategory, 'Owner')}
      <h3 class="rep-sec">9. Stock movements this month</h3>${d.moveList.length ? repTable([{ h: 'Date' }, { h: 'Item' }, { h: 'Owner' }, { h: 'Type' }, { h: 'Qty', n: 1 }, { h: 'Request' }], d.moveList.map((m) => [new Date(m.date).toLocaleDateString('en-GB'), `${m.itemId} - ${escHtml(m.description)}`, escHtml(m.owner), escHtml(m.type), `<span class="${m.qty < 0 ? 'neg' : 'pos'}">${m.qty > 0 ? '+' : ''}${m.qty}</span>`, m.requestId])) : '<p class="small">No stock movements this month.</p>'}`;
  } catch (e) { msg.textContent = 'Error: ' + e.message; }
});

// ---------- EMAIL CHECK ----------
document.getElementById('testEmailBtn').addEventListener('click', async () => {
  const out = document.getElementById('testEmailResult');
  out.textContent = 'Sending...';
  try {
    const r = await api('/api/admin/test-email', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ to: document.getElementById('testEmailTo').value }) });
    out.innerHTML = `<div><strong>Sending method in use:</strong> ${escHtml(r.mode)}</div>
      <div><strong>EMAIL_WEBHOOK_URL:</strong> ${r.settings.EMAIL_WEBHOOK_URL} | <strong>EMAIL_WEBHOOK_SECRET:</strong> ${r.settings.EMAIL_WEBHOOK_SECRET}</div>
      <div><strong>Result:</strong> ${r.delivered ? '<span class="pos">Sent. Check the inbox and the spam folder.</span>' : '<span class="neg">NOT sent.</span>'}</div>
      ${r.error ? `<div style="background:#fff1f0;padding:8px;border-radius:6px;margin-top:6px;">${escHtml(r.error)}</div>` : ''}`;
  } catch (e) { out.innerHTML = `<span class="neg">${escHtml(e.message)}</span>`; }
});

async function loadEmailLog() {
  try {
    const r = await api('/api/admin/email-log', { headers: adminHeaders() });
    document.getElementById('emailLogNote').textContent = 'Sending method: ' + r.mode + '. The list is kept since the last restart of the service.';
    document.getElementById('emailLogBody').innerHTML = r.log.map((e) => `<tr><td>${new Date(e.at).toLocaleString('en-GB')}</td><td>${escHtml(e.to)}</td><td>${escHtml(e.subject)}</td><td>${e.delivered ? '<span class="pos">Sent</span>' : `<span class="neg"><strong>Failed</strong></span><br/><span class="small">${escHtml(e.error || '')}</span>`}</td></tr>`).join('') || '<tr><td colspan="4">No emails sent since the last restart.</td></tr>';
  } catch (e) { document.getElementById('emailLogNote').textContent = 'Error: ' + e.message; }
}
document.getElementById('emailLogBtn').addEventListener('click', loadEmailLog);
document.getElementById('emailRetryBtn').addEventListener('click', async () => {
  try { const r = await api('/api/admin/email-retry', { method: 'POST', headers: adminHeaders() }); alert(`Resent: ${r.sent} sent, ${r.failed} still failing.`); loadEmailLog(); } catch (e) { alert(e.message); }
});

// ---------- ITEM NAME SEARCH (any "Item ID" box) ----------
// Type part of a name (e.g. "bibshort black") and pick the item; the Item ID
// is filled in for you. Typing an Item ID directly still works as before.
const ITEM_PICKER_SELECTOR = '.borrow-itemid, .line-itemid, #fOriginalItemId, #fReplacementItemId, #fItemId, #exReturnedItemId, #exReplacementItemId, #mvItemId';
function loanScope(input) {
  const t = (document.getElementById('requestType') || {}).value || '';
  return input.classList.contains('borrow-itemid') && (!!input.dataset.loan || /Borrow Company Property/.test(t));
}
(function itemPicker() {
  let box = null; let timer = null; let seq = 0; let active = null;
  function close() { if (box) { box.remove(); box = null; } }
  function place(input) {
    const r = input.getBoundingClientRect();
    box.style.left = (r.left + window.scrollX) + 'px';
    box.style.top = (r.bottom + window.scrollY + 2) + 'px';
    box.style.width = Math.max(r.width, 320) + 'px';
  }
  function syncOther(input) {
    const row = input.closest && input.closest('.borrow-row');
    if (!row) return;
    const w = row.querySelector('.borrow-other');
    const on = input.value.trim().toUpperCase() === 'OTHER';
    w.style.display = on ? '' : 'none';
    if (on) { const f = row.querySelector('.borrow-otherdesc'); if (f) setTimeout(() => f.focus(), 50); }
  }
  function choose(input, it) {
    input.value = it.itemId;
    syncOther(input);
    if (input.classList.contains('borrow-itemid')) {
      const f = input.closest('.field');
      let note = f.querySelector('.borrow-chosen');
      if (!note) { note = document.createElement('div'); note.className = 'borrow-chosen small'; note.style.cssText = 'margin-top:4px;color:#16794a;font-weight:600;'; f.appendChild(note); }
      note.dataset.id = it.itemId;
      note.textContent = it.other ? '' : `Item ID ${it.itemId}: ${it.description}${it.size ? ' | ' + it.size : ''}${it.colour ? ' | ' + it.colour : ''}`;
    }
    const row = input.closest('.item-line-row');
    if (row) {
      const size = row.querySelector('.line-size'); const colour = row.querySelector('.line-colour');
      if (size && !size.value && it.size) size.value = it.size;
      if (colour && !colour.value && it.colour) colour.value = it.colour;
    }
    close();
    input.dispatchEvent(new Event('input', { bubbles: true })); // shows availability, same as typing the ID
  }
  document.addEventListener('input', (e) => {
    const input = e.target;
    if (!input.matches || !input.matches(ITEM_PICKER_SELECTOR) || (e.isTrusted === false && !e.fromFocus)) return;
    active = input;
    syncOther(input);
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2 && !loanScope(input)) { close(); return; }
    if (q.length === 1 && loanScope(input)) { close(); return; }
    timer = setTimeout(async () => {
      const mine = ++seq;
      let list = [];
      try { list = await api('/api/items/search?q=' + encodeURIComponent(q) + (loanScope(input) ? (q ? '&scope=borrow' : '&scope=loan') : input.id === 'mvItemId' ? '&scope=all' : '')); } catch (err) { list = []; }
      if (mine !== seq || active !== input) return;
      close();
      if (loanScope(input) && (!q || 'other'.startsWith(q.toLowerCase()) || 'other company property'.includes(q.toLowerCase()))) list = [{ itemId: 'OTHER', description: 'Other (company property not listed)', other: true }, ...list];
      if (!list.length) return;
      box = document.createElement('div');
      box.className = 'item-picker';
      box.innerHTML = list.map((it, n) => it.other ? `<div class="item-pick" data-n="${n}"><span class="ph"></span><span class="t"><strong>${escHtml(it.description)}</strong><br/><span class="small">Event equipment, tents, tables, etc. - you will describe it next</span></span></div>` : `<div class="item-pick" data-n="${n}">${it.photo ? `<img src="${it.photo}" alt="" />` : '<span class="ph"></span>'}<span class="t"><strong>${escHtml(it.description)}</strong><br/><span class="small"><b>${escHtml(it.itemId)}</b>${it.size ? ' | ' + escHtml(it.size) : ''}${it.colour ? ' | ' + escHtml(it.colour) : ''}${it.owner ? ' | ' + escHtml(it.owner) : ''}</span></span><span class="st ${it.stock > 0 ? 'ok' : 'low'}">${it.stock > 0 ? it.stock + ' in stock' : 'out of stock'}</span></div>`).join('');
      document.body.appendChild(box);
      place(input);
      box.addEventListener('mousedown', (ev) => {
        const row = ev.target.closest('.item-pick');
        if (!row) return;
        ev.preventDefault();
        choose(input, list[Number(row.dataset.n)]);
      });
    }, 220);
  });
  document.addEventListener('focusin', (e) => {
    const input = e.target;
    if (input.matches && input.matches(ITEM_PICKER_SELECTOR) && loanScope(input) && !input.value.trim()) { const ev = new Event('input', { bubbles: true }); ev.fromFocus = true; input.dispatchEvent(ev); }
  });
  document.addEventListener('focusout', (e) => { if (e.target.matches && e.target.matches(ITEM_PICKER_SELECTOR)) setTimeout(close, 150); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  window.addEventListener('scroll', () => { if (box && active) place(active); }, true);
})();

// ---------- INITIAL LOAD ----------
// Everyone lands on the Request Portal tab (see index.html markup); Dashboard/etc.
// only load once a manager tab is actually opened via switchTab().
loadStandardCategories();
restoreManagerSession().then(() => {
  if (!isManager) loadCatalog();
});


// ---- Container Door Log (manager) ----
let doorData = { entries: [], inside: [], bikesOut: [], keyHolders: [] };
const dubai = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
async function loadDoor() {
  try { doorData = await api('/api/door/log', { headers: adminHeaders() }); } catch (e) { doorData = { entries: [], inside: [], bikesOut: [], keyHolders: [] }; }
  renderDoor();
}
function renderDoor() {
  const q = (document.getElementById('doorSearch').value || '').toLowerCase();
  const list = doorData.entries.filter((e) => !q || [e.name, e.purpose, e.note, e.direction].join(' ').toLowerCase().includes(q));
  document.getElementById('doorSummary').textContent = `${doorData.entries.length} log ins`;
  document.getElementById('doorEmpty').style.display = doorData.entries.length ? 'none' : 'block';
  document.getElementById('doorBody').innerHTML = list.slice(0, 300).map((e) => `<tr>
    <td>${dubai(e.at)}</td><td>${escHtml(e.name)}</td><td><strong>${e.direction === 'Out' ? 'Out' : 'Log In'}</strong></td>
    <td>${escHtml(e.purpose || '-')}</td><td>${escHtml(e.note || '')}</td><td>${e.photo ? `<a href="/data/photos/${encodeURIComponent(e.photo)}" target="_blank"><img src="/data/photos/${encodeURIComponent(e.photo)}" style="height:44px;border-radius:4px;" /></a>` : ''}</td></tr>`).join('');
}
document.getElementById('doorSearch').addEventListener('input', renderDoor);
document.getElementById('doorQrBtn').addEventListener('click', () => {
  openBikeDialog('Door QR code', `<div style="text-align:center;"><img src="/api/door/qr.png" alt="QR" style="width:300px;max-width:100%;"/>
    <p><strong>Scan to log In / Out of the container</strong></p><p class="small">Key holders only</p></div>
    <button class="btn" onclick="const w=window.open('');w.document.write('<div style=&quot;text-align:center;font-family:sans-serif;margin-top:40px&quot;><h1>Container Door Log</h1><img src=&quot;/api/door/qr.png&quot; style=&quot;width:520px&quot;/><h2>Scan to log IN / OUT</h2><p>Key holders only</p></div>');w.document.close();setTimeout(()=>w.print(),600);">Print</button>`, null);
});
document.getElementById('doorKeyBtn').addEventListener('click', () => {
  const rows = doorData.keyHolders.map((k) => `<tr><td>${escHtml(k.name)}</td><td>${k.source === 'waiver' ? 'Key Holder Waiver' : k.source === 'manual' ? 'Added by manager' : 'Original list'}</td>
    <td>${k.active === false ? 'Removed' : 'Active'}</td><td><button class="btn secondary" data-kh="${escHtml(k.keyHolderId)}" data-active="${k.active === false ? '1' : '0'}">${k.active === false ? 'Re-activate' : 'Remove'}</button></td></tr>`).join('');
  const o = openBikeDialog('Key holders', `<p class="small">Only active key holders appear on the door log page. People are added automatically when their Key Holder Waiver is fully signed.</p>
    <table style="font-size:14px;"><thead><tr><th>Name</th><th>Source</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <div class="form-grid" style="margin-top:10px;"><div class="field"><label>Add a key holder</label><input id="khName" placeholder="Full name" /></div></div>`, 'Add key holder', async (ov) => {
    const name = val(ov, 'khName'); if (!name) throw new Error('Enter a name');
    await api('/api/door/keyholders', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ name }) });
  });
  o.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-kh]'); if (!b) return;
    await api('/api/door/keyholders/' + encodeURIComponent(b.dataset.kh) + '/active', { method: 'POST', headers: adminHeaders(), body: JSON.stringify({ active: b.dataset.active === '1' }) });
    o.remove(); await loadDoor(); document.getElementById('doorKeyBtn').click();
  });
});
