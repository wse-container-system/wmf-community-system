// server/categories.js
// ONE standard list of inventory categories. The catalog, the "Add Item" /
// Stock In forms and the "Request Available Inventory" filter all use this
// same list, so they can never drift apart again.
//
// To add or rename a category later, edit STANDARD_CATEGORIES (and, if old
// spellings exist, add them to CATEGORY_MAP). Nothing else needs to change.

// Two levels:
//   Category      = the broad group (e.g. Merchandise)
//   Sub Category  = the actual product type (e.g. Jersey, Socks)
// CATEGORY_GROUPS below is the ONLY place that says which sub category belongs
// to which category. To move a product type, edit it there and nothing else.
const CATEGORY_GROUPS = {
  'Merchandise': ['Jersey', 'Bib Shorts', 'Shorts', 'Suit', 'Vest', 'Warmers', 'Gloves', 'Socks',
    'Rashguard', 'Bra', 'Pants & Leggings', 'Sweatshirt & Fleece', 'T-Shirt', 'Polo Shirt', 'Shirt', 'Abaya'],
  'Accessories & Gear': ['Helmet', 'Cap', 'Glasses', 'Bags', 'Bottles', 'Towels', 'Accessories'],
  'Bicycles & Parts': ['Bicycle', 'Bike Parts'],
  'Event & Branding': ['Branding Materials', 'Event Equipment', 'Yoga Equipment'],
  'Consumables': ['Energy Drinks'],
  'Office & Stationery': ['Office & Stationery'],
  // Company property that staff may BORROW (not given away): bikes 1-15 and loan helmets.
  'Staff Loan Equipment': ['Loan Bike', 'Loan Helmet'],
  'Other': ['Other']
};
const TOP_CATEGORIES = Object.keys(CATEGORY_GROUPS);
const SUB_TO_CATEGORY = {};
for (const [cat, subs] of Object.entries(CATEGORY_GROUPS)) for (const sub of subs) SUB_TO_CATEGORY[sub] = cat;

// The flat list of product types (Sub Categories).
const STANDARD_CATEGORIES = [
  // Cycling kit & apparel
  'Jersey', 'Bib Shorts', 'Shorts', 'Suit', 'Vest', 'Warmers', 'Gloves', 'Socks',
  'Rashguard', 'Bra', 'Pants & Leggings', 'Sweatshirt & Fleece', 'T-Shirt',
  'Polo Shirt', 'Shirt', 'Abaya',
  // Accessories & gear
  'Helmet', 'Cap', 'Glasses', 'Bags', 'Bottles', 'Towels', 'Accessories',
  // Bikes
  'Bicycle', 'Bike Parts',
  // Event, branding & consumables
  'Branding Materials', 'Event Equipment', 'Yoga Equipment', 'Energy Drinks',
  'Office & Stationery',
  // Staff loan equipment
  'Loan Bike', 'Loan Helmet',
  // Fallback
  'Other'
];

// Every spelling/variant that exists (or is likely to be typed) -> standard name.
// Keys are lower-case; lookups are case-insensitive.
const CATEGORY_MAP = {
  'jersey': 'Jersey', 'jersey shirt': 'Jersey', 'jersey light': 'Jersey',
  'jersey - bodysuit': 'Suit', 'suit': 'Suit',
  'bibshort': 'Bib Shorts', 'bibshorts': 'Bib Shorts', 'bib-shorts': 'Bib Shorts', 'bib shorts': 'Bib Shorts', 'bib short': 'Bib Shorts',
  'shorts': 'Shorts', 'short pants': 'Shorts',
  'vest': 'Vest',
  'warmer': 'Warmers', 'warmers': 'Warmers', 'arm warmer': 'Warmers', 'leg warmer': 'Warmers',
  'gloves': 'Gloves', 'socks': 'Socks',
  'rashguard': 'Rashguard', 'rashguard olaian': 'Rashguard',
  'bra': 'Bra', 'bra top': 'Bra',
  'pants': 'Pants & Leggings', 'leggings': 'Pants & Leggings', 'pants & leggings': 'Pants & Leggings',
  'sweatshirt': 'Sweatshirt & Fleece', 'hoodie': 'Sweatshirt & Fleece', 'fleece long sleeves': 'Sweatshirt & Fleece', 'sweatshirt & fleece': 'Sweatshirt & Fleece',
  't-shirt': 'T-Shirt', 'tshirt': 'T-Shirt', 't shirt': 'T-Shirt',
  'polo': 'Polo Shirt', 'polo shirt': 'Polo Shirt',
  'button down': 'Shirt', 'shirt': 'Shirt',
  'abaya': 'Abaya',
  'helmet': 'Helmet', 'cap': 'Cap', 'glasses': 'Glasses',
  'bag': 'Bags', 'bags': 'Bags', 'mussette': 'Bags', 'musette': 'Bags',
  'bottles': 'Bottles', 'bottle': 'Bottles', 'water bottle': 'Bottles',
  'towels': 'Towels', 'towel': 'Towels',
  'wristband': 'Accessories', 'mask': 'Accessories', 'ring': 'Accessories', 'aero cover shoes': 'Accessories',
  'cover': 'Accessories', 'bicycle cover': 'Accessories', 'accessories': 'Accessories',
  'bicycle': 'Bicycle', 'bicycles': 'Bicycle',
  'parts': 'Bike Parts', 'wheelset': 'Bike Parts', 'bike computer': 'Bike Parts', 'lights': 'Bike Parts', 'bike parts': 'Bike Parts', 'spare parts': 'Bike Parts',
  'branding': 'Branding Materials', 'branding materials': 'Branding Materials',
  'chair': 'Event Equipment', 'trolley': 'Event Equipment', 'display rack': 'Event Equipment', 'food cabinet': 'Event Equipment',
  'clothes stand': 'Event Equipment', 'screen': 'Event Equipment', 'board': 'Event Equipment', 'radio': 'Event Equipment',
  'activation items': 'Event Equipment', 'floor bike stand': 'Event Equipment', 'event equipment': 'Event Equipment',
  'yoga mats': 'Yoga Equipment', 'yoga blocks': 'Yoga Equipment', 'yoga equipment': 'Yoga Equipment',
  'energy drink': 'Energy Drinks', 'energy drinks': 'Energy Drinks',
  'ballpen': 'Office & Stationery', 'agenda': 'Office & Stationery', 'files': 'Office & Stationery', 'toner': 'Office & Stationery',
  'office & stationery': 'Office & Stationery',
  'other': 'Other'
};

