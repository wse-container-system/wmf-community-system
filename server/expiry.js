// Expiry (best-before) status for items such as energy drinks.
// Expired = date has passed. Expiring soon = within EXPIRY_WARN_DAYS (default 60). Valid = later. No date = not entered.
const WARN_DAYS = Number(process.env.EXPIRY_WARN_DAYS) || 60;
function expiryInfo(item, today = new Date()) {
  const d = String((item && item.expiryDate) || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { expiryDate: '', expiryStatus: 'No date', daysToExpiry: null };
  const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const [y, m, dd] = d.split('-').map(Number);
  const days = Math.round((Date.UTC(y, m - 1, dd) - t0) / 86400000);
  return { expiryDate: d, daysToExpiry: days, expiryStatus: days < 0 ? 'Expired' : days <= WARN_DAYS ? 'Expiring soon' : 'Valid' };
}
function isExpiryItem(item) { return !!item && (item.subCategory === 'Energy Drinks' || !!item.expiryDate); }
module.exports = { expiryInfo, isExpiryItem, WARN_DAYS };
