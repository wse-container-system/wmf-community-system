// server/db.js
// Storage layer with TWO interchangeable permanent back-ends:
//
//   1. DATABASE MODE  - set DATABASE_URL (e.g. a free Neon Postgres). Items,
//      movements, requests, signatures, photos and generated PDFs are stored in
//      the database, so they survive every restart and redeploy of the web
//      server. This is what to use on Render's free plan.
//   2. FILE MODE      - no DATABASE_URL. Everything is stored as JSON/files in
//      DATA_DIR (default ./data). Permanent on your own computer, or on a host
//      with a persistent disk (set DATA_DIR to the disk's mount path).
//
// Both modes: the bundled ./seed (the original Excel opening balances) is loaded
// ONCE, only into an empty store, and never again. Reads come from memory; every
// change is written to permanent storage (in database mode, the web response is
// held until the write has been confirmed - see flush()).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { classify, normalizeOwner } = require('./categories');

const APP_ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(APP_ROOT, 'data');
const SEED_DIR = path.join(APP_ROOT, 'seed');
const USE_PG = !!process.env.DATABASE_URL;

const ITEMS_FILE = path.join(DATA_DIR, 'items.json');
const MOVEMENTS_FILE = path.join(DATA_DIR, 'movements.json');
const REQUESTS_FILE = path.join(DATA_DIR, 'requests.json');
const BIKES_FILE = path.join(DATA_DIR, 'bikes.json');
const KEYHOLDERS_FILE = path.join(DATA_DIR, 'keyholders.json');
const DOORLOG_FILE = path.join(DATA_DIR, 'doorlog.json');
const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
const SIGNATURES_DIR = path.join(DATA_DIR, 'signatures');
const REPORTS_DIR = path.join(DATA_DIR, 'reports');
const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
const OUTBOX_DIR = path.join(DATA_DIR, 'outbox');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');

// Local working folders. In database mode these are only scratch space (the
// real copy of every file is in the database and is restored on demand).
for (const dir of [DATA_DIR, PHOTOS_DIR, SIGNATURES_DIR, REPORTS_DIR, EXPORTS_DIR, OUTBOX_DIR, BACKUPS_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// ---------- in-memory working copy (single source for reads) ----------
const cache = { items: [], movements: [], requests: [], bikes: [], keyholders: [], doorlog: [] };
const clone = (x) => (x === undefined || x === null ? x : JSON.parse(JSON.stringify(x)));
let ready = false;
let seededNow = false;
let lastWriteAt = null;

// ======================================================================
// FILE MODE persistence
// ======================================================================
function readJsonFile(file) {
  const raw = fs.readFileSync(file, 'utf8'); // a read failure must be loud, never "empty"
  return raw.trim() ? JSON.parse(raw) : [];
}

let lastBackupDay = null;
function backupFilesIfNewDay() {
  const day = new Date().toISOString().slice(0, 10);
  if (day === lastBackupDay) return;
  lastBackupDay = day;
  try {
    const dest = path.join(BACKUPS_DIR, day);
    if (fs.existsSync(dest)) return;
    fs.mkdirSync(dest, { recursive: true });
    for (const f of [ITEMS_FILE, MOVEMENTS_FILE, REQUESTS_FILE, BIKES_FILE, KEYHOLDERS_FILE, DOORLOG_FILE]) {
      if (fs.existsSync(f)) fs.copyFileSync(f, path.join(dest, path.basename(f)));
    }
    const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
    for (const d of fs.readdirSync(BACKUPS_DIR)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d).getTime() < cutoff) {
        fs.rmSync(path.join(BACKUPS_DIR, d), { recursive: true, force: true });
      }
    }
  } catch (e) {
    console.error('[storage] Backup failed (data is still saved):', e.message);
  }
}

function writeJsonFile(file, data) {
  backupFilesIfNewDay();
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file); // atomic: a crash can never leave a half-written file
  lastWriteAt = new Date().toISOString();
}

function initFileMode() {
  const hasLiveData = fs.existsSync(ITEMS_FILE) || fs.existsSync(MOVEMENTS_FILE);
  if (!hasLiveData) {
    for (const name of ['items.json', 'movements.json']) {
      const src = path.join(SEED_DIR, name);
      const dest = path.join(DATA_DIR, name);
      if (fs.existsSync(src) && !fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
        seededNow = true;
      }
    }
    if (seededNow) console.log(`[storage] First run: loaded opening inventory from seed/ into ${DATA_DIR}. This happens only once.`);
  }
  for (const [f, init] of [[ITEMS_FILE, []], [MOVEMENTS_FILE, []], [REQUESTS_FILE, []], [BIKES_FILE, []], [KEYHOLDERS_FILE, []], [DOORLOG_FILE, []]]) {
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(init, null, 2));
  }
  cache.items = readJsonFile(ITEMS_FILE);
  cache.movements = readJsonFile(MOVEMENTS_FILE);
  cache.requests = readJsonFile(REQUESTS_FILE);
  cache.bikes = readJsonFile(BIKES_FILE);
  cache.keyholders = readJsonFile(KEYHOLDERS_FILE);
  cache.doorlog = readJsonFile(DOORLOG_FILE);
}

