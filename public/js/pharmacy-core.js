/* =========================================================
   PHARMACY CORE: the rules of the pharmacy application, with no I/O.

   Shared by the backend (which enforces them) and the dashboard (which
   previews them), so the bill a cashier sees is the bill the server writes.

   Money is handled in integer paise inside this file and returned as
   rupees with two decimals, so 0.1 + 0.2 style drift cannot reach an
   invoice. Prices are GST-inclusive MRPs, as medicines are sold in India.
========================================================= */

export const SCHEDULES = ["OTC", "H", "H1", "X"];          // anything other than OTC requires a prescription on the bill
export const PAYMENT_MODES = ["cash", "upi", "card", "credit"];
export const GST_RATES = [0, 5, 12, 18, 28];
export const EXPIRY_WARNING_DAYS = 60;
export const CASHIER_MAX_DISCOUNT_PERCENT = 10;

export const toPaise = rupees => Math.round(Number(rupees) * 100);
export const toRupees = paise => Math.round(paise) / 100;

/* ---------- dates (India Standard Time) ---------- */

export function todayIST(now = new Date()) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Indian financial year of a YYYY-MM-DD date: April to March, e.g. "2026-27". */
export function financialYear(dateStr) {
  const [year, month] = String(dateStr).split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

export function invoiceNumber(prefix, fy, sequence) {
  return `${prefix}/${fy}/${String(sequence).padStart(5, "0")}`;
}

/** "2027-03", "03/2027" or "2027-03-15" -> the last day of that month, or the date itself. */
export function normalizeExpiry(value) {
  const text = String(value || "").trim();
  let year, month, day;
  let m;
  if ((m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/))) [, year, month, day] = m;
  else if ((m = text.match(/^(\d{4})-(\d{2})$/))) { [, year, month] = m; }
  else if ((m = text.match(/^(\d{1,2})\/(\d{4})$/))) { [, month, year] = m; month = month.padStart(2, "0"); }
  else return null;
  const y = Number(year), mo = Number(month);
  if (mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const d = day ? Number(day) : last;
  if (d < 1 || d > last) return null;
  return `${year}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function daysUntil(dateStr, today) {
  return Math.round((Date.parse(`${dateStr}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** A batch is sellable through the last day of its expiry date. */
export function expiryStatus(expiry, today, warnDays = EXPIRY_WARNING_DAYS) {
  const days = daysUntil(expiry, today);
  if (days < 0) return "expired";
  return days <= warnDays ? "expiring" : "ok";
}

/* ---------- stock ---------- */

/**
 * First-expiry-first-out. Takes sellable (not expired, quantity > 0) batches in
 * order of expiry and returns how each covers `qty`. `shortfall` is what could
 * not be covered; a non-zero shortfall means the sale must be refused.
 */
export function allocateFEFO(batches, qty, today) {
  const sellable = batches
    .filter(b => Number(b.qty) > 0 && daysUntil(b.expiry, today) >= 0)
    .sort((a, b) => a.expiry.localeCompare(b.expiry) || String(a.id).localeCompare(String(b.id)));
  const allocations = [];
  let remaining = qty;
  for (const batch of sellable) {
    if (remaining <= 0) break;
    const take = Math.min(Number(batch.qty), remaining);
    allocations.push({ batchId: batch.id, batchNo: batch.batchNo, expiry: batch.expiry, qty: take, purchasePrice: Number(batch.purchasePrice) || 0 });
    remaining -= take;
  }
  return { allocations, shortfall: remaining };
}

export function stockAlerts(medicines, batches, today) {
  const lowStock = medicines.filter(m => m.active !== false && Number(m.totalStock || 0) <= Number(m.reorderLevel || 0))
    .map(m => ({ id: m.id, name: m.name, totalStock: Number(m.totalStock || 0), reorderLevel: Number(m.reorderLevel || 0) }));
  const expiring = [], expired = [];
  for (const b of batches) {
    if (!(Number(b.qty) > 0)) continue;
    const status = expiryStatus(b.expiry, today);
    if (status === "expired") expired.push(b);
    else if (status === "expiring") expiring.push(b);
  }
  expiring.sort((a, b) => a.expiry.localeCompare(b.expiry));
  expired.sort((a, b) => a.expiry.localeCompare(b.expiry));
  return { lowStock, expiring, expired };
}

/* ---------- GST and bill totals ---------- */

/** Split a GST-inclusive amount (paise) into taxable value and tax; CGST = SGST. */
export function gstSplit(inclusivePaise, gstPercent) {
  const rate = Number(gstPercent) || 0;
  const taxable = Math.round(inclusivePaise * 100 / (100 + rate));
  const tax = inclusivePaise - taxable;
  const cgst = Math.floor(tax / 2);
  return { taxable, tax, cgst, sgst: tax - cgst };
}

/**
 * Price a bill. `lines`: [{ mrp, qty, gstPercent, discountPercent }] with mrp in
 * rupees, tax-inclusive. `billDiscountPercent` applies after line discounts.
 * Everything is derived from these inputs; nothing is taken from the client's
 * own arithmetic.
 */
export function computeBill(lines, { billDiscountPercent = 0 } = {}) {
  const billPct = Math.min(100, Math.max(0, Number(billDiscountPercent) || 0));
  let gross = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0;
  const priced = lines.map(line => {
    const lineGross = toPaise(line.mrp) * line.qty;
    const linePct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
    const afterLine = lineGross - Math.round(lineGross * linePct / 100);
    const net = afterLine - Math.round(afterLine * billPct / 100);
    const split = gstSplit(net, line.gstPercent);
    gross += lineGross; discount += lineGross - net;
    taxable += split.taxable; cgst += split.cgst; sgst += split.sgst;
    return { ...line, gross: toRupees(lineGross), discount: toRupees(lineGross - net), net: toRupees(net), taxable: toRupees(split.taxable), cgst: toRupees(split.cgst), sgst: toRupees(split.sgst) };
  });
  const exact = taxable + cgst + sgst;
  const total = Math.round(exact / 100) * 100;                  // round off to the nearest rupee
  return {
    lines: priced,
    totals: {
      subtotal: toRupees(gross), discount: toRupees(discount), taxable: toRupees(taxable),
      cgst: toRupees(cgst), sgst: toRupees(sgst), roundOff: toRupees(total - exact), total: toRupees(total)
    }
  };
}

/* ---------- validation ---------- */

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : NaN; };
const whole = value => { const n = Number(value); return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : NaN; };

export function validateMedicine(input = {}) {
  const errors = [];
  const name = text(input.name, 120);
  if (name.length < 2) errors.push("Enter the medicine name.");
  const mrp = money(input.mrp);
  if (Number.isNaN(mrp) || mrp <= 0) errors.push("Enter a valid MRP.");
  const gstPercent = Number(input.gstPercent ?? 12);
  if (!GST_RATES.includes(gstPercent)) errors.push(`GST must be one of ${GST_RATES.join(", ")}%.`);
  const schedule = text(input.schedule || "OTC", 6).toUpperCase();
  if (!SCHEDULES.includes(schedule)) errors.push("Choose a valid drug schedule.");
  const reorderLevel = input.reorderLevel === undefined || input.reorderLevel === "" ? 10 : whole(input.reorderLevel);
  if (Number.isNaN(reorderLevel)) errors.push("Reorder level must be a whole number.");
  const barcode = text(input.barcode, 40);
  if (barcode && !/^[A-Za-z0-9._-]+$/.test(barcode)) errors.push("Barcode may contain letters, digits, dot, dash and underscore only.");
  const value = {
    name, genericName: text(input.genericName, 120), manufacturer: text(input.manufacturer, 80), category: text(input.category, 60),
    form: text(input.form, 30), strength: text(input.strength, 40), packSize: text(input.packSize, 30), hsn: text(input.hsn, 10),
    mrp, gstPercent, schedule, rxRequired: schedule !== "OTC" || input.rxRequired === true,
    reorderLevel, barcode, active: input.active !== false
  };
  return { ok: errors.length === 0, errors, value };
}

export function validatePurchaseLine(line = {}, today) {
  const errors = [];
  const qty = whole(line.qty);
  if (Number.isNaN(qty) || qty < 1) errors.push("Quantity must be a whole number of at least 1.");
  const purchasePrice = money(line.purchasePrice);
  if (Number.isNaN(purchasePrice)) errors.push("Enter a valid purchase price.");
  const mrp = money(line.mrp);
  if (Number.isNaN(mrp) || mrp <= 0) errors.push("Enter a valid MRP for the batch.");
  const batchNo = text(line.batchNo, 40);
  if (!batchNo) errors.push("Enter the batch number.");
  const expiry = normalizeExpiry(line.expiry);
  if (!expiry) errors.push("Enter the expiry as MM/YYYY or YYYY-MM.");
  else if (today && daysUntil(expiry, today) < 0) errors.push("This batch is already expired and cannot be received.");
  return { ok: errors.length === 0, errors, value: { medicineId: text(line.medicineId, 60), batchNo, expiry, qty, purchasePrice, mrp } };
}
