// server/report.js
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const db = require('./db');
const { drawBanner } = require('./pdf');

const REPORTS_DIR = db.REPORTS_DIR; // lives under the permanent data folder

function buildReportData(month) {
  return require('./analytics').buildReport(month);
}

// ---- PDF drawing helpers ----
const DARK = '#0f2a3d';
const ACCENT = '#2ea3f2';
const GREY = '#64748b';
function ensureSpace(doc, h) {
  if (doc.y + h > doc.page.height - 60) { doc.addPage(); doc.y = 50; }
}
function heading(doc, text) {
  ensureSpace(doc, 50);
  doc.moveDown(0.6);
  const y = doc.y;
  doc.rect(40, y, 4, 16).fill(ACCENT);
  doc.fillColor(DARK).font('Helvetica-Bold').fontSize(13).text(text, 52, y + 1);
  doc.fillColor('#000000');
  doc.y = y + 24;
}
function kpiRow(doc, cards) {
  ensureSpace(doc, 70);
  const w = (doc.page.width - 80 - (cards.length - 1) * 8) / cards.length;
  const y = doc.y;
  cards.forEach((c, i) => {
    const x = 40 + i * (w + 8);
    doc.roundedRect(x, y, w, 56, 6).fill('#f1f5f9');
    doc.fillColor(GREY).font('Helvetica').fontSize(8).text(c[0].toUpperCase(), x + 8, y + 8, { width: w - 16 });
    doc.fillColor(c[2] || DARK).font('Helvetica-Bold').fontSize(20).text(String(c[1]), x + 8, y + 24, { width: w - 16 });
  });
  doc.fillColor('#000000');
  doc.y = y + 66;
}
// cols: [{h, w (relative), align}], rows: arrays of strings/numbers
function table(doc, cols, rows, opts = {}) {
  const total = cols.reduce((s, c) => s + c.w, 0);
  const width = doc.page.width - 80;
  const widths = cols.map((c) => (c.w / total) * width);
  const fs = opts.size || 8.5;
  const drawHeader = () => {
    const y = doc.y;
    doc.rect(40, y, width, 18).fill(DARK);
    let x = 40;
    cols.forEach((c, i) => {
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8).text(c.h, x + 4, y + 5, { width: widths[i] - 8, align: c.align || 'left', lineBreak: false });
      x += widths[i];
    });
    doc.fillColor('#000000');
    doc.y = y + 18;
  };
  ensureSpace(doc, 50);
  drawHeader();
  rows.forEach((r, ri) => {
    const isBand = r && r.band;
    const cells = isBand ? [r.band] : r;
    // row height from the tallest wrapped cell
    doc.font(isBand || r.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs);
    let h = 14;
    if (!isBand) cells.forEach((v, i) => { h = Math.max(h, doc.heightOfString(String(v == null ? '' : v), { width: widths[i] - 8 }) + 6); });
    if (doc.y + h > doc.page.height - 60) { doc.addPage(); doc.y = 50; drawHeader(); }
    const y = doc.y;
    if (isBand) {
      doc.rect(40, y, width, 16).fill('#e0f0fc');
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9).text(r.band, 46, y + 4, { width: width - 12, lineBreak: false });
      doc.y = y + 16;
    } else {
      if (ri % 2 === 1) doc.rect(40, y, width, h).fill('#f8fafc');
      let x = 40;
      cells.forEach((v, i) => {
        const red = opts.redIf && opts.redIf(r, i);
        doc.fillColor(red ? '#b91c1c' : '#1c2b36').font(r.bold || (cols[i].bold) ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs)
          .text(String(v == null ? '' : v), x + 4, y + 3, { width: widths[i] - 8, align: cols[i].align || 'left' });
        x += widths[i];
      });
      doc.moveTo(40, y + h).lineTo(40 + width, y + h).lineWidth(0.3).strokeColor('#e2e8f0').stroke();
      doc.y = y + h;
    }
    doc.fillColor('#000000');
  });
  doc.moveDown(0.4);
}

