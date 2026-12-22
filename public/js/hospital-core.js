/* =========================================================
   HOSPITAL CORE: rules of the hospital FRONT-OFFICE application,
   no I/O. Shared by the backend (enforces) and the dashboard.

   SCOPE: patient registration, doctors, the daily OPD queue (tokens) and OPD
   consultation billing. It deliberately stores NO clinical information:
   no diagnoses, prescriptions, test results, notes or images. Clinical
   records need consent, retention and access-audit design that this module
   does not claim to provide.

   A visit moves   waiting -> in-consult -> done   (or no-show / cancelled).
   Tokens are numbered per doctor per day, starting at 1.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-021cbc4a9c1e";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, computeBill, PAYMENT_MODES } from "./billing-core.js?v=s2p-021cbc4a9c1e";

export const VISIT_STATUSES = ["waiting", "in-consult", "done", "no-show", "cancelled"];
const NEXT = { waiting: ["in-consult", "no-show", "cancelled"], "in-consult": ["done"], done: [], "no-show": [], cancelled: [] };
export const BOOK_AHEAD_DAYS = 14;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : NaN; };
export function isDate(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
export const canMove = (from, to) => (NEXT[from] || []).includes(to);
export const uhid = sequence => `P${String(sequence).padStart(6, "0")}`;
export const tokenDocId = (doctorId, date) => `${doctorId}_${date}`;

export function validateDoctor(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the doctor's name.");
  const speciality = text(input.speciality, 60);
  const fee = money(input.fee);
  if (Number.isNaN(fee)) errors.push("Enter a valid consultation fee (0 or more).");
  const gstPercent = input.gstPercent === undefined || input.gstPercent === "" ? 0 : Number(input.gstPercent);
  if (!GST_RATES.includes(gstPercent)) errors.push("Choose a valid GST rate.");
  const maxPerDay = input.maxPerDay === undefined || input.maxPerDay === "" ? 0 : Number(input.maxPerDay);
  if (!Number.isInteger(maxPerDay) || maxPerDay < 0 || maxPerDay > 500) errors.push("Daily patient limit must be a whole number from 0 (no limit) to 500.");
  return { ok: !errors.length, errors, value: { name, speciality, fee, gstPercent, maxPerDay, hsn: text(input.hsn, 8) || "999312", active: input.active !== false } };
}

export function validatePatient(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the patient's name.");
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (phone.length !== 10) errors.push("Enter a valid 10-digit phone number (a relative's number is fine).");
  const gender = String(input.gender || "").toLowerCase();
  if (!["male", "female", "other"].includes(gender)) errors.push("Choose the patient's gender.");
  const dob = input.dob ? String(input.dob) : "";
  const age = input.age === undefined || input.age === "" ? null : Number(input.age);
  if (dob && !isDate(dob)) errors.push("Enter the date of birth as YYYY-MM-DD.");
  if (age !== null && (!Number.isInteger(age) || age < 0 || age > 120)) errors.push("Age must be a whole number from 0 to 120.");
  if (!dob && age === null) errors.push("Enter the date of birth or the age.");
  return { ok: !errors.length, errors, value: { name, phone, gender, dob, age: age === null ? "" : age, guardianName: text(input.guardianName, 100), address: text(input.address, 200) } };
}