// ======================================================================
// DATABASE MODE persistence (Postgres)
// ======================================================================
let pool = null;
const queue = [];
let draining = false;
let lastError = null;
let deadLetters = 0;
let flushWaiters = [];

const TABLES = {
  items: { table: 'items', idCol: 'item_id' },
  movements: { table: 'movements', idCol: 'movement_id' },
  requests: { table: 'requests', idCol: 'id' },
  bikes: { table: 'bikes', idCol: 'bike_id' },
  keyholders: { table: 'keyholders', idCol: 'keyholder_id' },
  doorlog: { table: 'doorlog', idCol: 'entry_id' }
};

function buildPool() {
  const { Pool } = require('pg');
  const raw = process.env.DATABASE_URL;
  const u = new URL(raw);
  const sslmode = u.searchParams.get('sslmode');
  u.searchParams.delete('sslmode');
  u.searchParams.delete('channel_binding');
  const isLocal = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  let ssl = { rejectUnauthorized: true };
  if (isLocal || sslmode === 'disable') ssl = false;
  else if (process.env.DATABASE_SSL_INSECURE === 'true') ssl = { rejectUnauthorized: false };
  const p = new Pool({
    connectionString: u.toString(),
    ssl,
    max: 3,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 15000
  });
  // Idle connections get closed by the provider (e.g. Neon scales to zero) - never crash on that.
  p.on('error', (e) => console.error('[storage] idle database connection dropped (will reconnect):', e.message));
  return p;
}

const jsonForDb = (data) => JSON.stringify(data).replace(/\\u0000/g, ''); // Postgres jsonb rejects NUL

async function runOp(op) {
  if (op.kind === 'upsert') {
    const t = TABLES[op.coll];
    await pool.query(
      `INSERT INTO ${t.table} (${t.idCol}, data) VALUES ($1, $2::jsonb)
       ON CONFLICT (${t.idCol}) DO UPDATE SET data = EXCLUDED.data`,
      [op.id, jsonForDb(op.data)]
    );
  } else if (op.kind === 'deleteIds') {
    const t = TABLES[op.coll];
    await pool.query(`DELETE FROM ${t.table} WHERE ${t.idCol} = ANY($1::text[])`, [op.ids]);
  } else if (op.kind === 'file') {
    await pool.query(
      `INSERT INTO files (name, mime, data) VALUES ($1, $2, $3)
       ON CONFLICT (name) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_at = now()`,
      [op.name, op.mime, op.buf]
    );
  } else if (op.kind === 'snapshot') {
    await pool.query(
      `INSERT INTO backups (day, items, movements, requests, bikes)
       SELECT current_date,
              (SELECT COALESCE(jsonb_agg(data ORDER BY seq), '[]'::jsonb) FROM items),
              (SELECT COALESCE(jsonb_agg(data ORDER BY seq), '[]'::jsonb) FROM movements),
              (SELECT COALESCE(jsonb_agg(data ORDER BY seq), '[]'::jsonb) FROM requests),
              (SELECT COALESCE(jsonb_agg(data ORDER BY seq), '[]'::jsonb) FROM bikes)
       ON CONFLICT (day) DO NOTHING`
    );
    await pool.query(`DELETE FROM backups WHERE day < current_date - 30`);
  }
}

// Network / server-availability problems are retried forever; data problems
// (bad value, constraint) can never succeed, so they are logged and skipped
// rather than blocking every later write behind them.
function isRetryable(e) {
  const c = e && e.code;
  if (!c) return true;
  if (typeof c === 'string' && c[0] === 'E') return true; // Node network errors: ECONNRESET, ETIMEDOUT, EPIPE...
  return /^(08|53|57|58|XX)/.test(String(c)); // PostgreSQL: connection / resources / shutdown / internal
}

async function drain() {
  if (draining) return;
  draining = true;
  let delay = 1000;
  while (queue.length) {
    const op = queue[0];
    try {
      await runOp(op);
      queue.shift();
      lastError = null;
      delay = 1000;
      lastWriteAt = new Date().toISOString();
    } catch (e) {
      if (!isRetryable(e)) {
        queue.shift();
        deadLetters++;
        lastError = { message: 'A record could not be stored: ' + e.message, at: new Date().toISOString() };
        console.error('[storage] DATABASE REJECTED A WRITE (skipped):', e.message, op.coll ? `${op.coll}:${op.id}` : op.name || op.kind);
        continue;
      }
      lastError = { message: e.message, at: new Date().toISOString() };
      console.error(`[storage] Database write failed - retrying in ${Math.round(delay / 1000)}s:`, e.message);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 30000);
    }
  }
  draining = false;
  const waiters = flushWaiters;
  flushWaiters = [];
  waiters.forEach((w) => w());
}

function enqueue(op) {
  queue.push(op);
  drain();
}

