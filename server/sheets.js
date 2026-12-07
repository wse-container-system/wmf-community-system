// server/sheets.js
// Excel files for the manager:
//   - Monthly Count Sheet   (physical count of every item, one month)
//   - Quarterly Audit Sheet (full audit: items, bikes, container checks, sign-off)
//   - Report workbook       (the itemized report, same numbers as the Report tab)
const ExcelJS = require('exceljs');
const db = require('./db');
const { itemFlows, periodRange, quarterRange, bikeSummary, buildReport } = require('./analytics');

const DARK = 'FF0F2A3D';
const ACCENT = 'FF2EA3F2';
const LIGHT = 'FFEAF4FC';
const INPUT = 'FFFFF8DC';
const thin = { style: 'thin', color: { argb: 'FFCBD5E1' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

function title(ws, text, sub, cols) {
  ws.mergeCells(1, 1, 1, cols);
  const c = ws.getCell(1, 1);
  c.value = text;
  c.font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DARK } };
  c.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 30;
  ws.mergeCells(2, 1, 2, cols);
  const s = ws.getCell(2, 1);
  s.value = sub;
  s.font = { color: { argb: ACCENT }, bold: true };
  s.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DARK } };
  s.alignment = { indent: 1 };
}
function headerRow(row) {
  row.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DARK } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = BORDER;
  });
  row.height = 32;
}
function bandRow(ws, rowNo, text, cols) {
  ws.mergeCells(rowNo, 1, rowNo, cols);
  const c = ws.getCell(rowNo, 1);
  c.value = text;
  c.font = { bold: true, color: { argb: DARK } };
  c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT } };
  c.alignment = { indent: 1 };
}
function setPrint(ws, landscape, headerRows) {
  ws.pageSetup = { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
  if (headerRows) ws.pageSetup.printTitlesRow = headerRows;
  ws.headerFooter.oddFooter = '&LWSE Container Management System&CPage &P of &N&R&D';
}
function fillInput(cell) {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INPUT } };
  cell.border = BORDER;
}
function signBlock(ws, startRow, labels, cols) {
  let r = startRow;
  for (const l of labels) {
    ws.getCell(r, 1).value = l;
    ws.getCell(r, 1).font = { bold: true };
    ws.mergeCells(r, 2, r, Math.min(4, cols));
    ws.getCell(r, 2).border = { bottom: { style: 'thin' } };
    const dc = Math.min(5, cols);
    ws.getCell(r, dc).value = 'Date:';
    ws.getCell(r, dc).font = { bold: true };
    ws.getCell(r, dc).alignment = { horizontal: 'right' };
    if (dc + 1 <= cols) ws.getCell(r, dc + 1).border = { bottom: { style: 'thin' } };
    ws.getRow(r).height = 26;
    r += 1;
  }
  return r;
}

