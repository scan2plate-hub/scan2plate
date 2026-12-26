/* =========================================================
   GYM CORE: rules of the gym / fitness-centre application, no I/O.
   Shared by the backend (enforces) and the dashboard (previews).

   Dates are YYYY-MM-DD in India Standard Time and are handled as plain
   calendar days (UTC arithmetic, no clock-time surprises). A membership
   covers its start date and end date INCLUSIVE, so a 30-day plan starting
   on the 1st ends on the 30th.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-22387efa9836";
export * from "./billing-core.js?v=s2p-22387efa9836";

export const EXPIRING_SOON_DAYS = 7;
export const MAX_FREEZE_DAYS = 90;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? Math.round(n * 100) / 100 : NaN; };

/* ---------- dates ---------- */
export function isDate(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(fromStr, toStr) {
  return Math.round((Date.parse(`${toStr}T00:00:00Z`) - Date.parse(`${fromStr}T00:00:00Z`)) / 86_400_000);
}
/** Last day covered by a plan that starts on `start`. */
export function planEnd(start, durationDays) {
  return addDays(start, durationDays - 1);
}

/**
 * Where a new purchase starts. If the member is still covered, it begins the
 * day after their current end (so renewing early loses no days); otherwise at
 * the requested date, never in the past.
 */
export function renewalStart(member, today, requested = "") {
  const end = member?.endDate;
  if (end && end >= today) return addDays(end, 1);
  return requested && requested >= today ? requested : today;
}

/** One word for where a member stands today. */
export function memberStatus(member, today) {
  if (member?.status === "inactive") return "inactive";
  if (!member?.endDate) return "no-plan";
  if (member.frozenUntil && member.frozenFrom <= today && today <= member.frozenUntil) return "frozen";
  if (member.endDate < today) return "expired";
  if (member.startDate && member.startDate > today) return "upcoming";
  return daysBetween(today, member.endDate) <= EXPIRING_SOON_DAYS ? "expiring" : "active";
}

/** Can this member enter today? Returns { ok, status, reason }. */
export function checkInDecision(member, today) {
  const status = memberStatus(member, today);
  if (status === "active" || status === "expiring") return { ok: true, status, reason: "", daysLeft: daysBetween(today, member.endDate) };
  const reasons = {
    inactive: "This member account is switched off.",
    "no-plan": "This member has no membership yet.",
    frozen: `Membership is frozen until ${member?.frozenUntil}.`,
    expired: `Membership expired on ${member?.endDate}.`,
    upcoming: `Membership starts on ${member?.startDate}.`
  };
  return { ok: false, status, reason: reasons[status] || "Not allowed." };
}

export function memberCode(sequence) {
  return `M${String(sequence).padStart(5, "0")}`;
}

/* ---------- validation ---------- */
export function validatePlan(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the plan name.");
  const durationDays = Number(input.durationDays);
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 1100) errors.push("Duration must be a whole number of days, up to 1100.");
  const price = money(input.price);
  if (Number.isNaN(price) || price <= 0) errors.push("Enter a valid price.");
  const gstPercent = Number(input.gstPercent ?? 18);
  if (!GST_RATES.includes(gstPercent)) errors.push(`GST must be one of ${GST_RATES.join(", ")}%.`);
  return { ok: !errors.length, errors, value: { name, durationDays, price, gstPercent, hsn: text(input.hsn, 10), active: input.active !== false } };
}

export function validateMember(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the member's name.");
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (phone.length !== 10) errors.push("Enter a valid 10-digit phone number.");
  const gender = ["male", "female", "other", ""].includes(String(input.gender || "").toLowerCase()) ? String(input.gender || "").toLowerCase() : null;
  if (gender === null) errors.push("Choose a valid gender or leave it blank.");
  const dob = input.dob ? String(input.dob) : "";
  if (dob && !isDate(dob)) errors.push("Enter the date of birth as YYYY-MM-DD.");
  const emergencyPhone = String(input.emergencyPhone || "").replace(/\D/g, "").slice(-10);
  if (emergencyPhone && emergencyPhone.length !== 10) errors.push("Enter a valid 10-digit emergency phone number.");
  return { ok: !errors.length, errors, value: { name, phone, gender: gender || "", dob, emergencyName: text(input.emergencyName, 100), emergencyPhone, notes: text(input.notes, 300), status: input.status === "inactive" ? "inactive" : "active" } };
}
