// server/excelExport.js
// Regenerates a "live" Excel workbook that mirrors current app data.
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const db = require('./db');
const { expiryInfo } = require('./expiry');

const EXPORTS_DIR = db.EXPORTS_DIR; // lives under the permanent data folder
const EXPORT_PATH = path.join(EXPORTS_DIR, 'WSE_Live_Inventory.xlsx');

async function regenerateLiveExcel() {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'WSE Container Management System';
  workbook.created = new Date();

  const items = db.getItems();
  const movements = db.getMovements();
  const requests = db.getRequests();

  // Item Catalog
  const catalogSheet = workbook.addWorksheet('Item_Catalog');
  catalogSheet.columns = [
    { header: 'Item ID', key: 'itemId', width: 14 },
    { header: 'Description', key: 'description', width: 32 },
    { header: 'Category', key: 'category', width: 18 },
    { header: 'Sub Category', key: 'subCategory', width: 18 },
    { header: 'Owner', key: 'owner', width: 16 },
    { header: 'Brand', key: 'brand', width: 14 },
    { header: 'Size', key: 'size', width: 10 },
    { header: 'Colour', key: 'colour', width: 12 },
    { header: 'Location', key: 'location', width: 18 },
    { header: 'Reorder Level', key: 'reorderLevel', width: 14 },
    { header: 'Current Stock', key: 'stock', width: 14 },
    { header: 'Last Movement Date', key: 'lastMovement', width: 20 },
    { header: 'Expiry Date', key: 'expiryDate', width: 14 },
    { header: 'Expiry Status', key: 'expiryStatus', width: 16 }
  ];
  items.forEach((i) => {
    catalogSheet.addRow({
      itemId: i.itemId,
      description: i.description,
      category: i.category,
      subCategory: i.subCategory || '',
      owner: i.owner,
      brand: i.brand || '',
      size: i.size || '',
      colour: i.colour || '',
      location: i.location || '',
      reorderLevel: i.reorderLevel ?? '',
      stock: db.currentStock(i.itemId),
      lastMovement: db.lastMovementDate(i.itemId) || '',
      expiryDate: expiryInfo(i).expiryDate,
      expiryStatus: (i.subCategory === 'Energy Drinks' || i.expiryDate) ? expiryInfo(i).expiryStatus : ''
    });
  });
  catalogSheet.getRow(1).font = { bold: true };

  // Movement Log
  const moveSheet = workbook.addWorksheet('Movement_Log');
  moveSheet.columns = [
    { header: 'Movement ID', key: 'movementId', width: 22 },
    { header: 'Date', key: 'date', width: 20 },
    { header: 'Item ID', key: 'itemId', width: 14 },
    { header: 'Type', key: 'type', width: 22 },
    { header: 'Previous Qty', key: 'previousQty', width: 13 },
    { header: 'Quantity Change', key: 'quantityChange', width: 16 },
    { header: 'New Qty', key: 'newQty', width: 10 },
    { header: 'Request ID', key: 'requestId', width: 12 },
    { header: 'Performed By', key: 'performedBy', width: 18 },
    { header: 'Notes', key: 'notes', width: 30 }
  ];
  movements.forEach((m) => moveSheet.addRow(m));
  moveSheet.getRow(1).font = { bold: true };

  // Requests Log
  const reqSheet = workbook.addWorksheet('Requests_Log');
  reqSheet.columns = [
    { header: 'Request ID', key: 'id', width: 12 },
    { header: 'Type', key: 'type', width: 30 },
    { header: 'Requester', key: 'requesterName', width: 20 },
    { header: 'Email', key: 'requesterEmail', width: 26 },
    { header: 'Status', key: 'status', width: 18 },
    { header: 'Created At', key: 'createdAt', width: 20 }
  ];
  requests.forEach((r) => reqSheet.addRow(r));
  reqSheet.getRow(1).font = { bold: true };

  // Bike register and service history
  const bikes = db.getBikes();
  const bikeSheet = workbook.addWorksheet('Bike_Register');
  bikeSheet.columns = [
    { header: 'Tag number', key: 'bikeId', width: 14 }, { header: 'Brand', key: 'brand', width: 14 },
    { header: 'Model', key: 'model', width: 18 }, { header: 'Size', key: 'size', width: 10 },
    { header: 'Colour', key: 'colour', width: 12 }, { header: 'Serial number', key: 'serialNumber', width: 18 },
    { header: 'Location', key: 'location', width: 18 }, { header: 'Owner', key: 'owner', width: 16 },
    { header: 'Status', key: 'status', width: 14 }, { header: 'Last service', key: 'last', width: 14 },
    { header: 'Next service due', key: 'next', width: 16 }, { header: 'Notes', key: 'notes', width: 30 }
  ];
  const svcSheet = workbook.addWorksheet('Bike_Service_Log');
  svcSheet.columns = [
    { header: 'Tag number', key: 'bikeId', width: 14 }, { header: 'Service date', key: 'date', width: 14 },
    { header: 'Type', key: 'type', width: 16 }, { header: 'Reported fault', key: 'reportedFault', width: 26 },
    { header: 'Work done', key: 'workDone', width: 36 }, { header: 'Parts used', key: 'partsUsed', width: 22 },
    { header: 'Mechanic / provider', key: 'mechanic', width: 20 }, { header: 'Condition after', key: 'conditionAfter', width: 16 },
    { header: 'Follow-up', key: 'followUp', width: 24 }, { header: 'Next service date', key: 'nextServiceDate', width: 16 },
    { header: 'Logged by', key: 'loggedBy', width: 12 }
  ];
  bikes.forEach((b) => {
    const sv = [...(b.services || [])].sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const nextS = sv.find((s) => s.nextServiceDate);
    bikeSheet.addRow({ ...b, last: sv[0] ? sv[0].date : '', next: nextS ? nextS.nextServiceDate : '' });
    sv.forEach((s) => svcSheet.addRow({ bikeId: b.bikeId, ...s }));
  });
  const doorSheet = workbook.addWorksheet('Door_Log');
  doorSheet.columns = [
    { header: 'Date and time (Dubai)', key: 'when', width: 22 }, { header: 'Name', key: 'name', width: 22 },
    { header: 'Action', key: 'direction', width: 10 }, { header: 'Purpose', key: 'purpose', width: 26 },
    { header: 'Details / note', key: 'note', width: 40 }
  ];
  db.getDoorLog().sort((x, y) => String(y.at).localeCompare(String(x.at))).forEach((e) => doorSheet.addRow({
    ...e, when: new Date(e.at).toLocaleString('en-GB', { timeZone: 'Asia/Dubai' })
  }));
  doorSheet.getRow(1).font = { bold: true };
  bikeSheet.getRow(1).font = { bold: true };
  svcSheet.getRow(1).font = { bold: true };

  // README
  const readme = workbook.addWorksheet('README');
  readme.getColumn(1).width = 100;
  readme.addRow(['WSE Container Management System - Live Inventory Export']);
  readme.addRow([`Generated: ${new Date().toLocaleString()}`]);
  readme.addRow(['']);
  readme.addRow(['This file regenerates automatically every time inventory changes in the web app.']);
  readme.addRow(['It is NOT automatically pushed to the finance team SharePoint file.']);
  readme.addRow(['To sync automatically to SharePoint, Power Automate or the Microsoft Graph API would be required.']);
  readme.getRow(1).font = { bold: true, size: 13 };

  await workbook.xlsx.writeFile(EXPORT_PATH);
  return EXPORT_PATH;
}

module.exports = { regenerateLiveExcel, EXPORT_PATH };