function generateMonthlyReportPdf(data) {
  const filePath = path.join(REPORTS_DIR, `Container-Report-${data.period.key}-${Date.now()}.pdf`);
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);
  const T = data.totals;
  const num = { align: 'center' };

  drawBanner(doc, `Container Report - ${data.period.label}`);
  doc.fillColor(GREY).font('Helvetica').fontSize(9)
    .text(`Prepared for management by the Container / Inventory Custodian  |  Generated ${new Date(data.generatedAt).toLocaleString('en-GB')}`, 40, 100);
  doc.y = 122;

  heading(doc, 'At a glance');
  kpiRow(doc, [['Units at month end', T.closing], ['Received (in)', T.inQty, '#15803d'], ['Issued (out)', T.outQty, '#b45309'], ['Items tracked', T.skus]]);
  kpiRow(doc, [['Requests received', T.requests], ['Completed', T.requestsCompleted, '#15803d'], ['Rejected', T.requestsRejected, T.requestsRejected ? '#b91c1c' : DARK], ['Open now', T.openNow, T.openNow ? '#b45309' : DARK]]);
  const net = T.closing - T.opening;
  doc.font('Helvetica').fontSize(10).fillColor('#1c2b36').text(
    `Stock moved from ${T.opening} to ${T.closing} units this month (${net >= 0 ? '+' : ''}${net}): ${T.inQty} received and ${T.outQty} issued. ` +
    `${T.requests} request${T.requests === 1 ? ' was' : 's were'} received, ${T.requestsCompleted} completed. ` +
    (T.lowStock ? `${T.lowStock} item${T.lowStock === 1 ? ' is' : 's are'} at or below the reorder level.` : 'No items are at or below the reorder level.'),
    40, doc.y, { width: doc.page.width - 80 });
  doc.moveDown(0.5);

  heading(doc, '1. Stock by owner');
  table(doc, [{ h: 'Owner', w: 4 }, { h: 'Lines', w: 1.2, align: 'center' }, { h: 'Opening', w: 1.4, align: 'center' }, { h: 'In', w: 1, align: 'center' }, { h: 'Out', w: 1, align: 'center' }, { h: 'Closing', w: 1.4, align: 'center', bold: true }],
    data.byOwner.map((g) => [g.name, g.skus, g.opening, g.inQty, g.outQty, g.closing]));

  heading(doc, '2. Stock by category');
  table(doc, [{ h: 'Category', w: 4 }, { h: 'Lines', w: 1.2, align: 'center' }, { h: 'Opening', w: 1.4, align: 'center' }, { h: 'In', w: 1, align: 'center' }, { h: 'Out', w: 1, align: 'center' }, { h: 'Closing', w: 1.4, align: 'center', bold: true }],
    data.byCategory.map((g) => [g.name, g.skus, g.opening, g.inQty, g.outQty, g.closing]));

  heading(doc, '3. Requests this month');
  if (!data.byType.length) doc.font('Helvetica').fontSize(10).text('No requests were received this month.', 40);
  else table(doc, [{ h: 'Request type', w: 5 }, { h: 'Received', w: 1.3, align: 'center' }, { h: 'Completed', w: 1.3, align: 'center' }, { h: 'Open', w: 1.1, align: 'center' }, { h: 'Rejected', w: 1.2, align: 'center' }],
    data.byType.map((t) => [t.type, t.total, t.done, t.open, t.rejected]));

  heading(doc, '4. Low stock and attention items');
  if (!data.lowStock.length) doc.font('Helvetica').fontSize(10).text('None. All items are above their reorder level.', 40);
  else table(doc, [{ h: 'Item ID', w: 1.6 }, { h: 'Description', w: 4 }, { h: 'Owner', w: 2 }, { h: 'Stock', w: 1, align: 'center' }, { h: 'Reorder at', w: 1.2, align: 'center' }],
    data.lowStock.map((i) => [i.itemId, i.description, i.owner, i.current, i.reorderLevel]));

  heading(doc, '5. Bikes');
  doc.font('Helvetica').fontSize(10).fillColor('#1c2b36').text(`${data.bikes.total} bikes registered. ${data.bikes.overdue} service${data.bikes.overdue === 1 ? ' is' : 's are'} overdue and ${data.bikes.soon} due within 14 days.`, 40);
  doc.moveDown(0.3);
  if (data.bikes.list.length) table(doc, [{ h: 'Tag', w: 0.8, align: 'center' }, { h: 'Bike', w: 3.2 }, { h: 'Owner', w: 2.4 }, { h: 'Last service', w: 1.5, align: 'center' }, { h: 'Next due', w: 1.5, align: 'center' }, { h: 'Status', w: 1.2, align: 'center' }],
    data.bikes.list.map((b) => [b.tag, b.name, b.owner, b.lastService || '-', b.next || '-', b.state === 'overdue' ? 'OVERDUE' : b.state === 'soon' ? 'Due soon' : b.state === 'ok' ? 'OK' : '-']),
    { redIf: (r, i) => i === 5 && r[5] === 'OVERDUE', size: 8 });

  heading(doc, '6. Container access (door log)');
  if (!data.doorByPerson.length) doc.font('Helvetica').fontSize(10).text('No entries or exits were logged this month.', 40);
  else table(doc, [{ h: 'Key holder', w: 5 }, { h: 'Log entries', w: 1.5, align: 'center' }], data.doorByPerson.map(([n, c]) => [n, c]));

  // Itemized detail
  doc.addPage(); doc.y = 50;
  heading(doc, 'Appendix A - Itemized stock by owner');
  const rowsOwner = [];
  data.byOwner.forEach((g) => {
    rowsOwner.push({ band: `${g.name}   |   ${g.skus} lines   |   closing ${g.closing} units` });
    g.items.forEach((i) => rowsOwner.push([i.itemId, i.description, i.category, [i.size, i.colour].filter(Boolean).join(' / '), i.opening, i.inQty, i.outQty, i.closing]));
  });
  table(doc, [{ h: 'Item ID', w: 1.5 }, { h: 'Description', w: 3.6 }, { h: 'Category', w: 2 }, { h: 'Size / colour', w: 1.7 }, { h: 'Open', w: 0.8, align: 'center' }, { h: 'In', w: 0.7, align: 'center' }, { h: 'Out', w: 0.7, align: 'center' }, { h: 'Close', w: 0.9, align: 'center', bold: true }], rowsOwner, { size: 8 });

  if (data.moveList.length) {
    heading(doc, 'Appendix B - Stock movements this month');
    table(doc, [{ h: 'Date', w: 1.5 }, { h: 'Item', w: 3.4 }, { h: 'Owner', w: 1.6 }, { h: 'Type', w: 2 }, { h: 'Qty', w: 0.8, align: 'center', bold: true }, { h: 'Request', w: 1.4 }],
      data.moveList.map((m) => [new Date(m.date).toLocaleDateString('en-GB'), `${m.itemId} - ${m.description}`, m.owner, m.type, (m.qty > 0 ? '+' : '') + m.qty, m.requestId]), { size: 8 });
  }
  if (data.requestList.length) {
    heading(doc, 'Appendix C - Request list');
    table(doc, [{ h: 'Request', w: 1.3 }, { h: 'Date', w: 1.3 }, { h: 'Type', w: 3.2 }, { h: 'Requester', w: 2.2 }, { h: 'Status', w: 2.4 }],
      data.requestList.map((q) => [q.id, new Date(q.date).toLocaleDateString('en-GB'), q.type, q.requester, q.status]), { size: 8 });
  }

  // Footer with page numbers
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.fillColor(GREY).font('Helvetica').fontSize(8)
      .text(`WSE Container Management System  |  ${data.period.label}  |  Page ${i + 1} of ${range.count}`, 40, doc.page.height - 36, { width: doc.page.width - 80, align: 'center', lineBreak: false });
  }

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