// Items table shared by the monthly and quarterly sheets.
function itemCountTable(ws, flows, startRow, opts) {
  const cols = [
    { h: 'Item ID', w: 13 }, { h: 'Description', w: 32 }, { h: 'Category', w: 18 }, { h: 'Owner', w: 16 },
    { h: 'Size', w: 8 }, { h: 'Colour', w: 11 }, { h: 'Location', w: 22 },
    { h: opts.openingLabel, w: 11 }, { h: 'In', w: 8 }, { h: 'Out', w: 8 }, { h: 'Expected in container', w: 12 },
    { h: 'Physical count', w: 12 }, { h: 'Variance (count - expected)', w: 13 }
  ];
  if (opts.condition) cols.push({ h: 'Condition', w: 13 });
  cols.push({ h: 'Remarks', w: 28 });
  ws.columns = cols.map((c) => ({ width: c.w }));
  const hdr = ws.getRow(startRow);
  cols.forEach((c, i) => { hdr.getCell(i + 1).value = c.h; });
  headerRow(hdr);
  const sorted = [...flows].sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.description || '').localeCompare(b.description || ''));
  let r = startRow + 1;
  const first = r;
  let lastCat = null;
  for (const i of sorted) {
    const cat = i.category || 'Uncategorised';
    if (cat !== lastCat) { bandRow(ws, r, cat, cols.length); lastCat = cat; r += 1; }
    const row = ws.getRow(r);
    row.getCell(1).value = i.itemId;
    row.getCell(2).value = i.description;
    row.getCell(3).value = cat;
    row.getCell(4).value = i.owner || '';
    row.getCell(5).value = i.size || '';
    row.getCell(6).value = i.colour || '';
    row.getCell(7).value = i.location || '';
    row.getCell(8).value = i.opening;
    row.getCell(9).value = i.inQty;
    row.getCell(10).value = i.outQty;
    row.getCell(11).value = { formula: `H${r}+I${r}-J${r}`, result: i.closing };
    row.getCell(12).value = null;
    row.getCell(13).value = { formula: `IF(L${r}="","",L${r}-K${r})` };
    for (let c = 1; c <= cols.length; c++) { row.getCell(c).border = BORDER; row.getCell(c).alignment = { vertical: 'middle', wrapText: c === 2 || c === cols.length }; }
    for (const c of [8, 9, 10, 11, 12, 13]) row.getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
    fillInput(row.getCell(12));
    fillInput(row.getCell(cols.length));
    if (opts.condition) { fillInput(row.getCell(14)); row.getCell(14).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Good,Damaged,Missing parts,Dirty,Expired"'] }; }
    row.getCell(11).font = { bold: true };
    r += 1;
  }
  const last = r - 1;
  // Totals
  const t = ws.getRow(r);
  t.getCell(1).value = 'TOTAL';
  for (const [c, L] of [[8, 'H'], [9, 'I'], [10, 'J'], [11, 'K'], [12, 'L']]) t.getCell(c).value = { formula: `SUM(${L}${first}:${L}${last})` };
  t.getCell(13).value = { formula: `SUM(M${first}:M${last})` };
  for (let c = 1; c <= cols.length; c++) { t.getCell(c).font = { bold: true }; t.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT } }; t.getCell(c).border = BORDER; if (c >= 8 && c <= 13) t.getCell(c).alignment = { horizontal: 'center' }; }
  // Highlight a variance that is not zero.
  ws.addConditionalFormatting({ ref: `M${first}:M${last}`, rules: [
    { type: 'expression', formulae: [`AND(M${first}<>"",M${first}<>0)`], style: { font: { bold: true, color: { argb: 'FFB91C1C' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFEE2E2' } } } },
    { type: 'expression', formulae: [`AND(M${first}<>"",M${first}=0)`], style: { font: { color: { argb: 'FF15803D' } } } }
  ] });
  return { first, last, totalRow: r, cols: cols.length };
}

// ------------------------------------------------------------- MONTHLY COUNT
async function monthlyCountWorkbook(month) {
  const p = periodRange(month);
  const flows = itemFlows(p.start, p.end);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'WSE Container Management System';
  const ws = wb.addWorksheet('Monthly Count', { views: [{ state: 'frozen', ySplit: 8, xSplit: 2 }] });
  const NC = 14;
  title(ws, 'Monthly Stock Count Sheet', `${p.label}  |  WSE Container  |  Aurora Vision Group`, NC);
  ws.getCell(3, 1).value = 'How to use: count every item physically, type the number in the yellow "Physical count" column. The variance column fills in by itself. Explain any difference in Remarks.';
  ws.mergeCells(3, 1, 3, NC);
  ws.getCell(3, 1).font = { italic: true, color: { argb: 'FF475569' } };
  ws.getCell(3, 1).alignment = { wrapText: true, vertical: 'top' };
  ws.getRow(3).height = 30;
  ws.getCell(4, 1).value = 'Counted by:'; ws.getCell(4, 1).font = { bold: true };
  ws.mergeCells(4, 2, 4, 4); ws.getCell(4, 2).border = { bottom: { style: 'thin' } };
  ws.getCell(4, 6).value = 'Count date:'; ws.getCell(4, 6).font = { bold: true };
  ws.mergeCells(4, 7, 4, 8); ws.getCell(4, 7).border = { bottom: { style: 'thin' } };
  ws.getCell(5, 1).value = 'Witness:'; ws.getCell(5, 1).font = { bold: true };
  ws.mergeCells(5, 2, 5, 4); ws.getCell(5, 2).border = { bottom: { style: 'thin' } };
  ws.getCell(5, 6).value = 'System date:'; ws.getCell(5, 6).font = { bold: true };
  ws.getCell(5, 7).value = new Date().toLocaleDateString('en-GB');
  ws.getRow(6).height = 6;
  ws.getCell(7, 1).value = `Opening = stock on 1st of the month. In/Out = movements recorded during ${p.label}.`;
  ws.mergeCells(7, 1, 7, NC);
  ws.getCell(7, 1).font = { size: 9, color: { argb: 'FF64748B' } };
  const t = itemCountTable(ws, flows, 8, { openingLabel: 'Opening (1st)', condition: false });
  const sr = t.totalRow + 2;
  ws.getCell(sr, 1).value = 'Summary'; ws.getCell(sr, 1).font = { bold: true, size: 12 };
  ws.getCell(sr + 1, 1).value = 'Items counted'; ws.getCell(sr + 1, 4).value = { formula: `COUNT(L${t.first}:L${t.last})` };
  ws.getCell(sr + 2, 1).value = 'Items with a difference'; ws.getCell(sr + 2, 4).value = { formula: `SUMPRODUCT((M${t.first}:M${t.last}<>"")*(M${t.first}:M${t.last}<>0))` };
  ws.getCell(sr + 3, 1).value = 'Units short (-) / over (+)'; ws.getCell(sr + 3, 4).value = { formula: `M${t.totalRow}` };
  signBlock(ws, sr + 5, ['Counted by (signature)', 'Reviewed by (Custodian)'], NC);
  setPrint(ws, true, '8:8');
  ws.autoFilter = { from: { row: 8, column: 1 }, to: { row: 8, column: NC } };
  return wb;
}

// ----------------------------------------------------------- QUARTERLY AUDIT
async function quarterlyAuditWorkbook(q) {
  const qr = quarterRange(q);
  const flows = itemFlows(qr.start, qr.end);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'WSE Container Management System';
  const range = `${qr.from.toLocaleDateString('en-GB', { timeZone: 'UTC' })} to ${qr.to.toLocaleDateString('en-GB', { timeZone: 'UTC' })}`;

  // 1. Cover / summary
  const cover = wb.addWorksheet('Audit Summary');
  cover.columns = [{ width: 34 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }];
  title(cover, 'Quarterly Container Audit', `${qr.label}  |  ${range}  |  Aurora Vision Group`, 5);
  const info = [
    ['Audit period', `${qr.label} (${range})`],
    ['Location', 'WSE Container'],
    ['Audit date', ''], ['Auditor', ''], ['Custodian present', 'Rona Mier'], ['Second witness', '']
  ];
  info.forEach(([k, v], idx) => {
    const r = 4 + idx;
    cover.getCell(r, 1).value = k; cover.getCell(r, 1).font = { bold: true };
    cover.mergeCells(r, 2, r, 4);
    cover.getCell(r, 2).value = v; cover.getCell(r, 2).border = { bottom: { style: 'thin' } };
    if (!v) fillInput(cover.getCell(r, 2));
  });
  // Placeholders filled after the other sheets exist.

  // 2. Items
  const items = wb.addWorksheet('1 Items', { views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }] });
  title(items, 'Part 1 - Inventory count', `${qr.label}  |  count every item and record its condition`, 15);
  items.getCell(3, 1).value = 'Opening = stock at start of quarter. Type the number counted in the yellow column. Choose a Condition for each line.';
  items.mergeCells(3, 1, 3, 15);
  items.getCell(3, 1).font = { italic: true, color: { argb: 'FF475569' } };
  const t = itemCountTable(items, flows, 4, { openingLabel: 'Opening (start of quarter)', condition: true });
  setPrint(items, true, '4:4');
  items.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: 15 } };

  // 3. Bikes
  const bs = wb.addWorksheet('2 Bikes');
  bs.columns = [{ width: 8 }, { width: 26 }, { width: 22 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 12 }, { width: 14 }, { width: 28 }];
  title(bs, 'Part 2 - Bike check', `${qr.label}  |  confirm each bike is in the container and note its condition`, 10);
  const bh = bs.getRow(4);
  ['Tag', 'Bike', 'Owner', 'Serial no.', 'Last service', 'Next service due', 'Service status', 'Present? (Y/N)', 'Condition', 'Remarks'].forEach((h, i) => { bh.getCell(i + 1).value = h; });
  headerRow(bh);
  const bikes = bikeSummary().list;
  bikes.forEach((b, idx) => {
    const r = 5 + idx;
    const row = bs.getRow(r);
    row.getCell(1).value = b.bikeId;
    row.getCell(2).value = [b.brand, b.model, b.size].filter(Boolean).join(' ');
    row.getCell(3).value = b.owner || '';
    row.getCell(4).value = b.serialNumber || '';
    row.getCell(5).value = b.lastServiceDate || '';
    row.getCell(6).value = b.nextServiceDate || '';
    row.getCell(7).value = b.dueState === 'overdue' ? 'OVERDUE' : b.dueState === 'soon' ? 'Due soon' : b.dueState === 'ok' ? 'OK' : '-';
    for (let c = 1; c <= 10; c++) { row.getCell(c).border = BORDER; row.getCell(c).alignment = { vertical: 'middle', wrapText: c === 2 || c === 3 || c === 10 }; }
    [8, 9, 10].forEach((c) => fillInput(row.getCell(c)));
    row.getCell(8).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
    row.getCell(9).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Good,Needs service,Damaged"'] };
    if (b.dueState === 'overdue') row.getCell(7).font = { bold: true, color: { argb: 'FFB91C1C' } };
  });
  setPrint(bs, true, '4:4');

  // 4. Container checks
  const cc = wb.addWorksheet('3 Container Checks');
  cc.columns = [{ width: 6 }, { width: 58 }, { width: 14 }, { width: 44 }];
  title(cc, 'Part 3 - Container condition and safety', `${qr.label}`, 4);
  const ch = cc.getRow(4);
  ['No.', 'Check', 'OK? (Y/N)', 'Notes / action needed'].forEach((h, i) => { ch.getCell(i + 1).value = h; });
  headerRow(ch);
  const checks = [
    'Door and lock work properly; only authorized key holders hold keys',
    'Key holder list is up to date (names match the Key Holder Waivers)',
    'Door log (QR check-in) reviewed for the quarter; no unexplained entries',
    'Floor, shelves and racks are clean, dry and stable',
    'No water leaks, damp, mould or pests',
    'Ventilation and temperature are acceptable for the items stored',
    'Electrical points, lights and extension cords are safe',
    'Fire extinguisher present, in date and accessible',
    'First aid kit present and stocked',
    'Aisles and exit are clear; heavy items stored low',
    'Personal items are all covered by a signed storage waiver',
    'Items stored for others are labelled and match the "Stored for others" list',
    'Damaged, expired or obsolete items identified for write-off or disposal',
    'Open maintenance / damage reports reviewed and followed up'
  ];
  checks.forEach((c, idx) => {
    const r = 5 + idx;
    const row = cc.getRow(r);
    row.getCell(1).value = idx + 1;
    row.getCell(2).value = c;
    for (let k = 1; k <= 4; k++) { row.getCell(k).border = BORDER; row.getCell(k).alignment = { vertical: 'middle', wrapText: true }; }
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    fillInput(row.getCell(3)); fillInput(row.getCell(4));
    row.getCell(3).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
    row.height = 24;
  });
  setPrint(cc, false, '4:4');

  // 5. Stored for others
  const so = wb.addWorksheet('4 Stored for Others');
  so.columns = [{ width: 22 }, { width: 44 }, { width: 18 }, { width: 14 }, { width: 14 }, { width: 28 }];
  title(so, 'Part 4 - Items stored for others (not counted in stock)', `${qr.label}`, 6);
  const sh = so.getRow(4);
  ['Owner', 'Items', 'Expected removal', 'Present? (Y/N)', 'Waiver signed? (Y/N)', 'Remarks'].forEach((h, i) => { sh.getCell(i + 1).value = h; });
  headerRow(sh);
  const stored = db.getRequests().filter((r) => r.type === 'Stock In' && r.subType === 'Storage Notice' && r.status === 'Noted - Not in Inventory');
  stored.forEach((r, idx) => {
    const row = so.getRow(5 + idx);
    row.getCell(1).value = r.storageOwner || '';
    row.getCell(2).value = r.storageItems || '';
    row.getCell(3).value = r.storageUntil || '';
    for (let k = 1; k <= 6; k++) { row.getCell(k).border = BORDER; row.getCell(k).alignment = { vertical: 'middle', wrapText: true }; }
    [4, 5, 6].forEach((c) => fillInput(row.getCell(c)));
  });
  if (!stored.length) { so.getCell(5, 1).value = 'Nothing is currently recorded as stored for others.'; so.getCell(5, 1).font = { italic: true }; }
  setPrint(so, true, '4:4');

  // Summary formulas + sign-off on the cover
  const ITEMS = "'1 Items'";
  const BIKES = "'2 Bikes'";
  const CHK = "'3 Container Checks'";
  let r = 11;
  cover.getCell(r, 1).value = 'Results'; cover.getCell(r, 1).font = { bold: true, size: 13 };
  r += 1;
  const line = (label, f) => { cover.getCell(r, 1).value = label; cover.getCell(r, 2).value = { formula: f }; cover.getCell(r, 2).alignment = { horizontal: 'center' }; cover.getCell(r, 1).border = BORDER; cover.getCell(r, 2).border = BORDER; r += 1; };
  line('Items on the list (lines)', `COUNTA(${ITEMS}!B${t.first}:B${t.last})`);
  line('Lines counted', `COUNT(${ITEMS}!L${t.first}:L${t.last})`);
  line('Lines with a difference', `SUMPRODUCT((${ITEMS}!M${t.first}:M${t.last}<>"")*(${ITEMS}!M${t.first}:M${t.last}<>0))`);
  line('Units expected in container', `${ITEMS}!K${t.totalRow}`);
  line('Units counted', `${ITEMS}!L${t.totalRow}`);
  line('Net difference (units)', `${ITEMS}!M${t.totalRow}`);
  line('Items marked Damaged / Missing parts', `COUNTIF(${ITEMS}!N${t.first}:N${t.last},"Damaged")+COUNTIF(${ITEMS}!N${t.first}:N${t.last},"Missing parts")`);
  line('Bikes on the register', `COUNTA(${BIKES}!A5:A${4 + Math.max(bikes.length, 1)})`);
  line('Bikes confirmed present', `COUNTIF(${BIKES}!H5:H${4 + Math.max(bikes.length, 1)},"Yes")`);
  line('Container checks marked "No"', `COUNTIF(${CHK}!C5:C${4 + checks.length},"No")`);
  r += 1;
  cover.getCell(r, 1).value = 'Findings and actions'; cover.getCell(r, 1).font = { bold: true, size: 13 };
  r += 1;
  cover.mergeCells(r, 1, r + 4, 5);
  fillInput(cover.getCell(r, 1));
  cover.getCell(r, 1).alignment = { vertical: 'top', wrapText: true };
  r += 6;
  signBlock(cover, r, ['Auditor (signature)', 'Custodian (signature)', 'Management approval'], 5);
  setPrint(cover, false);
  return wb;
}

