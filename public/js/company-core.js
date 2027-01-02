/* =========================================================
   COMPANY CORE: the legal and contact details of the operating company,
   and the rules for editing them. No I/O.

   Shown in website footers, About and Contact pages. The Super Admin edits
   them; the backend validates here before saving. Formats follow the Indian
   registers: GSTIN (15), PAN (10), CIN (21), TAN (10).
========================================================= */
export const COMPANY_FIELDS = ["legalName", "brand", "tagline", "website", "gstin", "pan", "cin", "tan", "address", "email", "supportEmail", "phone"];
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const isGstin = value => GSTIN.test(String(value || "").trim().toUpperCase());

/** The 15th character of a GSTIN is a check character worked out from the first 14 (the published mod-36 method). */
const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) { const n = GSTIN_CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2); sum += Math.floor(n / 36) + (n % 36); }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}
/** Right shape AND a correct check character: catches a mistyped GSTIN before it is printed on an invoice. */
export const hasValidGstinChecksum = value => { const v = String(value || "").trim().toUpperCase(); return GSTIN.test(v) && gstinCheckChar(v) === v[14]; };
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const CIN = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
const TAN = /^[A-Z]{4}\d{5}[A-Z]$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Validates a full set of company details. Every field is required except supportEmail and phone. */
export function validateCompany(input = {}) {
  const errors = [];
  const v = {
    legalName: text(input.legalName, 120), brand: text(input.brand, 60), tagline: text(input.tagline, 120),
    website: text(input.website, 200), gstin: text(input.gstin, 15).toUpperCase(), pan: text(input.pan, 10).toUpperCase(),
    cin: text(input.cin, 21).toUpperCase(), tan: text(input.tan, 10).toUpperCase(), address: text(input.address, 300),
    email: text(input.email, 120).toLowerCase(), supportEmail: text(input.supportEmail, 120).toLowerCase(), phone: text(input.phone, 20)
  };
  if (v.legalName.length < 3) errors.push("Enter the registered company name.");
  if (v.brand.length < 2) errors.push("Enter the brand name.");
  if (!/^https:\/\/[^\s/]+\.[^\s/]+\/?\S*$/.test(v.website)) errors.push("Enter the website address starting with https://.");
  if (!GSTIN.test(v.gstin)) errors.push("The GSTIN must be 15 characters, for example 10ABCDE1234F1ZF.");
  if (!PAN.test(v.pan)) errors.push("The PAN must be 10 characters, for example ABCDE1234F.");
  if (!CIN.test(v.cin)) errors.push("The CIN must be 21 characters, for example U12345BR2026PTC123456.");
  if (!TAN.test(v.tan)) errors.push("The TAN must be 10 characters, for example ABCD12345E.");
  if (v.gstin && v.pan && GSTIN.test(v.gstin) && PAN.test(v.pan) && v.gstin.slice(2, 12) !== v.pan) errors.push("The GSTIN must contain the PAN (characters 3 to 12).");
  if (GSTIN.test(v.gstin) && !hasValidGstinChecksum(v.gstin)) errors.push("This GSTIN has a wrong last character, so it has probably been mistyped. Check every character against your registration certificate.");
  if (v.address.length < 10) errors.push("Enter the registered address.");
  if (!EMAIL.test(v.email)) errors.push("Enter a valid contact email.");
  if (v.supportEmail && !EMAIL.test(v.supportEmail)) errors.push("Enter a valid support email or leave it blank.");
  if (v.phone && !/^\+?[0-9 ()-]{7,20}$/.test(v.phone)) errors.push("Enter a valid phone number or leave it blank.");
  return { ok: !errors.length, errors, value: v };
}

/** Which fields differ between two company records (for the change log). */
export function companyChanges(before = {}, after = {}) {
  return COMPANY_FIELDS.filter(key => String(before[key] ?? "") !== String(after[key] ?? ""));
}
