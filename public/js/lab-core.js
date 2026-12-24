/* =========================================================
   LAB CORE: rules of the laboratory FRONT-OFFICE application, no I/O.
   Shared by the backend (enforces) and the dashboard.

   SCOPE: patient registration, the test catalogue with prices, orders with
   billing and part-payments, sample numbers, and the STATUS of each order
   (registered -> sample collected -> processing -> report ready -> delivered).

   This file holds NO test results, reference ranges or formulas: those are in
   lab-catalogue-core.js and lab-results-core.js. Reports, analyzer import and patient report
   sharing are NOT part of this module. Medical results need consent, retention
   and access-audit design this module does not claim to provide.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-93757c271fbd";
import { validatePatient } from "./hospital-core.js?v=s2p-93757c271fbd";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, computeBill, PAYMENT_MODES } from "./billing-core.js?v=s2p-93757c271fbd";
export { validatePatient };

export const ORDER_STATUSES = ["registered", "collected", "processing", "ready", "delivered", "cancelled"];
const NEXT = { registered: ["collected", "cancelled"], collected: ["processing", "cancelled"], processing: ["ready"], ready: ["delivered"], delivered: [], cancelled: [] };
export const FORWARD_STATUSES = ["collected", "processing", "ready", "delivered"];
export const SAMPLE_TYPES = ["blood", "urine", "stool", "swab", "sputum", "other", "none"];
export const MAX_TESTS_PER_ORDER = 30;
export const MAX_PAYMENTS = 20;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : NaN; };
export const canMove = (from, to) => (NEXT[from] || []).includes(to);
export const labNo = sequence => `L${String(sequence).padStart(6, "0")}`;
/** Sample number: the date and a per-day running number, e.g. 260105-014. Restarts every day. */
export const sampleNo = (date, sequence) => `${String(date).slice(2).replace(/-/g, "")}-${String(sequence).padStart(3, "0")}`;

export function validateTest(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the test name.");
  const code = text(input.code, 12).toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const price = money(input.price);
  if (Number.isNaN(price)) errors.push("Enter a valid price (0 or more).");
  const sampleType = String(input.sampleType || "blood").toLowerCase();
  if (!SAMPLE_TYPES.includes(sampleType)) errors.push("Choose a valid sample type.");
  const gstPercent = input.gstPercent === undefined || input.gstPercent === "" ? 0 : Number(input.gstPercent);
  if (!GST_RATES.includes(gstPercent)) errors.push("Choose a valid GST rate.");
  const turnaroundHours = input.turnaroundHours === undefined || input.turnaroundHours === "" ? 24 : Number(input.turnaroundHours);
  if (!Number.isInteger(turnaroundHours) || turnaroundHours < 0 || turnaroundHours > 720) errors.push("Report time must be a whole number of hours from 0 to 720.");
  return {
    ok: !errors.length, errors,
    value: { name, code, price, sampleType, gstPercent, turnaroundHours, fasting: input.fasting === true, hsn: text(input.hsn, 8) || "999316", active: input.active !== false }
  };
}

/** Which tests are on an order: a non-empty, duplicate-free list of ids. */
export function validateOrderTests(ids) {
  if (!Array.isArray(ids) || !ids.length) return { ok: false, error: "Choose at least one test.", ids: [] };
  const clean = [...new Set(ids.map(id => String(id || "").trim()).filter(Boolean))];
  if (!clean.length) return { ok: false, error: "Choose at least one test.", ids: [] };
  if (clean.length > MAX_TESTS_PER_ORDER) return { ok: false, error: `An order can have at most ${MAX_TESTS_PER_ORDER} tests.`, ids: [] };
  return { ok: true, ids: clean };
}

export function validateOrderDetails(input = {}) {
  const homeCollection = input.homeCollection === true;
  const collectionAddress = text(input.collectionAddress, 200);
  if (homeCollection && collectionAddress.length < 5) return { ok: false, error: "Enter the address for the home collection." };
  return { ok: true, value: { referredBy: text(input.referredBy, 80), homeCollection, collectionAddress: homeCollection ? collectionAddress : "" } };
}

/** Paid / balance from a bill total and the amounts received, in whole paise so nothing drifts. */
export function settle(total, payments = []) {
  const totalPaise = Math.round(Number(total) * 100);
  const paidPaise = payments.reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0);
  const balancePaise = Math.max(0, totalPaise - paidPaise);
  return { paid: paidPaise / 100, balance: balancePaise / 100, state: paidPaise <= 0 ? "unpaid" : balancePaise === 0 ? "paid" : "part" };
}

/** An amount to collect: positive, at most the balance, at most two decimals. */
export function validatePaymentAmount(amount, balance) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "Enter the amount received." };
  if (Math.round(n * 100) !== n * 100 && Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return { ok: false, error: "The amount can have at most two decimal places." };
  const paise = Math.round(n * 100);
  if (paise > Math.round(Number(balance) * 100)) return { ok: false, error: "The amount is more than the balance due." };
  return { ok: true, amount: paise / 100 };
}