// ------------------------------------------------------------ REPORT WORKBOOK
async function reportWorkbook(month) {
  const d = buildReport(month);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'WSE Container Management System';

  const sum = wb.addWorksheet('Summary');
  sum.columns = [{ width: 34 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }];
  title(sum, `Container Report - ${d.period.label}`, 'WSE Container Management System  |  Aurora Vision Group', 6);
  const kv = [
    ['Items tracked (lines)', d.totals.skus],
    ['Units at start of month', d.totals.opening],
    ['Units received (in)', d.totals.inQty],
    ['Units issued (out)', d.totals.outQty],
    ['Units at end of month', d.totals.closing],
    ['Requests received', d.totals.requests],
    ['Requests completed', d.totals.requestsCompleted],
    ['Requests rejected', d.totals.requestsRejected],
    ['Requests still open (today)', d.totals.openNow],
    ['Low stock items', d.totals.lowStock],
    ['Container entries (door log)', d.totals.doorEntries]
  ];
  kv.forEach(([k, v], i) => { const r = 4 + i; sum.getCell(r, 1).value = k; sum.getCell(r, 2).value = v; sum.getCell(r, 1).border = BORDER; sum.getCell(r, 2).border = BORDER; sum.getCell(r, 2).font = { bold: true }; sum.getCell(r, 2).alignment = { horizontal: 'center' }; });
  let r = 4 + kv.length + 1;
  sum.getCell(r, 1).value = 'By owner'; sum.getCell(r, 1).font = { bold: true, size: 13 }; r += 1;
  ['Owner', 'Lines', 'Opening', 'In', 'Out', 'Closing'].forEach((h, i) => { sum.getCell(r, i + 1).value = h; }); headerRow(sum.getRow(r)); r += 1;
  d.byOwner.forEach((g) => { [g.name, g.skus, g.opening, g.inQty, g.outQty, g.closing].forEach((v, i) => { const c = sum.getCell(r, i + 1); c.value = v; c.border = BORDER; if (i) c.alignment = { horizontal: 'center' }; }); r += 1; });
  r += 1;
  sum.getCell(r, 1).value = 'By category'; sum.getCell(r, 1).font = { bold: true, size: 13 }; r += 1;
  ['Category', 'Lines', 'Opening', 'In', 'Out', 'Closing'].forEach((h, i) => { sum.getCell(r, i + 1).value = h; }); headerRow(sum.getRow(r)); r += 1;
  d.byCategory.forEach((g) => { [g.name, g.skus, g.opening, g.inQty, g.outQty, g.closing].forEach((v, i) => { const c = sum.getCell(r, i + 1); c.value = v; c.border = BORDER; if (i) c.alignment = { horizontal: 'center' }; }); r += 1; });
  setPrint(sum, false);

  const itemSheet = (name, groups, heading) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4 }] });
    ws.columns = [{ width: 13 }, { width: 34 }, { width: 18 }, { width: 8 }, { width: 11 }, { width: 11 }, { width: 9 }, { width: 9 }, { width: 11 }, { width: 11 }];
    title(ws, `${heading} - ${d.period.label}`, 'Itemized: every item with opening, in, out and closing stock', 10);
    const h = ws.getRow(4);
    ['Item ID', 'Description', groups === 'owner' ? 'Category' : 'Owner', 'Size', 'Colour', 'Location', 'Opening', 'In', 'Out', 'Closing'].forEach((x, i) => { h.getCell(i + 1).value = x; });
    headerRow(h);
    let row = 5;
    const list = groups === 'owner' ? d.byOwner : d.byCategory;
    for (const g of list) {
      bandRow(ws, row, `${g.name}   |   ${g.skus} lines   |   closing ${g.closing} units`, 10); row += 1;
      for (const i of g.items) {
        [i.itemId, i.description, groups === 'owner' ? i.category : i.owner, i.size, i.colour, i.location, i.opening, i.inQty, i.outQty, i.closing].forEach((v, k) => {
          const c = ws.getCell(row, k + 1); c.value = v; c.border = BORDER; if (k >= 6) c.alignment = { horizontal: 'center' };
        });
        ws.getCell(row, 10).font = { bold: true };
        row += 1;
      }
    }
    setPrint(ws, true, '4:4');
  };
  itemSheet('Items by Owner', 'owner', 'Items by owner');
  itemSheet('Items by Category', 'category', 'Items by category');

  const mv = wb.addWorksheet('Movements', { views: [{ state: 'frozen', ySplit: 4 }] });
  mv.columns = [{ width: 18 }, { width: 13 }, { width: 34 }, { width: 16 }, { width: 24 }, { width: 8 }, { width: 14 }, { width: 22 }];
  title(mv, `Stock movements - ${d.period.label}`, 'Everything that came in or went out', 8);
  const mh = mv.getRow(4); ['Date', 'Item ID', 'Description', 'Owner', 'Type', 'Qty', 'Request', 'By'].forEach((x, i) => { mh.getCell(i + 1).value = x; }); headerRow(mh);
  d.moveList.forEach((m, i) => { [new Date(m.date).toLocaleString('en-GB'), m.itemId, m.description, m.owner, m.type, m.qty, m.requestId, m.by].forEach((v, k) => { const c = mv.getCell(5 + i, k + 1); c.value = v; c.border = BORDER; }); });
  setPrint(mv, true, '4:4');

  const rq = wb.addWorksheet('Requests', { views: [{ state: 'frozen', ySplit: 4 }] });
  rq.columns = [{ width: 12 }, { width: 18 }, { width: 38 }, { width: 24 }, { width: 34 }];
  title(rq, `Requests - ${d.period.label}`, 'All requests received this month', 5);
  const rh = rq.getRow(4); ['Request', 'Date', 'Type', 'Requester', 'Status'].forEach((x, i) => { rh.getCell(i + 1).value = x; }); headerRow(rh);
  d.requestList.forEach((q, i) => { [q.id, new Date(q.date).toLocaleDateString('en-GB'), q.type, q.requester, q.status].forEach((v, k) => { const c = rq.getCell(5 + i, k + 1); c.value = v; c.border = BORDER; }); });
  setPrint(rq, true, '4:4');
  return wb;
}

