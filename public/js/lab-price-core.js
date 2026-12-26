/* =========================================================
   LAB PRICE CORE: pure rules for a laboratory's own prices. No I/O, shared by the browser and the server.

   A laboratory's test has ONE selling price (`price`, what billing uses) plus optional extras:
     discountPercent  a standing discount on the selling price (0 to 100)
     offerPrice       a promotional price, optionally limited to a date window (offerFrom to offerTo, inclusive)
     emergencyPrice   the price when the order is marked urgent
     pendingPrice     a price change that starts on pendingFrom (effective date)
   The master price (what the platform lists) is kept beside it as `masterPrice` and is never changed by a laboratory.
   Orders keep the price they were placed at, so none of this rewrites history.
========================================================= */
export const MAX_PRICE = 1_000_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const blank = v => v === undefined || v === null || String(v).trim() === "";
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const validDate = d => DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

function money(value, label, errors, { required = false } = {}) {
  if (blank(value)) { if (required) errors.push(`${label} is required.`); return null; }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE) { errors.push(`${label} must be a number from 0 to ${MAX_PRICE}.`); return null; }
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) { errors.push(`${label} can have at most two decimal places.`); return null; }
  return r2(n);
}
function day(value, label, errors) {
  if (blank(value)) return "";
  const d = String(value).trim();
  if (!validDate(d)) { errors.push(`${label} must be a date as YYYY-MM-DD.`); return ""; }
  return d;
}

/** Validate the price fields of one test. Fields left out stay out of `value`, so a partial change touches only what it names. */
export function validatePricing(input = {}) {
  const errors = [], value = {};
  if ("price" in input) { const p = money(input.price, "Price", errors, { required: true }); if (p !== null) value.price = p; }
  if ("discountPercent" in input) {
    const d = blank(input.discountPercent) ? 0 : Number(input.discountPercent);
    if (!Number.isFinite(d) || d < 0 || d > 100) errors.push("Discount must be 0 to 100%."); else value.discountPercent = r2(d);
  }
  if ("offerPrice" in input) value.offerPrice = money(input.offerPrice, "Offer price", errors);
  if ("offerFrom" in input) value.offerFrom = day(input.offerFrom, "Offer start", errors);
  if ("offerTo" in input) value.offerTo = day(input.offerTo, "Offer end", errors);
  if (value.offerFrom && value.offerTo && value.offerFrom > value.offerTo) errors.push("The offer cannot end before it starts.");
  if ("emergencyPrice" in input) value.emergencyPrice = money(input.emergencyPrice, "Emergency price", errors);
  if ("pendingPrice" in input) value.pendingPrice = money(input.pendingPrice, "New price", errors);
  if ("pendingFrom" in input) value.pendingFrom = day(input.pendingFrom, "New price start date", errors);
  if ("pendingPrice" in input || "pendingFrom" in input) {
    if ((value.pendingPrice !== null && value.pendingPrice !== undefined) !== !!value.pendingFrom) errors.push("A scheduled price needs both the new price and the date it starts.");
  }
  if ("gstPercent" in input && !blank(input.gstPercent)) { const g = Number(input.gstPercent); if (![0, 5, 12, 18, 28].includes(g)) errors.push("Choose a valid GST rate."); else value.gstPercent = g; }
  if ("active" in input) value.active = !(input.active === false || /^(0|n|no|false|inactive)$/i.test(String(input.active)));
  return { ok: !errors.length, errors, value };
}

/** The price to charge today: { amount, kind: "standard" | "discount" | "offer" | "emergency", base }. */
export function sellPrice(test = {}, { today = "", emergency = false } = {}) {
  const num = v => (blank(v) ? null : Number(v));
  let base = Number(test.price) || 0;
  const pending = num(test.pendingPrice);
  if (pending !== null && test.pendingFrom && today && String(test.pendingFrom) <= today) base = pending;
  if (emergency) { const e = num(test.emergencyPrice); if (e !== null && e > 0) return { amount: r2(e), kind: "emergency", base }; }
  const offer = num(test.offerPrice);
  if (offer !== null && offer > 0 && (!test.offerFrom || today >= test.offerFrom) && (!test.offerTo || today <= test.offerTo)) return { amount: r2(offer), kind: "offer", base };
  const d = Number(test.discountPercent) || 0;
  if (d > 0) return { amount: r2(base * (1 - d / 100)), kind: "discount", base };
  return { amount: r2(base), kind: "standard", base };
}

/** A bulk change to a price: percent (+10 / -5), add (+/- rupees) or set. Never below zero. */
export function adjustPrice(price, { mode = "percent", value = 0, round = "paise" } = {}) {
  const v = Number(value), p = Number(price) || 0;
  if (!Number.isFinite(v)) return { ok: false, error: "Enter a number." };
  let next = mode === "set" ? v : mode === "add" ? p + v : mode === "percent" ? p * (1 + v / 100) : NaN;
  if (!Number.isFinite(next)) return { ok: false, error: "Choose percent, add or set." };
  next = round === "rupee" ? Math.round(next) : round === "ten" ? Math.round(next / 10) * 10 : r2(next);
  if (next < 0) next = 0;
  if (next > MAX_PRICE) return { ok: false, error: "That price is too high." };
  return { ok: true, price: next };
}

export const PRICE_COLUMNS = ["code", "name", "masterPrice", "price", "discountPercent", "offerPrice", "offerFrom", "offerTo", "emergencyPrice", "pendingPrice", "pendingFrom", "gstPercent", "active"];
const cell = v => { const s = v === null || v === undefined ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** CSV that Excel opens directly (a leading BOM keeps rupee signs and non-English names intact). */
export function pricesToCsv(rows = []) {
  return "\ufeff" + [PRICE_COLUMNS.join(","), ...rows.map(r => PRICE_COLUMNS.map(c => cell(c === "active" ? (r.active === false ? "no" : "yes") : r[c])).join(","))].join("\r\n") + "\r\n";
}

/** Validate rows from a price file. Matched to tests by CODE; `name` and `masterPrice` columns are informational and ignored. */
export function preparePriceRows(rows, { max = 2000 } = {}) {
  if (!Array.isArray(rows) || !rows.length) return { ok: false, error: "The file has no rows.", items: [] };
  if (rows.length > max) return { ok: false, error: `Import at most ${max} rows at a time.`, items: [] };
  const seen = new Map();
  const items = rows.map((raw, i) => {
    const src = {};
    for (const [k, v] of Object.entries(raw || {})) src[String(k).toLowerCase().replace(/[^a-z]/g, "")] = v;
    const code = String(src.code || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
    const pick = {};
    for (const [lower, key] of [["price", "price"], ["discountpercent", "discountPercent"], ["offerprice", "offerPrice"], ["offerfrom", "offerFrom"], ["offerto", "offerTo"], ["emergencyprice", "emergencyPrice"], ["pendingprice", "pendingPrice"], ["pendingfrom", "pendingFrom"], ["gstpercent", "gstPercent"], ["active", "active"]]) if (lower in src) pick[key] = src[lower];
    const errors = [];
    if (!code) errors.push("The row has no test code.");
    else if (seen.has(code)) errors.push(`Code ${code} is also on row ${seen.get(code)}.`); else seen.set(code, i + 1);
    const checked = validatePricing(pick);
    errors.push(...checked.errors);
    if (!Object.keys(pick).length) errors.push("The row has no price columns.");
    return { row: i + 1, code, ok: !errors.length, errors, value: checked.value };
  });
  return { ok: true, items, valid: items.filter(i => i.ok).length, invalid: items.filter(i => !i.ok).length };
}
