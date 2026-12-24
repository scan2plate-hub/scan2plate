/* =========================================================
   RETAIL CORE: rules of the retail / clothing-store application, no I/O.
   Shared by the backend (enforces them) and the dashboard (previews them).

   A product (e.g. "Slim fit shirt") has VARIANTS (size / colour), each with
   its own SKU, optional barcode, selling price (GST-inclusive), cost and
   stock. Stock lives on the variant. GST is set per product by the owner;
   this file does not hard-code apparel slabs because they change.
========================================================= */
import { toPaise, toRupees, GST_RATES } from "./billing-core.js?v=s2p-69fedba253bb";
export * from "./billing-core.js?v=s2p-69fedba253bb";

export const MAX_VARIANTS = 60;
export const RETURN_WINDOW_DAYS = 30;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : NaN; };
const whole = value => { const n = Number(value); return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : NaN; };

export function validateProduct(input = {}) {
  const errors = [];
  const name = text(input.name, 120);
  if (name.length < 2) errors.push("Enter the product name.");
  const gstPercent = Number(input.gstPercent ?? 5);
  if (!GST_RATES.includes(gstPercent)) errors.push(`GST must be one of ${GST_RATES.join(", ")}%.`);
  const rawVariants = Array.isArray(input.variants) ? input.variants : [];
  if (!rawVariants.length) errors.push("Add at least one size/colour variant.");
  if (rawVariants.length > MAX_VARIANTS) errors.push(`A product can have at most ${MAX_VARIANTS} variants.`);
  const seenSku = new Set(), seenCode = new Set();
  const variants = [];
  rawVariants.forEach((raw, i) => {
    const label = `Variant ${i + 1}`;
    const sku = text(raw.sku, 40).toUpperCase();
    if (!/^[A-Z0-9._-]{2,40}$/.test(sku)) errors.push(`${label}: SKU must be 2-40 letters, digits, dot, dash or underscore.`);
    if (seenSku.has(sku)) errors.push(`${label}: SKU ${sku} is used twice.`);
    seenSku.add(sku);
    const barcode = text(raw.barcode, 40);
    if (barcode && !/^[A-Za-z0-9._-]+$/.test(barcode)) errors.push(`${label}: barcode may contain letters, digits, dot, dash and underscore only.`);
    if (barcode) { if (seenCode.has(barcode)) errors.push(`${label}: barcode ${barcode} is used twice.`); seenCode.add(barcode); }
    const price = money(raw.price);
    if (Number.isNaN(price) || price <= 0) errors.push(`${label}: enter a selling price.`);
    const cost = raw.cost === undefined || raw.cost === "" ? 0 : money(raw.cost);
    if (Number.isNaN(cost)) errors.push(`${label}: cost must be a valid amount.`);
    const reorderLevel = raw.reorderLevel === undefined || raw.reorderLevel === "" ? 2 : whole(raw.reorderLevel);
    if (Number.isNaN(reorderLevel)) errors.push(`${label}: reorder level must be a whole number.`);
    variants.push({ sku, barcode, size: text(raw.size, 20), color: text(raw.color, 30), price, cost, reorderLevel });
  });
  return {
    ok: errors.length === 0, errors,
    value: { name, brand: text(input.brand, 60), category: text(input.category, 60), hsn: text(input.hsn, 10), gstPercent, active: input.active !== false, variants }
  };
}

export function validatePurchaseLine(line = {}) {
  const errors = [];
  const qty = whole(line.qty);
  if (Number.isNaN(qty) || qty < 1) errors.push("Quantity must be a whole number of at least 1.");
  const cost = money(line.cost);
  if (Number.isNaN(cost)) errors.push("Enter a valid cost.");
  const sku = text(line.sku, 40).toUpperCase();
  if (!sku) errors.push("Choose the variant.");
  return { ok: errors.length === 0, errors, value: { productId: text(line.productId, 60), sku, qty, cost } };
}

/** "Slim shirt - M / Blue" */
export function variantLabel(product, variant) {
  const bits = [variant.size, variant.color].filter(Boolean).join(" / ");
  return bits ? `${product.name} - ${bits}` : product.name;
}

export function findVariant(product, sku) {
  return (product.variants || []).find(v => v.sku === sku) || null;
}

export function totalStock(product) {
  return (product.variants || []).reduce((n, v) => n + Number(v.stock || 0), 0);
}

export function lowStockVariants(products) {
  const out = [];
  for (const p of products) {
    if (p.active === false) continue;
    for (const v of p.variants || []) if (Number(v.stock || 0) <= Number(v.reorderLevel ?? 2)) out.push({ productId: p.id, name: variantLabel(p, v), sku: v.sku, stock: Number(v.stock || 0), reorderLevel: Number(v.reorderLevel ?? 2) });
  }
  return out.sort((a, b) => a.stock - b.stock);
}

/** Refund for `qty` units of a sold line: that share of what the customer actually paid, in paise-exact rupees. */
export function refundForLine(line, qty) {
  const perUnit = toPaise(line.net) / line.qty;
  return toRupees(Math.round(perUnit * qty));
}

/** How many units of a sold line can still be returned. */
export function returnableQty(line) {
  return Math.max(0, Number(line.qty) - Number(line.returnedQty || 0));
}

export function withinReturnWindow(saleDate, today, days = RETURN_WINDOW_DAYS) {
  const diff = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${saleDate}T00:00:00Z`)) / 86_400_000);
  return diff >= 0 && diff <= days;
}
