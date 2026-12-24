/* =========================================================
   SCHOOL CORE: rules of the school / college application, no I/O.
   Shared by the backend (enforces) and the dashboard (previews).

   Fees are collected against CHARGES (one fee item raised for one student).
   A payment is spread over a student's open charges, oldest due date first,
   and can never exceed what is owed: there is no advance balance in this
   version. Amounts are handled in integer paise.

   Fee receipts here carry NO GST. Whether a particular fee is taxable
   is the institution's decision with its accountant; this code does not
   assume either way.
========================================================= */
import { toPaise, toRupees } from "./billing-core.js?v=s2p-9b1c216971cc";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, PAYMENT_MODES } from "./billing-core.js?v=s2p-9b1c216971cc";

export const ATTENDANCE_CODES = ["P", "A", "L"];            // present, absent, leave
export const BACKDATE_LIMIT_DAYS = 7;                       // teachers may correct attendance this far back

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : NaN; };
export function isDate(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
export const admissionNo = sequence => `A${String(sequence).padStart(5, "0")}`;

/* ---------- validation ---------- */
export function validateClass(input = {}) {
  const errors = [];
  const name = text(input.name, 40);
  if (!name) errors.push("Enter the class name, for example Class 5.");
  const section = text(input.section, 10);
  return { ok: !errors.length, errors, value: { name, section, label: section ? `${name} - ${section}` : name, active: input.active !== false } };
}

export function validateStudent(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the student's name.");
  const guardianName = text(input.guardianName, 100);
  if (guardianName.length < 2) errors.push("Enter the parent or guardian's name.");
  const guardianPhone = String(input.guardianPhone || "").replace(/\D/g, "").slice(-10);
  if (guardianPhone.length !== 10) errors.push("Enter a valid 10-digit guardian phone number.");
  const gender = String(input.gender || "").toLowerCase();
  if (!["male", "female", "other", ""].includes(gender)) errors.push("Choose a valid gender or leave it blank.");
  const dob = input.dob ? String(input.dob) : "";
  if (dob && !isDate(dob)) errors.push("Enter the date of birth as YYYY-MM-DD.");
  const rollNo = text(input.rollNo, 10);
  return { ok: !errors.length, errors, value: { name, guardianName, guardianPhone, gender, dob, rollNo, address: text(input.address, 200), status: input.status === "left" ? "left" : "active" } };
}

export function validateFee(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the fee name, for example Tuition - April.");
  const amount = money(input.amount);
  if (Number.isNaN(amount) || amount <= 0) errors.push("Enter a valid amount.");
  const dueDate = String(input.dueDate || "");
  if (!isDate(dueDate)) errors.push("Enter the due date as YYYY-MM-DD.");
  return { ok: !errors.length, errors, value: { name, amount, dueDate, classId: text(input.classId, 60), active: input.active !== false } };
}

/** Attendance marks: { studentId: "P" | "A" | "L" }. Returns the cleaned map or an error. */
export function validateMarks(marks, allowedIds) {
  if (!marks || typeof marks !== "object" || Array.isArray(marks)) return { ok: false, error: "Send the attendance marks." };
  const entries = Object.entries(marks);
  if (!entries.length) return { ok: false, error: "Mark at least one student." };
  const clean = {};
  for (const [id, code] of entries) {
    if (!allowedIds.has(id)) return { ok: false, error: "A marked student is not in this class." };
    const c = String(code).toUpperCase();
    if (!ATTENDANCE_CODES.includes(c)) return { ok: false, error: "Attendance must be P, A or L." };
    clean[id] = c;
  }
  return { ok: true, marks: clean };
}

/* ---------- fees ---------- */
export function concessionedAmount(amount, concessionPercent = 0) {
  const pct = Math.min(100, Math.max(0, Number(concessionPercent) || 0));
  const paise = toPaise(amount);
  return toRupees(paise - Math.round(paise * pct / 100));
}

export function outstanding(charge) {
  if (charge.status === "waived" || charge.status === "cancelled") return 0;
  return toRupees(Math.max(0, toPaise(charge.amount) - toPaise(charge.paid || 0)));
}

export function chargeStatus(charge) {
  const due = outstanding({ ...charge, status: "open" });
  if (due === 0) return "paid";
  return Number(charge.paid || 0) > 0 ? "partial" : "due";
}

/**
 * Spread `amount` over the open charges, oldest due date first. If `onlyIds`
 * is given, only those charges are eligible. Throws nothing: `remaining` is
 * what could not be placed, and a non-zero value means the payment is refused.
 */
export function allocatePayment(charges, amount, onlyIds = null) {
  let left = toPaise(amount);
  const eligible = charges
    .filter(c => outstanding(c) > 0 && (!onlyIds || onlyIds.includes(c.id)))
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || String(a.id).localeCompare(String(b.id)));
  const allocations = [];
  for (const c of eligible) {
    if (left <= 0) break;
    const take = Math.min(left, toPaise(outstanding(c)));
    allocations.push({ chargeId: c.id, name: c.name, amount: toRupees(take) });
    left -= take;
  }
  return { allocations, remaining: toRupees(left) };
}

export function overdue(charge, today) {
  return outstanding(charge) > 0 && charge.dueDate < today;
}

export function attendanceSummary(marks) {
  const s = { P: 0, A: 0, L: 0 };
  for (const code of Object.values(marks || {})) if (s[code] !== undefined) s[code] += 1;
  return { present: s.P, absent: s.A, leave: s.L, total: s.P + s.A + s.L };
}