function reportSummaryHtml(data) {
  const T = data.totals;
  const ownerRows = data.byOwner.map((g) => `<tr><td>${g.name}</td><td align="center">${g.skus}</td><td align="center">${g.closing}</td></tr>`).join('');
  const lowStockRows = data.lowStock.map((i) => `<tr><td>${i.itemId}</td><td>${i.description}</td><td align="center">${i.current}</td></tr>`).join('');
  return `
    <p>Please find attached the container report for <strong>${data.period.label}</strong>.</p>
    <p>Stock closed at <strong>${T.closing} units</strong> (${T.inQty} received, ${T.outQty} issued). ${T.requests} request(s) were received and ${T.requestsCompleted} completed; ${T.openNow} remain open.</p>
    <h3>Stock by owner</h3>
    <table border="1" cellpadding="6" cellspacing="0"><tr><th>Owner</th><th>Lines</th><th>Units</th></tr>${ownerRows}</table>
    <h3>Low stock</h3>
    <table border="1" cellpadding="6" cellspacing="0"><tr><th>Item ID</th><th>Description</th><th>Stock</th></tr>${lowStockRows || '<tr><td colspan="3">None</td></tr>'}</table>
  `;
}

module.exports = { buildReportData, generateMonthlyReportPdf, reportSummaryHtml, REPORTS_DIR };
