/* =========================================================
   HOSPITAL CORE: rules of the hospital FRONT-OFFICE application,
   no I/O. Shared by the backend (enforces) and the dashboard.

   SCOPE: patient registration, doctors, the daily OPD queue (tokens), OPD
   consultation billing, and (HMS slice 2) the doctor's consultation note and
   prescription for a visit. Clinical text is free text written by a qualified
   person: nothing here interprets it, flags it, suggests a diagnosis, or checks
   a drug. The vitals limits below are typing-error guards, not clinical ranges.
   Clinical records are read only by clinical roles, every read is audited by id,
   and nothing is ever hard-deleted. Test results and images are not stored here.

   A visit moves   waiting -> in-consult -> done   (or no-show / cancelled).
   Tokens are numbered per doctor per day, starting at 1.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-ce077dfbb329";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, computeBill, PAYMENT_MODES } from "./billing-core.js?v=s2p-ce077dfbb329";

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
  const value = { name, speciality, fee, gstPercent, maxPerDay, hsn: text(input.hsn, 8) || "999312", active: input.active !== false };
  // Only when sent, so editing a doctor's fee never silently unlinks their login or blanks their registration number.
  if (input.registrationNumber !== undefined) value.registrationNumber = text(input.registrationNumber, 30);
  if (input.userUid !== undefined) value.userUid = text(input.userUid, 128);
  return { ok: !errors.length, errors, value };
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


/* ---------- consultation note and prescription (HMS slice 2) ---------- */
const longText = (value, max) => String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, " ").replace(/[ \t]+/g, " ").trim().slice(0, max);
// Typing-error guards only (a 3-digit value typed with a missing or extra digit); they say nothing about what is normal.
export const VITAL_LIMITS = {
  bpSystolic: [40, 300], bpDiastolic: [20, 200], pulse: [20, 300], respRate: [4, 80],
  tempC: [30, 45], spo2: [0, 100], weightKg: [0.3, 500], heightCm: [20, 250]
};
export const VITAL_LABEL = { bpSystolic: "Systolic BP (mmHg)", bpDiastolic: "Diastolic BP (mmHg)", pulse: "Pulse (per min)", respRate: "Respiratory rate (per min)", tempC: "Temperature (°C)", spo2: "SpO2 (%)", weightKg: "Weight (kg)", heightCm: "Height (cm)" };

export function validateConsultation(input = {}) {
  const errors = [], vitals = {};
  for (const [key, [lo, hi]] of Object.entries(VITAL_LIMITS)) {
    const raw = input.vitals?.[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < lo || n > hi) errors.push(`${VITAL_LABEL[key]} looks mistyped: enter a number from ${lo} to ${hi}, or leave it blank.`);
    else vitals[key] = Math.round(n * 10) / 10;
  }
  const value = {
    complaints: longText(input.complaints, 2000), history: longText(input.history, 2000), examination: longText(input.examination, 2000),
    diagnosis: longText(input.diagnosis, 1000), advice: longText(input.advice, 2000), followUpDate: "", vitals
  };
  if (input.followUpDate) { if (isDate(input.followUpDate)) value.followUpDate = String(input.followUpDate); else errors.push("Enter the follow-up date as YYYY-MM-DD."); }
  if (!value.complaints && !value.diagnosis && !value.examination && !value.advice && !Object.keys(vitals).length) errors.push("Enter at least the complaints, examination, diagnosis, advice or a vital sign.");
  return { ok: !errors.length, errors, value };
}

export const MAX_RX_ITEMS = 20;
export function validatePrescriptionItems(items) {
  const errors = [], out = [];
  const list = Array.isArray(items) ? items : [];
  if (list.length > MAX_RX_ITEMS) errors.push(`A prescription can hold at most ${MAX_RX_ITEMS} medicines.`);
  list.slice(0, MAX_RX_ITEMS).forEach((raw, i) => {
    const name = text(raw?.name, 80);
    if (!name) return;                                                   // a blank row is dropped, never printed
    const whole = (v, max, label) => { if (v === undefined || v === null || v === "") return 0; const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > max) { errors.push(`Medicine ${i + 1}: ${label} must be a whole number from 0 to ${max}.`); return 0; } return n; };
    out.push({ name, strength: text(raw.strength, 30), form: text(raw.form, 20), dose: text(raw.dose, 40), frequency: text(raw.frequency, 30), route: text(raw.route, 20),
      durationDays: whole(raw.durationDays, 365, "days"), quantity: whole(raw.quantity, 9999, "quantity"), instruction: text(raw.instruction, 100), isSos: raw.isSos === true });
  });
  if (!out.length) errors.push("A prescription needs at least one medicine with a name.");
  return { ok: !errors.length, errors, items: out };
}
