// server/pdf.js
// Branded PDF generation: Inventory Request Form (IRF), waiver, maintenance report.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { REPORTS_DIR, restoreRequestFiles, persistFile } = require('./db');

const LOGO_PATH = path.join(__dirname, 'assets', 'logo.png');
const DARK = '#0f2a3d';
const ACCENT = '#2ea3f2';

function drawBanner(doc, subtitle) {
  const pageWidth = doc.page.width;
  doc.save();
  doc.rect(0, 0, pageWidth, 90).fill(DARK);
  if (fs.existsSync(LOGO_PATH)) {
    try {
      doc.image(LOGO_PATH, 40, 18, { height: 54 });
    } catch (e) { /* ignore bad logo */ }
  }
  doc.fillColor('#ffffff').fontSize(18).font('Helvetica-Bold')
    .text('WSE Container Management System', 110, 28, { width: pageWidth - 150 });
  doc.fillColor(ACCENT).fontSize(11).font('Helvetica')
    .text(subtitle || '', 110, 52, { width: pageWidth - 150 });
  doc.restore();
  doc.fillColor('#000000');
  doc.y = 110;
}

function drawSignatureLine(doc, label, name, signedAt, sigPath) {
  const startY = doc.y;
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#333333').text(label, { continued: false });
  doc.moveDown(0.2);
  if (sigPath && fs.existsSync(sigPath)) {
    try {
      doc.image(sigPath, doc.x, doc.y, { width: 160, height: 60 });
      doc.y += 62;
    } catch (e) {
      doc.font('Helvetica').fontSize(10).text('(signature on file)');
    }
  } else {
    doc.font('Helvetica').fontSize(10).fillColor('#999999').text('(not yet signed)');
    doc.fillColor('#000000');
  }
  doc.font('Helvetica').fontSize(9).fillColor('#555555')
    .text(`Name: ${name || '-'}`)
    .text(`Date/Time: ${signedAt ? new Date(signedAt).toLocaleString() : '-'}`);
  doc.fillColor('#000000');
  doc.moveDown(0.8);
  return startY;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function generateIRFPdf(request, itemLines) {
  const dir = REPORTS_DIR;
  ensureDir(dir);
  const filePath = path.join(dir, `IRF-${request.id}.pdf`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  drawBanner(doc, `Inventory Request Form — ${request.id}`);
  doc.moveDown(1);

  doc.fontSize(11).font('Helvetica-Bold').text('Request Details');
  doc.font('Helvetica').fontSize(10);
  doc.text(`Request Type: ${request.type || '-'}`);
  doc.text(`Requester: ${request.requesterName || '-'} (${request.requesterEmail || '-'})`);
  doc.text(`Event/Project: ${request.eventProject || '-'}`);
  doc.text(`Purpose: ${request.purpose || '-'}`);
  doc.text(`Required Date: ${request.requiredDate || '-'}`);
  doc.moveDown(0.8);

  doc.font('Helvetica-Bold').fontSize(11).text('Items Requested');
  doc.moveDown(0.3);
  (itemLines || []).forEach((line, i) => {
    doc.font('Helvetica').fontSize(10).text(
      `${i + 1}. ${line.itemId || ''} - ${line.description || ''} | Qty: ${line.quantity || ''}${line.size ? ' | Size: ' + line.size : ''}${line.colour ? ' | Colour: ' + line.colour : ''}`
    );
  });
  doc.moveDown(1);

  doc.font('Helvetica-Bold').fontSize(11).text('Approval Chain');
  doc.moveDown(0.4);
  drawSignatureLine(doc, '1. Requester Signature', request.requesterName, request.requesterSignedAt, request.requesterSignaturePath);
  drawSignatureLine(doc, '2. Approver Signature (Paola)', request.approverName, request.approverSignedAt, request.approverSignaturePath);
  drawSignatureLine(doc, '3. Container/Inventory Custodian (Prepared By)', request.managerName, request.managerSignedAt, request.managerSignaturePath);
  drawSignatureLine(doc, '4. Physical Count & Release (Chris)', request.chrisName, request.chrisSignedAt, request.chrisSignaturePath);

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

function generateWaiverPdf(request) {
  const dir = REPORTS_DIR;
  ensureDir(dir);
  const filePath = path.join(dir, `WAIVER-${request.id}.pdf`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  drawBanner(doc, `Personal / Non-Company Item Storage Waiver — ${request.id}`);
  doc.moveDown(1);
  doc.fontSize(10).font('Helvetica').text(
    `I, ${request.requesterName || ''}, confirm that the item(s) described below are my personal ` +
    `property (or third-party property I am responsible for) and are being stored temporarily inside the ` +
    'WSE container with the knowledge of the Container/Inventory Custodian. I understand that the company accepts no ' +
    'liability for loss, theft or damage to personal/non-company items while stored, and that items must be ' +
    'removed by the agreed date.'
  );
  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').text('Item Description: ');
  doc.font('Helvetica').text(request.itemDescription || '-');
  doc.font('Helvetica-Bold').text('Expected Removal Date: ');
  doc.font('Helvetica').text(request.expectedRemovalDate || '-');
  doc.moveDown(1);

  drawSignatureLine(doc, 'Requester Signature', request.requesterName, request.requesterSignedAt, request.waiverSignaturePath);
  drawSignatureLine(doc, 'Container/Inventory Custodian Signature (Confirms Physical Receipt of Item)', request.managerName, request.managerSignedAt, request.managerSignaturePath);

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

// Replacement/Exchange Form - used for the "Exchange" sub-type of the
// Giveaway/Merchandise Return or Exchange request. Signature chain skips
// Paola (per SOP change): Requester -> Container/Inventory Custodian (prepare) -> Chris
// (physical count & release).
function generateExchangeIRFPdf(request, itemLines) {
  const dir = REPORTS_DIR;
  ensureDir(dir);
  const filePath = path.join(dir, `EXCHANGE-${request.id}.pdf`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  drawBanner(doc, `Replacement / Exchange Form — ${request.id}`);
  doc.moveDown(1);

  doc.fontSize(11).font('Helvetica-Bold').text('Request Details');
  doc.font('Helvetica').fontSize(10);
  doc.text(`Requester: ${request.requesterName || '-'} (${request.requesterEmail || '-'})`);
  doc.text(`Reason: ${request.reason || '-'}`);
  doc.text(`Original Request ID: ${request.originalRequestId || '-'}`);
  doc.moveDown(0.8);

  doc.font('Helvetica-Bold').fontSize(11).text('Items');
  doc.moveDown(0.3);
  (itemLines || []).forEach((line, i) => {
    const label = line.lineType === 'replacement' ? 'Replacement Item' : 'Item Returned';
    doc.font('Helvetica').fontSize(10).text(
      `${i + 1}. [${label}] ${line.itemId || ''} - ${line.description || ''} | Qty: ${line.quantity || ''}${line.size ? ' | Size: ' + line.size : ''}${line.colour ? ' | Colour: ' + line.colour : ''}`
    );
  });
  doc.moveDown(1);

  doc.font('Helvetica-Bold').fontSize(11).text('Approval Chain');
  doc.moveDown(0.4);
  drawSignatureLine(doc, '1. Requester Signature', request.requesterName, request.requesterSignedAt, request.requesterSignaturePath);
  drawSignatureLine(doc, '2. Container/Inventory Custodian (Prepared By)', request.managerName, request.managerSignedAt, request.managerSignaturePath);
  drawSignatureLine(doc, '3. Physical Count & Release (Chris)', request.chrisName, request.chrisSignedAt, request.chrisSignaturePath);

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

// Key Holder Waiver Record - signed by the key holder/requester, Paola, and
// Shameera. No inventory movement is involved. Covers two sub-types:
//  - "Key Holder Waiver": a standing record of who holds authorized access.
//  - "Access Request": a one-off request to access the container for a
//    stated purpose/date.
function generateKeyHolderWaiverPdf(request) {
  const isAccessRequest = request.subType === 'Access Request';
  const title = isAccessRequest ? 'Container Access Request' : 'Key Holder Waiver Record';
  const dir = REPORTS_DIR;
  ensureDir(dir);
  const filePath = path.join(dir, `KEYHOLDER-${request.id}.pdf`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  drawBanner(doc, `${title} — ${request.id}`);
  doc.moveDown(1);
  if (isAccessRequest) {
    doc.fontSize(10).font('Helvetica').text(
      `This confirms that ${request.requesterName || ''} requested authorized physical access to the WSE ` +
      'container for the purpose and date stated below. Access must be used only for legitimate company ' +
      'purposes and in line with the container\'s security procedures.'
    );
  } else {
    doc.fontSize(10).font('Helvetica').text(
      `This confirms that ${request.requesterName || ''} has been granted authorized physical access to the WSE ` +
      'container and holds a key/access credential to it. The key holder agrees to keep the container secured, to ' +
      'report any loss of access immediately, and to use container access only for legitimate company purposes.'
    );
  }
  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').text(isAccessRequest ? 'Requester: ' : 'Key Holder: '); doc.font('Helvetica').text(request.requesterName || '-');
  doc.font('Helvetica-Bold').text('Role / Department: '); doc.font('Helvetica').text(request.role || '-');
  if (isAccessRequest) {
    doc.font('Helvetica-Bold').text('Purpose: '); doc.font('Helvetica').text(request.purpose || '-');
    doc.font('Helvetica-Bold').text('Date Required: '); doc.font('Helvetica').text(request.requiredDate || '-');
  } else {
    doc.font('Helvetica-Bold').text('Reason for Access: '); doc.font('Helvetica').text(request.accessReason || '-');
    doc.font('Helvetica-Bold').text('Date Access Granted: '); doc.font('Helvetica').text(request.accessDate || '-');
  }
  doc.moveDown(1);

  doc.font('Helvetica-Bold').fontSize(11).text('Signatures');
  doc.moveDown(0.4);
  drawSignatureLine(doc, isAccessRequest ? '1. Requester Signature' : '1. Key Holder Signature', request.requesterName, request.requesterSignedAt, request.requesterSignaturePath);
  drawSignatureLine(doc, '2. Approved By (Paola)', request.approverName, request.approverSignedAt, request.approverSignaturePath);
  drawSignatureLine(doc, '3. Witnessed By (Shameera)', request.shameeraName, request.shameeraSignedAt, request.shameeraSignaturePath);

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

function generateMaintenanceReportPdf(request) {
  const dir = REPORTS_DIR;
  ensureDir(dir);
  const filePath = path.join(dir, `MAINT-${request.id}.pdf`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);

  drawBanner(doc, `Maintenance / Damage / Safety Report — ${request.id}`);
  doc.moveDown(1);
  doc.fontSize(10).font('Helvetica');
  doc.text(`Reported by: ${request.requesterName || '-'}`);
  doc.text(`Category: ${request.maintenanceCategory || '-'}`);
  doc.text(`Description: ${request.description || '-'}`);
  doc.text(`Status: ${request.maintenanceStatus || '-'}`);
  if (request.completionComment) doc.text(`Completion comment: ${request.completionComment}`);
  if (Array.isArray(request.maintenanceLog) && request.maintenanceLog.length) {
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').text('Action history');
    doc.font('Helvetica');
    for (const h of request.maintenanceLog) {
      doc.text(`${new Date(h.at).toLocaleString()} - ${h.status}${h.by ? ' (' + h.by + ')' : ''}${h.contractor ? ' - Contractor: ' + h.contractor : ''}${h.expectedDate ? ' - Expected: ' + h.expectedDate : ''}${h.comment ? ' - ' + h.comment : ''}`);
    }
  }
  doc.moveDown(1);

  drawSignatureLine(doc, 'Requester Signature', request.requesterName, request.requesterSignedAt, request.requesterSignaturePath);
  drawSignatureLine(doc, 'Contractor Signature (if any)', request.contractorName, request.contractorSignedAt, request.contractorSignaturePath);
  drawSignatureLine(doc, 'Container/Inventory Custodian Signature', request.managerName, request.managerSignedAt, request.managerSignaturePath);

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

// Signatures are drawn into the PDFs hours or days after they were captured, and
// finished PDFs are downloaded again later. In database mode, before drawing we
// restore any signature file that a restart removed from local disk, and after
// writing we store the finished PDF permanently.
function durable(fn) {
  return async (request, ...rest) => {
    const restored = await restoreRequestFiles(request);
    const filePath = await fn(restored, ...rest);
    persistFile(filePath, 'application/pdf');
    return filePath;
  };
}

module.exports = {
  drawBanner,
  drawSignatureLine,
  generateIRFPdf: durable(generateIRFPdf),
  generateExchangeIRFPdf: durable(generateExchangeIRFPdf),
  generateWaiverPdf: durable(generateWaiverPdf),
  generateKeyHolderWaiverPdf: durable(generateKeyHolderWaiverPdf),
  generateMaintenanceReportPdf: durable(generateMaintenanceReportPdf)
};
