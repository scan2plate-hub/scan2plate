/* =========================================================
   BILLING CORE: money, dates, GST and bill totals shared by every
   industry application (pharmacy, retail, ...). No I/O.

   Money is handled in integer paise and returned as rupees with two
   decimals, so floating-point drift cannot reach an invoice. Prices are
   GST-inclusive, as consumer goods are sold in India.
========================================================= */

export const PAYMENT_MODES = ["cash", "upi", "card", "credit"];
export const GST_RATES = [0, 5, 12, 18, 28];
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