// Resolves once every queued write is confirmed by the database. The web layer
// calls this before answering, so the user never sees "success" for something
// that has not actually been stored.
function flush(timeoutMs = 15000) {
  if (!USE_PG || (queue.length === 0 && !draining)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let waiter;
    const timer = setTimeout(() => {
      flushWaiters = flushWaiters.filter((w) => w !== waiter);
      reject(new Error('The database did not confirm the save in time.'));
    }, timeoutMs);
    waiter = () => { clearTimeout(timer); resolve(); };
    flushWaiters.push(waiter);
  });
}

async function initPgMode() {
  pool = buildPool();
  let attempt = 0;
  for (;;) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (e) {
      attempt++;
      if (attempt >= 6) throw new Error('Cannot reach the database: ' + e.message);
      console.warn(`[storage] Database not reachable yet (attempt ${attempt}/6): ${e.message}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS items     (item_id     text PRIMARY KEY, seq bigserial, data jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS movements (movement_id text PRIMARY KEY, seq bigserial, data jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS requests  (id          text PRIMARY KEY, seq bigserial, data jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS bikes     (bike_id     text PRIMARY KEY, seq bigserial, data jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS keyholders (keyholder_id text PRIMARY KEY, seq bigserial, data jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS doorlog   (entry_id   text PRIMARY KEY, seq bigserial, data jsonb NOT NULL);
    CREATE TABLE IF NOT EXISTS files     (name text PRIMARY KEY, mime text, data bytea NOT NULL, updated_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS meta      (key text PRIMARY KEY, value jsonb);
    CREATE TABLE IF NOT EXISTS backups   (day date PRIMARY KEY, items jsonb, movements jsonb, requests jsonb);
    ALTER TABLE backups ADD COLUMN IF NOT EXISTS bikes jsonb;
  `);

  // One-time seeding. The 'seeded' flag means it can never run twice, even if
  // someone later empties the tables.
  const seededRow = await pool.query(`SELECT value FROM meta WHERE key = 'seeded'`);
  if (seededRow.rowCount === 0) {
    const counts = await pool.query(`SELECT (SELECT count(*) FROM items) AS i, (SELECT count(*) FROM movements) AS m`);
    const empty = Number(counts.rows[0].i) === 0 && Number(counts.rows[0].m) === 0;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (empty) {
        const sItems = JSON.parse(fs.readFileSync(path.join(SEED_DIR, 'items.json'), 'utf8'));
        const sMoves = JSON.parse(fs.readFileSync(path.join(SEED_DIR, 'movements.json'), 'utf8'));
        await client.query(
          `INSERT INTO items (item_id, data)
           SELECT x->>'itemId', x FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY t(x, n) ORDER BY n`,
          [jsonForDb(sItems)]
        );
        await client.query(
          `INSERT INTO movements (movement_id, data)
           SELECT x->>'movementId', x FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY t(x, n) ORDER BY n`,
          [jsonForDb(sMoves)]
        );
        seededNow = true;
      }
      await client.query(`INSERT INTO meta (key, value) VALUES ('seeded', $1::jsonb)`, [JSON.stringify({ at: new Date().toISOString(), loadedSeed: empty })]);
      await client.query('COMMIT');
      if (seededNow) console.log('[storage] First run: loaded opening inventory from seed/ into the database. This happens only once.');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  cache.items = (await pool.query('SELECT data FROM items ORDER BY seq')).rows.map((r) => r.data);
  cache.movements = (await pool.query('SELECT data FROM movements ORDER BY seq')).rows.map((r) => r.data);
  cache.requests = (await pool.query('SELECT data FROM requests ORDER BY seq')).rows.map((r) => r.data);
  cache.bikes = (await pool.query('SELECT data FROM bikes ORDER BY seq')).rows.map((r) => r.data);
  cache.keyholders = (await pool.query('SELECT data FROM keyholders ORDER BY seq')).rows.map((r) => r.data);
  cache.doorlog = (await pool.query('SELECT data FROM doorlog ORDER BY seq')).rows.map((r) => r.data);
}

let lastSnapshotDay = null;
function snapshotIfNewDay() {
  const day = new Date().toISOString().slice(0, 10);
  if (day === lastSnapshotDay) return;
  lastSnapshotDay = day;
  enqueue({ kind: 'snapshot' });
}

// ======================================================================
// Shared persistence entry points
// ======================================================================
function persist(coll, record) {
  if (USE_PG) {
    snapshotIfNewDay();
    const idField = { items: 'itemId', movements: 'movementId', requests: 'id', bikes: 'bikeId', keyholders: 'keyHolderId', doorlog: 'entryId' }[coll];
    enqueue({ kind: 'upsert', coll, id: record[idField], data: clone(record) });
  } else {
    writeJsonFile({ items: ITEMS_FILE, movements: MOVEMENTS_FILE, requests: REQUESTS_FILE, bikes: BIKES_FILE, keyholders: KEYHOLDERS_FILE, doorlog: DOORLOG_FILE }[coll], cache[coll]);
  }
}

// ---------- ITEMS ----------
function getItems() {
  return clone(cache.items);
}
function getItem(itemId) {
  return clone(cache.items.find((i) => i.itemId === itemId));
}
function addItem(item) {
  const clean = { ...item };
  Object.assign(clean, classify(clean.category, clean.subCategory, clean.itemId));
  clean.owner = normalizeOwner(clean.owner);
  cache.items.push(clean);
  persist('items', clean);
  return clone(clean);
}
function setItemFields(itemId, fields) {
  const it = cache.items.find((i) => i.itemId === itemId);
  if (!it) return null;
  Object.assign(it, fields);
  persist('items', it);
  return clone(it);
}
function photoPathFor(itemId) {
  return path.join(PHOTOS_DIR, `${itemId}.jpg`);
}
function savePhoto(itemId, base64Data) {
  const matches = base64Data.match(/^data:(image\/\w+);base64,(.+)$/);
  if (!matches) throw new Error('Invalid image data');
  const buffer = Buffer.from(matches[2], 'base64');
  const filePath = photoPathFor(itemId);
  fs.writeFileSync(filePath, buffer);
  persistFile(filePath, 'image/jpeg');
  const it = cache.items.find((i) => i.itemId === itemId);
  if (it) { it.photoFileName = `${itemId}.jpg`; it.photoVersion = Date.now(); persist('items', it); }
  return `/data/photos/${encodeURIComponent(itemId)}.jpg?v=${it ? it.photoVersion : Date.now()}`;
}

// ---------- MOVEMENTS ----------
// Movement Log = permanent history. Each row records the quantity BEFORE and
// AFTER, so it always explains how the current stock position was reached.
// Current stock (Master Inventory position) = sum of all movements for the item.
function getMovements() {
  return clone(cache.movements);
}
function stockOf(itemId) {
  let stock = 0;
  for (const m of cache.movements) if (m.itemId === itemId) stock += Number(m.quantityChange) || 0;
  return stock;
}
function addMovement(movement) {
  const previousQty = stockOf(movement.itemId);
  const change = Number(movement.quantityChange) || 0;
  const record = {
    movementId: 'MV-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex'),
    date: new Date().toISOString(),
    ...movement,
    previousQty,
    newQty: previousQty + change
  };
  cache.movements.push(record);
  persist('movements', record);
  return clone(record);
}
function currentStock(itemId) {
  return stockOf(itemId);
}
function lastMovementDate(itemId) {
  let latest = null;
  for (const m of cache.movements) {
    if (m.itemId === itemId && (!latest || new Date(m.date) > new Date(latest))) latest = m.date;
  }
  return latest;
}

// ---------- REQUESTS ----------
function getRequests() {
  return clone(cache.requests);
}
function getRequest(id) {
  return clone(cache.requests.find((r) => r.id === id));
}
function getRequestByToken(token) {
  return clone(cache.requests.find((r) => r.approvalToken === token));
}
function getRequestByChrisToken(token) {
  return clone(cache.requests.find((r) => r.chrisToken === token));
}
function getRequestByBorrowToken(token) {
  return clone(cache.requests.find((r) => r.borrowReturnToken === token));
}
function generateApprovalToken() {
  return crypto.randomBytes(20).toString('hex');
}
// Request numbers always go up: never based on how many requests exist (deleting one must not make the next number repeat).
let lastRequestSeq = 10000;
function nextRequestId() {
  for (const r of cache.requests) {
    const n = Number(String(r.id || '').replace(/^REQ-/, ''));
    if (n > lastRequestSeq) lastRequestSeq = n;
  }
  lastRequestSeq += 1;
  return 'REQ-' + lastRequestSeq;
}
function addRequest(fields) {
  const id = nextRequestId();
  const record = {
    id,
    createdAt: new Date().toISOString(),
    status: 'Submitted',
    approvalToken: generateApprovalToken(),
    chrisToken: generateApprovalToken(),
    borrowReturnToken: generateApprovalToken(),
    requesterSignatureDataUrl: null,
    requesterSignedAt: null,
    approverName: null,
    approverSignatureDataUrl: null,
    approverSignedAt: null,
    approverDecision: null,
    chrisName: null,
    chrisSignatureDataUrl: null,
    chrisSignedAt: null,
    chrisDecision: null,
    managerSignatureDataUrl: null,
    managerSignedAt: null,
    waiverSignatureDataUrl: null,
    waiverPdfPath: null,
    fulfilledItemIndexes: [],
    maintenanceStatus: null,
    maintenanceReportPath: null,
    borrowReturnReportedAt: null,
    borrowReturnConfirmedAt: null,
    irfPdfPath: null,
    ...fields
  };
  cache.requests.push(record);
  persist('requests', record);
  return clone(record);
}
function updateRequest(id, updates) {
  const idx = cache.requests.findIndex((r) => r.id === id);
  if (idx === -1) return null;
  cache.requests[idx] = { ...cache.requests[idx], ...clone(updates), updatedAt: new Date().toISOString() };
  persist('requests', cache.requests[idx]);
  return clone(cache.requests[idx]);
}
// Removes ALL requests (used to clear test data before go-live). Optionally
// also removes the stock movements those requests created, so stock goes back
// to what it was. Opening balances and manually added movements are kept.
function clearRequests(reverseStock) {
  const ids = cache.requests.map((r) => r.id);
  const idSet = new Set(ids);
  const moveIds = reverseStock ? cache.movements.filter((m) => m.requestId && idSet.has(m.requestId)).map((m) => m.movementId) : [];
  const moveSet = new Set(moveIds);
  if (USE_PG) {
    snapshotIfNewDay();
    if (ids.length) enqueue({ kind: 'deleteIds', coll: 'requests', ids });
    if (moveIds.length) enqueue({ kind: 'deleteIds', coll: 'movements', ids: moveIds });
  }
  cache.requests = [];
  if (moveIds.length) cache.movements = cache.movements.filter((m) => !moveSet.has(m.movementId));
  if (!USE_PG) {
    writeJsonFile(REQUESTS_FILE, cache.requests);
    if (moveIds.length) writeJsonFile(MOVEMENTS_FILE, cache.movements);
  }
  return { requestsRemoved: ids.length, movementsRemoved: moveIds.length };
}
// Removes ONE request (a test order, for example). Optionally also removes
// the stock movements that request created so stock goes back to normal.
// Points a request's stock movements at a different item (used when the custodian corrects which bike was lent).
function reassignRequestMovements(requestId, fromItemId, toItemId) {
  let n = 0;
  for (const m of cache.movements) {
    if (m.requestId === requestId && m.itemId === fromItemId) { m.itemId = toItemId; persist('movements', m); n++; }
  }
  return n;
}
// Relabels a request's movements (e.g. 'Borrowed' -> 'Full Pull Out') so the Movement Log reads correctly. Quantities are never touched.
function retagRequestMovements(requestId, fromType, toType) {
  let n = 0;
  for (const m of cache.movements) {
    if (m.requestId === requestId && m.type === fromType) { m.type = toType; persist('movements', m); n++; }
  }
  return n;
}
function linkedMovementIds(id) {
  return cache.movements.filter((m) => m.requestId === id).map((m) => m.movementId);
}
function deleteRequest(id, reverseStock) {
  const idx = cache.requests.findIndex((r) => r.id === id);
  if (idx === -1) return null;
  const moveIds = reverseStock ? linkedMovementIds(id) : [];
  if (USE_PG) {
    snapshotIfNewDay();
    enqueue({ kind: 'deleteIds', coll: 'requests', ids: [id] });
    if (moveIds.length) enqueue({ kind: 'deleteIds', coll: 'movements', ids: moveIds });
  }
  cache.requests.splice(idx, 1);
  if (moveIds.length) { const set = new Set(moveIds); cache.movements = cache.movements.filter((m) => !set.has(m.movementId)); }
  if (!USE_PG) {
    writeJsonFile(REQUESTS_FILE, cache.requests);
    if (moveIds.length) writeJsonFile(MOVEMENTS_FILE, cache.movements);
  }
  return { movementsRemoved: moveIds.length };
}
function previewClearRequests() {
  const idSet = new Set(cache.requests.map((r) => r.id));
  return { requests: idSet.size, linkedMovements: cache.movements.filter((m) => m.requestId && idSet.has(m.requestId)).length };
}

// ---------- BIKE REGISTER + SERVICE LOG ----------
// One record per bicycle (bikeId = its tag number). The full service history
// lives inside the bike's record, so the history can never be separated from it.
function getBikes() {
  return clone(cache.bikes);
}
function getBike(bikeId) {
  return clone(cache.bikes.find((b) => b.bikeId === bikeId));
}
function upsertBike(fields) {
  const id = String(fields.bikeId || '').trim();
  if (!id) throw new Error('A bike tag number is required');
  const idx = cache.bikes.findIndex((b) => b.bikeId.toLowerCase() === id.toLowerCase());
  const now = new Date().toISOString();
  let record;
  if (idx === -1) {
    record = { createdAt: now, services: [], status: 'Available', ...clone(fields), bikeId: id };
    cache.bikes.push(record);
  } else {
    const keep = cache.bikes[idx];
    record = { ...keep, ...clone(fields), bikeId: keep.bikeId, services: keep.services || [], updatedAt: now };
    cache.bikes[idx] = record;
  }
  persist('bikes', record);
  return clone(record);
}
function addBikeService(bikeId, service) {
  const idx = cache.bikes.findIndex((b) => b.bikeId === bikeId);
  if (idx === -1) return null;
  const bike = cache.bikes[idx];
  const entry = {
    serviceId: 'SVC-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'),
    loggedAt: new Date().toISOString(),
    ...clone(service)
  };
  bike.services = [...(bike.services || []), entry];
  bike.updatedAt = entry.loggedAt;
  if (service.conditionAfter === 'Out of service') bike.status = 'Out of service';
  else if (service.conditionAfter) bike.status = 'Available';
  persist('bikes', bike);
  return clone(bike);
}
function saveSignature(prefix, dataUrl) {
  const matches = dataUrl.match(/^data:(image\/\w+);base64,(.+)$/);
  if (!matches) throw new Error('Invalid signature data');
  const buffer = Buffer.from(matches[2], 'base64');
  const fileName = `${prefix}-${Date.now()}.png`;
  const filePath = path.join(SIGNATURES_DIR, fileName);
  fs.writeFileSync(filePath, buffer);
  persistFile(filePath, 'image/png');
  return filePath;
}

