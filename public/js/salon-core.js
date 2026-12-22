/* =========================================================
   SALON CORE: rules of the salon / beauty-parlour application, no I/O.
   Shared by the backend (enforces) and the dashboard (previews).

   Times are "HH:MM" in India Standard Time, handled as minutes since
   midnight. An appointment occupies [start, end) for ONE stylist, so a
   booking that starts exactly when another ends is allowed.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-021cbc4a9c1e";
export * from "./billing-core.js?v=s2p-021cbc4a9c1e";

export const DEFAULT_OPEN = "10:00";
export const DEFAULT_CLOSE = "20:00";
export const SLOT_STEP_MIN = 15;
export const MAX_DURATION_MIN = 600;
export const ACTIVE_STATUSES = ["booked"];            // statuses that hold a stylist's time

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : NaN; };

/* ---------- time ---------- */
export function parseTime(value) {
  const m = String(value || "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export function formatTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
export function isDate(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export function nowMinutesIST(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/** Half-open interval overlap: [a, a+aLen) vs [b, b+bLen). */
export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/** The first existing booking that collides with [start, end), or null. */
export function findConflict(existing, start, end, ignoreId = "") {
  return existing.find(a => a.id !== ignoreId && ACTIVE_STATUSES.includes(a.status || "booked") && overlaps(start, end, a.startMin, a.endMin)) || null;
}

/** Start times (HH:MM) at which `duration` minutes fit for one stylist on one day. */
export function freeSlots(existing, { open = DEFAULT_OPEN, close = DEFAULT_CLOSE, duration, step = SLOT_STEP_MIN, notBefore = 0 }) {
  const o = parseTime(open), c = parseTime(close), out = [];
  if (o === null || c === null || !(duration > 0)) return out;
  for (let t = o; t + duration <= c; t += step) {
    if (t < notBefore) continue;
    if (!findConflict(existing, t, t + duration)) out.push(formatTime(t));
  }
  return out;
}

/* ---------- validation ---------- */
export function validateService(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the service name.");
  const durationMin = Number(input.durationMin);
  if (!Number.isInteger(durationMin) || durationMin < 5 || durationMin > MAX_DURATION_MIN || durationMin % 5) errors.push("Duration must be a multiple of 5 minutes, up to 10 hours.");
  const price = money(input.price);
  if (Number.isNaN(price) || price <= 0) errors.push("Enter a valid price.");
  const gstPercent = Number(input.gstPercent ?? 18);
  if (!GST_RATES.includes(gstPercent)) errors.push(`GST must be one of ${GST_RATES.join(", ")}%.`);
  return { ok: !errors.length, errors, value: { name, category: text(input.category, 60), durationMin, price, gstPercent, hsn: text(input.hsn, 10), active: input.active !== false } };
}

export function validateStylist(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the stylist's name.");
  const commissionPercent = input.commissionPercent === undefined || input.commissionPercent === "" ? 0 : Number(input.commissionPercent);
  if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 100) errors.push("Commission must be between 0 and 100%.");
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (phone && phone.length !== 10) errors.push("Enter a valid 10-digit phone number.");
  return { ok: !errors.length, errors, value: { name, phone, commissionPercent, active: input.active !== false } };
}

export function validateHours(input = {}) {
  const o = parseTime(input.open), c = parseTime(input.close);
  const errors = [];
  if (o === null || c === null) errors.push("Enter opening and closing times as HH:MM.");
  else if (c - o < 60) errors.push("The salon must be open for at least an hour.");
  return { ok: !errors.length, errors, value: { open: input.open, close: input.close } };
}

export function validateCustomer(input = {}, { requirePhone = false } = {}) {
  const errors = [];
  const name = text(input.name, 100);
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (requirePhone && name.length < 2) errors.push("Enter the customer's name.");
  if ((requirePhone && !phone) || (phone && phone.length !== 10)) errors.push("Enter a valid 10-digit phone number.");
  return { ok: !errors.length, errors, value: { name, phone } };
}

/** Total minutes and the end time of a booking made of these services. */
export function bookingSpan(startMin, services) {
  const duration = services.reduce((n, s) => n + Number(s.durationMin || 0), 0);
  return { duration, endMin: startMin + duration };
}

/** Commission on a billed line: a share of the taxable (pre-GST, post-discount) value. */
export function commissionFor(taxableRupees, percent) {
  return Math.round(Number(taxableRupees) * Number(percent || 0)) / 100;
}
