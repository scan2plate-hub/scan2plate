/* =========================================================
   PHOTOGRAPHY CORE: rules of the photography / wedding studio
   application, no I/O. Shared by the backend (enforces) and the
   dashboard (previews).

   A booking moves   enquiry -> confirmed -> shot -> delivered   (or cancelled).
   * Confirming reserves the assigned photographers for the event date, so one
     person cannot be booked on two events the same day.
   * Money is in integer paise. The package price is GST-inclusive; payments
     (advance, instalments, final) can never exceed the balance.
========================================================= */
import { toPaise, toRupees, GST_RATES } from "./billing-core.js?v=s2p-93757c271fbd";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, computeBill, PAYMENT_MODES, CASHIER_MAX_DISCOUNT_PERCENT } from "./billing-core.js?v=s2p-93757c271fbd";

export const EVENT_TYPES = ["wedding", "pre-wedding", "engagement", "birthday", "baby-shoot", "corporate", "portrait", "product", "other"];
export const STATUSES = ["enquiry", "confirmed", "shot", "delivered", "cancelled"];
const NEXT = { enquiry: ["confirmed", "cancelled"], confirmed: ["shot", "cancelled"], shot: ["delivered", "cancelled"], delivered: [], cancelled: [] };

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 100_000_000 ? Math.round(n * 100) / 100 : NaN; };
export function isDate(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export const isTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || ""));
export const canMove = (from, to) => (NEXT[from] || []).includes(to);
export const lockId = (photographerId, date) => `${photographerId}_${date}`;

export function validatePackage(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the package name.");
  const price = money(input.price);
  if (Number.isNaN(price) || price <= 0) errors.push("Enter a valid price.");
  const gstPercent = input.gstPercent === undefined || input.gstPercent === "" ? 18 : Number(input.gstPercent);
  if (!GST_RATES.includes(gstPercent)) errors.push("Choose a valid GST rate.");
  return { ok: !errors.length, errors, value: { name, price, gstPercent, hsn: text(input.hsn, 8) || "998383", inclusions: text(input.inclusions, 400), active: input.active !== false } };
}

export function validatePhotographer(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the photographer's name.");
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (phone && phone.length !== 10) errors.push("Enter a valid 10-digit phone number or leave it blank.");
  return { ok: !errors.length, errors, value: { name, phone, role: text(input.role, 40), active: input.active !== false } };
}

export function validateBooking(input = {}) {
  const errors = [];
  const clientName = text(input.clientName, 100);
  if (clientName.length < 2) errors.push("Enter the client's name.");
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (phone.length !== 10) errors.push("Enter a valid 10-digit phone number.");
  const eventType = String(input.eventType || "").toLowerCase();
  if (!EVENT_TYPES.includes(eventType)) errors.push("Choose the type of event.");
  const eventDate = String(input.eventDate || "");
  if (!isDate(eventDate)) errors.push("Enter the event date as YYYY-MM-DD.");
  const startTime = input.startTime ? String(input.startTime) : "";
  if (startTime && !isTime(startTime)) errors.push("Enter the start time as HH:MM.");
  return { ok: !errors.length, errors, value: { clientName, phone, eventType, eventDate, startTime, venue: text(input.venue, 200), notes: text(input.notes, 400) } };
}

export const balanceOf = booking => toRupees(Math.max(0, toPaise(booking.total || 0) - toPaise(booking.paid || 0)));
export const paymentStatus = booking => {
  const due = balanceOf(booking);
  if (due === 0) return "paid";
  return Number(booking.paid || 0) > 0 ? "part-paid" : "unpaid";
};