function saveIncidentPhoto(prefix, dataUrl) {
  const matches = String(dataUrl || '').match(/^data:image\/(jpeg|jpg|png);base64,(.+)$/);
  if (!matches) throw new Error('Invalid photo data');
  const buffer = Buffer.from(matches[2], 'base64');
  const fileName = `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.jpg`;
  const filePath = path.join(PHOTOS_DIR, fileName);
  fs.writeFileSync(filePath, buffer);
  persistFile(filePath, 'image/jpeg');
  return fileName;
}

// ---------- FILES (signatures, photos, generated PDFs) ----------
// In database mode every such file is also stored in the database, and put back
// on local disk on demand - so a restart can never lose a signature or a PDF.
const FILE_BUCKETS = { signatures: SIGNATURES_DIR, reports: REPORTS_DIR, photos: PHOTOS_DIR };
function bucketOf(filePath) {
  const b = path.basename(path.dirname(filePath));
  return FILE_BUCKETS[b] ? b : null;
}
function mimeFor(p) {
  const ext = path.extname(p).toLowerCase();
  return { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf' }[ext] || 'application/octet-stream';
}
function persistFile(filePath, mime) {
  if (!USE_PG) return;
  const bucket = bucketOf(filePath);
  if (!bucket) return;
  enqueue({ kind: 'file', name: `${bucket}/${path.basename(filePath)}`, mime: mime || mimeFor(filePath), buf: fs.readFileSync(filePath) });
}

// Returns a usable local path for a stored file path, or null if it exists nowhere.
async function ensureLocalFile(p) {
  if (!p) return null;
  if (fs.existsSync(p)) return p;
  const base = path.basename(p);
  for (const dir of Object.values(FILE_BUCKETS)) {
    const candidate = path.join(dir, base);
    if (fs.existsSync(candidate)) return candidate;
  }
  if (!USE_PG) return null;
  const likely = bucketOf(p) || (/\.pdf$/i.test(base) ? 'reports' : 'signatures');
  const names = [likely, ...Object.keys(FILE_BUCKETS).filter((b) => b !== likely)].map((b) => `${b}/${base}`);
  for (const name of names) {
    const r = await pool.query('SELECT data FROM files WHERE name = $1', [name]);
    if (r.rowCount) {
      const dir = FILE_BUCKETS[name.split('/')[0]];
      const dest = path.join(dir, base);
      fs.writeFileSync(dest, r.rows[0].data);
      return dest;
    }
  }
  return null;
}

// Makes sure every signature / PDF a request points to exists on local disk
// (restoring from the database after a restart) and returns a copy of the
// request whose paths point at the restored files.
async function restoreRequestFiles(request) {
  const out = { ...request };
  for (const [k, v] of Object.entries(request)) {
    if (typeof v === 'string' && /(SignaturePath|PdfPath|ReportPath)$/.test(k) && v) {
      const local = await ensureLocalFile(v);
      if (local) out[k] = local;
    }
  }
  return out;
}

// ---------- one-time, idempotent catalog clean-up ----------
// Brings categories (and a known owner typo) to the standard list. Only the
// item's descriptive fields change - quantities and the Movement Log are never
// touched. Safe to run on every start: once clean, it changes nothing.
function cleanCatalog() {
  let changed = 0;
  for (const it of cache.items) {
    const c = classify(it.category, it.subCategory, it.itemId);
    const owner = normalizeOwner(it.owner);
    // A few imported rows carried a stray value (e.g. "1") in the photo field. Only a real
    // uploaded photo, saved as <ItemID>.jpg, counts.
    const badPhoto = it.photoFileName && it.photoFileName !== `${it.itemId}.jpg`;
    if (badPhoto) { it.photoFileName = null; }
    if (badPhoto || c.category !== it.category || c.subCategory !== it.subCategory || owner !== it.owner) {
      it.category = c.category;
      it.subCategory = c.subCategory;
      it.owner = owner;
      persist('items', it);
      changed++;
    }
  }
  if (changed) console.log(`[storage] Catalog clean-up: standardised category/owner on ${changed} item(s).`);
}

// ---------- one-time stock corrections ----------
// Each correction is recorded in the Movement Log as a 'Stock Adjustment' row
// (with Previous Qty / New Qty), never by editing history. It runs once: the
// correctionId on that row prevents a repeat, and it only applies if the stock
// is still what we expected (so it can't double-apply or fight a manual fix).
const STOCK_CORRECTIONS = [
  { correctionId: 'FIX-2026-10-06-BIB-017', itemId: 'BIB-017', expected: 22, to: 23, notes: 'Stock correction requested by Rona: BIB-017 from 22 to 23' },
  { correctionId: 'FIX-2026-10-06-BIB-013', itemId: 'BIB-013', expected: 2, to: 1, notes: 'Stock correction requested by Rona: BIB-013 from 2 to 1' }
];
function applyStockCorrections() {
  for (const c of STOCK_CORRECTIONS) {
    if (cache.movements.some((m) => m.correctionId === c.correctionId)) continue;
    if (!cache.items.some((i) => i.itemId === c.itemId)) continue;
    const now = stockOf(c.itemId);
    if (now !== c.expected) {
      console.log(`[storage] Correction ${c.correctionId} skipped: ${c.itemId} stock is ${now}, expected ${c.expected}.`);
      continue;
    }
    addMovement({ itemId: c.itemId, type: 'Stock Adjustment', quantityChange: c.to - c.expected, requestId: null, performedBy: 'Rona Mier', notes: c.notes, correctionId: c.correctionId });
    console.log(`[storage] Applied ${c.correctionId}: ${c.itemId} ${c.expected} -> ${c.to}.`);
  }
}


// Loads the signed bike cards (seed/bikes.json + seed/bike-photos) into the Bike
// Register. Only adds a bike whose tag is not there yet, so it never overwrites
// anything and is safe on every start.
// Company property staff may borrow: bikes 1-15 from the Bike Register (one
// item each, stock 1) and loan helmets by size (stock 0 - the Custodian enters
// the real counts with Stock In). Added only if missing, never overwritten.
function seedLoanFleet() {
  try {
    let added = 0;
    for (const b of cache.bikes) {
      const n = Number(b.bikeId);
      if (!Number.isInteger(n) || n < 1 || n > 15) continue;
      const itemId = 'LOAN-BIKE-' + String(n).padStart(2, '0');
      if (cache.items.some((i) => i.itemId === itemId)) continue;
      addItem({
        itemId, description: `Company bike ${b.bikeId} - ${[b.brand, b.model].filter(Boolean).join(' ')}`,
        category: 'Staff Loan Equipment', subCategory: 'Loan Bike', owner: 'WSE', brand: b.brand || '',
        size: b.size || '', colour: b.colour || '', location: b.location || '', reorderLevel: null,
        originalItemCode: null, photoFileName: null, bikeId: b.bikeId
      });
      addMovement({ itemId, type: 'Stock In', quantityChange: 1, requestId: null, performedBy: 'System', notes: 'Opening - staff loan bike from the Bike Register' });
      added++;
    }
    for (const size of ['S', 'M', 'L', 'XL']) {
      const itemId = 'LOAN-HEL-' + size;
      if (cache.items.some((i) => i.itemId === itemId)) continue;
      addItem({
        itemId, description: 'Loan helmet (company, for staff use)', category: 'Staff Loan Equipment', subCategory: 'Loan Helmet',
        owner: 'WSE', brand: '', size, colour: '', location: '', reorderLevel: null, originalItemCode: null, photoFileName: null
      });
      added++;
    }
    if (added) console.log(`[storage] Added ${added} staff loan item(s) (company bikes and helmets) to the catalog.`);
  } catch (e) { console.error('[storage] Loan fleet setup failed (the rest of the system is fine):', e.message); }
}
function seedBikeCards() {
  try {
    const file = path.join(SEED_DIR, 'bikes.json');
    if (!fs.existsSync(file)) return;
    const seedBikes = JSON.parse(fs.readFileSync(file, 'utf8'));
    let added = 0;
    for (const sb of seedBikes) {
      if (cache.bikes.some((b) => String(b.bikeId).toLowerCase() === String(sb.bikeId).toLowerCase())) continue;
      const now = new Date().toISOString();
      const rec = clone(sb);
      rec.createdAt = now;
      rec.services = (sb.services || []).map((sv, i) => ({
        serviceId: 'SVC-card' + sb.bikeId + '-' + i, loggedAt: now, ...clone(sv)
      }));
      if (rec.photo) {
        const src = path.join(SEED_DIR, 'bike-photos', rec.photo);
        if (fs.existsSync(src)) {
          const dest = path.join(PHOTOS_DIR, rec.photo);
          fs.copyFileSync(src, dest);
          persistFile(dest, 'image/jpeg');
        } else rec.photo = '';
      }
      cache.bikes.push(rec);
      persist('bikes', rec);
      added++;
    }
    if (added) console.log(`[storage] Loaded ${added} bike card(s) from seed/ into the Bike Register.`);
  } catch (e) {
    console.error('[storage] Bike card load failed (the rest of the system is fine):', e.message);
  }
}

// ---------- DOOR LOG (who goes in/out of the container) + KEY HOLDERS ----------
// Key holders = people allowed to use the door log. Seeded with the current
// holders, added automatically when a Key Holder Waiver is fully signed, and
// editable by the manager.
const SEED_KEY_HOLDERS = ['Lynsey Usher', 'Yousef Shaaban', 'Rona Mier', 'Shameera Mendoza', 'Paola Acosta'];
function khId(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function getKeyHolders() { return clone(cache.keyholders); }
function upsertKeyHolder(name, source, extra) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  const id = khId(clean);
  if (!id) return null;
  const idx = cache.keyholders.findIndex((k) => k.keyHolderId === id);
  let rec;
  if (idx === -1) {
    rec = { keyHolderId: id, name: clean, source: source || 'manual', active: true, addedAt: new Date().toISOString(), ...clone(extra || {}) };
    cache.keyholders.push(rec);
  } else {
    rec = { ...cache.keyholders[idx], ...clone(extra || {}) };
    if (source === 'manual') rec.active = true; // manager re-adding someone reactivates them
    cache.keyholders[idx] = rec;
  }
  persist('keyholders', rec);
  return clone(rec);
}
function setKeyHolderActive(id, active) {
  const idx = cache.keyholders.findIndex((k) => k.keyHolderId === id);
  if (idx === -1) return null;
  cache.keyholders[idx] = { ...cache.keyholders[idx], active: !!active };
  persist('keyholders', cache.keyholders[idx]);
  return clone(cache.keyholders[idx]);
}
function seedKeyHolders() {
  try {
    if (cache.keyholders.length === 0) SEED_KEY_HOLDERS.forEach((n) => upsertKeyHolder(n, 'seed'));
    // also pick up anyone whose Key Holder Waiver was already fully signed
    for (const r of cache.requests) {
      if (r.type === 'Key Holder Waiver Record' && r.subType !== 'Access Request' && r.status === 'Completed' && r.requesterName) {
        if (!cache.keyholders.some((k) => k.keyHolderId === khId(r.requesterName))) {
          upsertKeyHolder(r.requesterName, 'waiver', { waiverId: r.id, email: r.requesterEmail || '' });
        }
      }
    }
  } catch (e) { console.error('[storage] Key holder seed failed:', e.message); }
}
function getDoorLog() { return clone(cache.doorlog); }
function addDoorEntry(entry) {
  const rec = {
    entryId: 'DL-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'),
    at: new Date().toISOString(),
    ...clone(entry)
  };
  cache.doorlog.push(rec);
  persist('doorlog', rec);
  return clone(rec);
}

