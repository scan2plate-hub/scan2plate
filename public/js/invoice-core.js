/* =========================================================
   INVOICE CORE: rules of the GST tax invoice Scan2Plate issues to its
   customers for subscription payments. No I/O.

   The amount a customer pays (for example 499.00) is GST-INCLUSIVE, so the
   tax is carved OUT of it: taxable value = total - tax. Amounts are whole
   paise throughout; nothing is rounded to the rupee, so the invoice total is
   exactly what Razorpay charged.

   Tax split: CGST + SGST when the place of supply is the supplier's own state,
   IGST otherwise. Place of supply for a service is where the RECIPIENT is:
   their GSTIN's state if they gave one, else the state in their billing
   details, else (B2C with no address on record) the supplier's own state.
   The tax rate and the SAC code are SETTINGS that the owner must confirm; this
   module does not decide them.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-ada751820c08";
export { financialYear, invoiceNumber, todayIST } from "./billing-core.js?v=s2p-ada751820c08";
import { isGstin, hasValidGstinChecksum } from "./company-core.js?v=s2p-ada751820c08";
export { isGstin, hasValidGstinChecksum };

export const STATE_CODES = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi",
  "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
  "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh",
  "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana",
  "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory", "99": "Centre Jurisdiction"
};
const BY_NAME = Object.fromEntries(Object.entries(STATE_CODES).map(([code, name]) => [name.toLowerCase(), code]));

/** "Bihar", "bihar", "10" -> "10"; unknown -> "". */
export function stateCode(value) {
  const v = String(value || "").trim();
  if (/^\d{2}$/.test(v)) return STATE_CODES[v] ? v : "";
  return BY_NAME[v.toLowerCase()] || "";
}
export const stateOfGstin = gstin => (isGstin(gstin) ? String(gstin).trim().toUpperCase().slice(0, 2) : "");

export function placeOfSupply({ recipientGstin = "", recipientState = "", supplierGstin = "" } = {}) {
  const fromGstin = stateOfGstin(recipientGstin);
  if (fromGstin && STATE_CODES[fromGstin]) return { code: fromGstin, name: STATE_CODES[fromGstin], basis: "recipient GSTIN" };
  const fromState = stateCode(recipientState);
  if (fromState) return { code: fromState, name: STATE_CODES[fromState], basis: "recipient billing address" };
  const own = stateOfGstin(supplierGstin);
  return { code: own, name: STATE_CODES[own] || "", basis: "supplier's state (no recipient address on record)" };
}

/**
 * Carve GST out of a GST-inclusive total. All values are integer paise and
 * taxable + tax === total exactly.
 */
export function computeInvoice({ totalPaise, rate, intraState }) {
  const total = Number(totalPaise);
  if (!Number.isInteger(total) || total <= 0) throw new Error("The invoice amount must be a positive number of paise.");
  if (!GST_RATES.includes(Number(rate))) throw new Error("Unsupported GST rate.");
  const tax = Math.round(total * Number(rate) / (100 + Number(rate)));
  const taxable = total - tax;
  if (intraState) { const cgst = Math.round(tax / 2); return { taxable, cgst, sgst: tax - cgst, igst: 0, tax, total }; }
  return { taxable, cgst: 0, sgst: 0, igst: tax, tax, total };
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const below100 = n => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ""));
function below1000(n) { const h = Math.floor(n / 100), r = n % 100; return [h ? `${ONES[h]} Hundred` : "", r ? below100(r) : ""].filter(Boolean).join(" "); }
function wholeWords(n) {
  if (n === 0) return "Zero";
  const parts = [], crore = Math.floor(n / 10_000_000), lakh = Math.floor(n / 100_000) % 100, thousand = Math.floor(n / 1000) % 100, rest = n % 1000;
  if (crore) parts.push(`${wholeWords(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rest) parts.push(below1000(rest));
  return parts.join(" ");
}
/** 49900 -> "Four Hundred Ninety-Nine Rupees Only" (Indian lakh/crore grouping). */
export function rupeesInWords(paise) {
  const total = Math.round(Number(paise)), rupees = Math.floor(total / 100), p = total % 100;
  const r = `${wholeWords(rupees)} ${rupees === 1 ? "Rupee" : "Rupees"}`;
  return p ? `${r} and ${below100(p)} Paise Only` : `${r} Only`;
}

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** A customer's billing details: all optional, but if given they must be coherent. */
export function validateBillingDetails(input = {}) {
  const errors = [];
  const legalName = text(input.legalName, 120), address = text(input.address, 250), gstin = text(input.gstin, 15).toUpperCase(), state = text(input.state, 60);
  if (gstin && !isGstin(gstin)) errors.push("The GSTIN must be 15 characters, for example 10ABCDE1234F1ZF.");
  else if (gstin && !hasValidGstinChecksum(gstin)) errors.push("This GSTIN has a wrong last character, so it has probably been mistyped. Check it against the registration certificate.");
  if (state && !stateCode(state)) errors.push("Choose a valid state or union territory.");
  const stateFromGstin = stateOfGstin(gstin);
  if (gstin && state && stateFromGstin && stateCode(state) && stateCode(state) !== stateFromGstin) errors.push(`The GSTIN belongs to ${STATE_CODES[stateFromGstin] || "another state"}, not ${STATE_CODES[stateCode(state)]}.`);
  if (gstin && legalName.length < 2) errors.push("Enter the legal name that is registered against the GSTIN.");
  return { ok: !errors.length, errors, value: { legalName, address, gstin, state: state ? STATE_CODES[stateCode(state)] : "" } };
}

/** The owner-confirmed settings an invoice depends on. */
export function validateInvoiceSettings(input = {}) {
  const errors = [];
  const sac = String(input.sac ?? "").replace(/\s/g, "");
  if (!/^\d{4,8}$/.test(sac)) errors.push("The SAC code must be 4 to 8 digits.");
  const rate = Number(input.rate);
  if (!GST_RATES.includes(rate)) errors.push("Choose a valid GST rate.");
  const prefix = text(input.prefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (prefix.length < 2) errors.push("The invoice prefix must be 2 to 6 letters or digits.");
  return { ok: !errors.length, errors, value: { sac, rate, prefix } };
}