// ------------------------------------------------------------- BIKE REGISTER EXPORT
// Everything held about the bikes: details, bike-card components, every service, and who used each bike.
function bikeRegisterWorkbook(bikes, loans) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'WSE Container Management System';
  const head = (ws) => {
    const r = ws.getRow(1);
    r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2A3D' } };
    r.alignment = { vertical: 'middle', wrapText: true };
    r.height = 24;
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  };
  const sorted = [...bikes].sort((a, b) => String(a.bikeId).localeCompare(String(b.bikeId), undefined, { numeric: true }));
  const today = new Date().toISOString().slice(0, 10);

  const w1 = wb.addWorksheet('Bikes');
  w1.columns = [
    { header: 'Tag', key: 'bikeId', width: 8 }, { header: 'Brand', key: 'brand', width: 14 }, { header: 'Model', key: 'model', width: 26 },
    { header: 'Size', key: 'size', width: 12 }, { header: 'Colour', key: 'colour', width: 12 }, { header: 'Serial number', key: 'serialNumber', width: 22 },
    { header: 'Owner', key: 'owner', width: 28 }, { header: 'Location', key: 'location', width: 16 }, { header: 'Status', key: 'status', width: 22 },
    { header: 'Services logged', key: 'n', width: 10 }, { header: 'Last service', key: 'last', width: 13 }, { header: 'Last service type', key: 'lastType', width: 16 },
    { header: 'Next service due', key: 'next', width: 14 }, { header: 'Service state', key: 'state', width: 13 },
    { header: 'Times borrowed', key: 'loans', width: 10 }, { header: 'Damages / condition', key: 'damages', width: 30 }, { header: 'Notes', key: 'notes', width: 30 }
  ];
  const w2 = wb.addWorksheet('Services');
  w2.columns = [
    { header: 'Tag', key: 'bikeId', width: 8 }, { header: 'Bike', key: 'bike', width: 30 }, { header: 'Date', key: 'date', width: 12 }, { header: 'Type', key: 'type', width: 16 },
    { header: 'Reported fault', key: 'fault', width: 30 }, { header: 'Work done', key: 'work', width: 50 }, { header: 'Parts used', key: 'parts', width: 24 },
    { header: 'Mechanic', key: 'mech', width: 20 }, { header: 'Condition after', key: 'cond', width: 16 }, { header: 'Follow-up', key: 'follow', width: 24 }, { header: 'Next service date', key: 'next', width: 14 }
  ];
  const w3 = wb.addWorksheet('Who used the bikes');
  w3.columns = [
    { header: 'Tag', key: 'bikeId', width: 8 }, { header: 'Bike', key: 'bike', width: 30 }, { header: 'Borrowed by', key: 'who', width: 24 }, { header: 'Email', key: 'email', width: 30 },
    { header: 'Request', key: 'req', width: 12 }, { header: 'Requested', key: 'requested', width: 12 }, { header: 'Taken', key: 'taken', width: 12 },
    { header: 'Expected back', key: 'exp', width: 13 }, { header: 'Returned', key: 'ret', width: 12 }, { header: 'Condition on return', key: 'cond', width: 20 }, { header: 'Status', key: 'status', width: 26 }
  ];
  const w4 = wb.addWorksheet('Bike card components');
  w4.columns = [{ header: 'Tag', key: 'bikeId', width: 8 }, { header: 'Bike', key: 'bike', width: 30 }, { header: 'Component', key: 'part', width: 22 }, { header: 'Detail', key: 'detail', width: 36 }, { header: 'Spec', key: 'spec', width: 30 }];

  for (const b of sorted) {
    const name = [b.brand, b.model, b.size, b.colour].filter(Boolean).join(' ') || b.description || '';
    const svc = [...(b.services || [])].sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const next = (svc.find((x) => x.nextServiceDate) || {}).nextServiceDate || '';
    let state = 'No date';
    if (next) { const d = Math.round((new Date(next) - new Date(today)) / 86400000); state = d < 0 ? 'Overdue' : d <= 14 ? 'Due soon' : 'On track'; }
    const myLoans = loans.filter((l) => String(l.bikeId) === String(b.bikeId));
    const row = w1.addRow({ bikeId: b.bikeId, brand: b.brand || '', model: b.model || b.description || '', size: b.size || '', colour: b.colour || '', serialNumber: b.serialNumber || '', owner: b.owner || '', location: b.location || '', status: b.status || '', n: svc.length, last: svc[0] ? svc[0].date : '', lastType: svc[0] ? svc[0].type : '', next, state, loans: myLoans.length, damages: b.damages || '', notes: b.notes || '' });
    if (state === 'Overdue') row.getCell('state').font = { bold: true, color: { argb: 'FFB42318' } };
    for (const x of svc) w2.addRow({ bikeId: b.bikeId, bike: name, date: x.date, type: x.type, fault: x.reportedFault || '', work: x.workDone || '', parts: x.partsUsed || '', mech: x.mechanic || '', cond: x.conditionAfter || '', follow: x.followUp || '', next: x.nextServiceDate || '' });
    for (const l of myLoans) w3.addRow({ bikeId: b.bikeId, bike: name, who: l.who, email: l.email, req: l.requestId, requested: String(l.requestedAt || '').slice(0, 10), taken: String(l.borrowedAt || '').slice(0, 10), exp: l.expectedReturn || '', ret: String(l.returnedAt || '').slice(0, 10), cond: l.condition || '', status: l.status });
    for (const c of (b.components || [])) w4.addRow({ bikeId: b.bikeId, bike: name, part: c.part || '', detail: c.detail || '', spec: c.spec || '' });
  }
  [w1, w2, w3, w4].forEach(head);
  [w1, w2, w3, w4].forEach((w) => w.eachRow((r, n) => { if (n > 1) r.alignment = { vertical: 'top', wrapText: true }; }));
  return wb;
}

module.exports = { bikeRegisterWorkbook, monthlyCountWorkbook, quarterlyAuditWorkbook, reportWorkbook };