// ---------- start-up ----------
let initPromise = null;
function init() {
  if (!initPromise) {
    initPromise = (async () => {
      if (USE_PG) await initPgMode();
      else initFileMode();
      cleanCatalog();
      applyStockCorrections();
      seedBikeCards();
      seedLoanFleet();
      seedKeyHolders();
      await flush(30000);
      ready = true;
      const st = storageInfo();
      console.log(`[storage] Mode: ${st.mode}. ${st.items} items, ${st.movements} movements, ${st.requests} requests loaded.`);
      if (st.mode === 'file') console.log(`[storage] Data folder: ${DATA_DIR}`);
      if (st.warning) console.warn('[storage] WARNING: ' + st.warning);
    })();
  }
  return initPromise;
}
function isReady() {
  return ready;
}

// ---------- storage status (shown to the manager) ----------
function filePersistentLocation() {
  if (!process.env.RENDER) return true; // local machine / own server: normal disk
  // On Render the only durable place is a mounted persistent disk, which is a
  // separate filesystem from the app's own (temporary) one.
  if (!process.env.DATA_DIR || DATA_DIR.startsWith('/tmp')) return false;
  try {
    return fs.statSync(DATA_DIR).dev !== fs.statSync(APP_ROOT).dev;
  } catch (e) {
    return false;
  }
}
function storageInfo() {
  let persistent;
  let warning = null;
  if (USE_PG) {
    persistent = true;
    if (lastError) {
      persistent = false;
      warning = `The database is not accepting saves right now (${lastError.message}). Recent changes are held in memory and will be saved as soon as it recovers - do not restart the server.`;
    }
  } else {
    persistent = filePersistentLocation();
    if (!persistent) warning = 'This server has no permanent storage, so requests, movements and stock changes will be lost on the next restart or redeploy. Connect a database (DATABASE_URL) or attach a persistent disk (DATA_DIR) - see the README.';
  }
  return {
    mode: USE_PG ? 'database' : 'file',
    dataDir: USE_PG ? null : DATA_DIR,
    persistent,
    warning,
    hostedOnRender: !!process.env.RENDER,
    items: cache.items.length,
    movements: cache.movements.length,
    requests: cache.requests.length,
    bikes: cache.bikes.length,
    pendingWrites: queue.length,
    skippedWrites: deadLetters,
    lastWriteAt,
    seededOnThisStart: seededNow
  };
}

module.exports = {
  reassignRequestMovements, retagRequestMovements,
  DATA_DIR, PHOTOS_DIR, SIGNATURES_DIR, REPORTS_DIR, EXPORTS_DIR, OUTBOX_DIR, BACKUPS_DIR,
  init, isReady, flush, storageInfo,
  getItems, getItem, addItem, setItemFields, photoPathFor, savePhoto,
  getMovements, addMovement, currentStock, lastMovementDate,
  getRequests, getRequest, getRequestByToken, getRequestByChrisToken, getRequestByBorrowToken,
  addRequest, updateRequest, clearRequests, previewClearRequests, deleteRequest, linkedMovementIds, generateApprovalToken, saveSignature, saveIncidentPhoto,
  getBikes, getBike, upsertBike, addBikeService,
  getKeyHolders, upsertKeyHolder, setKeyHolderActive, getDoorLog, addDoorEntry,
  persistFile, ensureLocalFile, restoreRequestFiles
};