// The 6 items that were "Uncategorised" in the Excel are decided one by one
// from their descriptions (used only by the one-time clean-up).
const ITEM_OVERRIDES = {
  'GEN-001': 'Jersey',            // collected jerseys for the Swap-before-you-buy donation
  'GEN-002': 'Event Equipment',   // cleaning consumables - bucket
  'GEN-003': 'Event Equipment',   // workstand - UTA TEAM
  'GEN-004': 'Event Equipment',   // activity cones
  'GEN-005': 'Yoga Equipment',    // yoga mats
  'GEN-006': 'Event Equipment'    // agility test
};

function normalizeCategory(raw, itemId) {
  const key = String(raw == null ? '' : raw).trim().toLowerCase();
  if (itemId && ITEM_OVERRIDES[itemId] && (!key || key === 'uncategorised' || key === 'uncategorized')) {
    return ITEM_OVERRIDES[itemId];
  }
  if (!key || key === 'uncategorised' || key === 'uncategorized') return 'Other';
  if (CATEGORY_MAP[key]) return CATEGORY_MAP[key];
  const exact = STANDARD_CATEGORIES.find((c) => c.toLowerCase() === key);
  return exact || null; // null = not a recognised category
}

// Sub Category (product type) from any spelling -> standard name, or null.
function normalizeSubCategory(raw, itemId) {
  if (!String(raw == null ? '' : raw).trim()) return null; // blank = not given
  return normalizeCategory(raw, itemId);
}

function normalizeTopCategory(raw) {
  const key = String(raw == null ? '' : raw).trim().toLowerCase();
  return TOP_CATEGORIES.find((c) => c.toLowerCase() === key) || null;
}

// Works out { category, subCategory } for an item from whatever it has.
// - old data: category held the product type ("Jersey")  -> sub = Jersey, category = Merchandise
// - new data: category = Merchandise, subCategory = Jersey
// Returns subCategory '' only if a top category is known but no product type.
function classify(rawCategory, rawSub, itemId) {
  const top = normalizeTopCategory(rawCategory);
  let sub = normalizeSubCategory(rawSub, itemId);
  if (!sub) {
    // old-style: the category field held the product type itself
    const alt = normalizeSubCategory(rawCategory, itemId);
    if (alt && (!top || SUB_TO_CATEGORY[alt] === top)) sub = alt;
  }
  if (sub) return { category: SUB_TO_CATEGORY[sub], subCategory: sub };
  if (top) return { category: top, subCategory: '' };
  return { category: 'Other', subCategory: 'Other' };
}

function isStandardCategory(c) {
  return STANDARD_CATEGORIES.includes(c);
}

// Known typo in the source data.
const OWNER_FIXES = { 'colngao caffe': 'Colnago Caffe' };
function normalizeOwner(raw) {
  const o = String(raw == null ? '' : raw).trim();
  return OWNER_FIXES[o.toLowerCase()] || o;
}

module.exports = { CATEGORY_GROUPS, TOP_CATEGORIES, SUB_TO_CATEGORY, normalizeSubCategory, normalizeTopCategory, classify, STANDARD_CATEGORIES, CATEGORY_MAP, ITEM_OVERRIDES, normalizeCategory, isStandardCategory, normalizeOwner };
