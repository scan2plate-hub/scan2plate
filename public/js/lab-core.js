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
import { GST_RATES } from "./billing-core.js?v=s2p-91f10b48200f";
import { validatePatient } from "./hospital-core.js?v=s2p-91f10b48200f";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, computeBill, PAYMENT_MODES } from "./billing-core.js?v=s2p-91f10b48200f";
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
export const MAX_PACKAGES_PER_ORDER = 5;
/** Tests and packages (profiles) chosen for one order. At least one of either; duplicates ignored. */
export function validateOrderTests(ids, profileIds = []) {
  const list = value => Array.isArray(value) ? [...new Set(value.map(id => String(id || "").trim()).filter(Boolean))] : [];
  const tests = list(ids), packages = list(profileIds);
  if (!tests.length && !packages.length) return { ok: false, error: "Choose at least one test or package.", ids: [], profileIds: [] };
  if (tests.length > MAX_TESTS_PER_ORDER) return { ok: false, error: `An order can have at most ${MAX_TESTS_PER_ORDER} tests.`, ids: [], profileIds: [] };
  if (packages.length > MAX_PACKAGES_PER_ORDER) return { ok: false, error: `An order can have at most ${MAX_PACKAGES_PER_ORDER} packages.`, ids: [], profileIds: [] };
  return { ok: true, ids: tests, profileIds: packages };
}

/** A refund against a cancelled order: positive, at most what is still owed back, at most two decimals, with a reason. */
export function validateRefund(input = {}, refundable = 0) {
  const n = Number(input.amount);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "Enter the amount handed back." };
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return { ok: false, error: "The amount can have at most two decimal places." };
  const paise = Math.round(n * 100);
  if (paise > Math.round(Number(refundable) * 100)) return { ok: false, error: "That is more than is still to be refunded on this order." };
  const mode = String(input.mode || "cash").toLowerCase();
  if (!["cash", "upi", "card"].includes(mode)) return { ok: false, error: "Choose cash, UPI or card." };
  const reason = String(input.reason ?? "").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (reason.length < 3) return { ok: false, error: "Enter the reason for the refund." };
  return { ok: true, value: { amount: paise / 100, mode, reason, reference: String(input.reference ?? "").replace(/[<>]/g, " ").trim().slice(0, 60) } };
}

/**
 * Collection report from ledger entries ({date, kind: "payment"|"refund", mode, amount}) and bills ({date, total, status, totals.discount}).
 * Money is added in whole paise. group "month" folds days into YYYY-MM.
 */
export function summariseCollection(entries = [], bills = [], group = "day") {
  const key = date => group === "month" ? String(date).slice(0, 7) : String(date);
  const rows = new Map(), modes = ["cash", "upi", "card"];
  const row = k => { if (!rows.has(k)) rows.set(k, { period: k, billed: 0, discount: 0, bills: 0, voided: 0, collected: { cash: 0, upi: 0, card: 0 }, refunded: { cash: 0, upi: 0, card: 0 } }); return rows.get(k); };
  for (const b of bills) {
    const r = row(key(b.date));
    if (b.status === "void") { r.voided += 1; continue; }
    r.bills += 1; r.billed += Math.round(Number(b.total || 0) * 100); r.discount += Math.round(Number(b.totals?.discount || 0) * 100);
  }
  for (const e of entries) {
    const r = row(key(e.date)), mode = modes.includes(e.mode) ? e.mode : "cash", paise = Math.round(Number(e.amount || 0) * 100);
    if (e.kind === "refund") r.refunded[mode] += paise; else if (e.kind === "payment") r.collected[mode] += paise;
  }
  const rupees = v => v / 100, sum = o => modes.reduce((t, m) => t + o[m], 0);
  const out = [...rows.values()].sort((a, b) => a.period.localeCompare(b.period)).map(r => ({
    period: r.period, bills: r.bills, voided: r.voided, billed: rupees(r.billed), discount: rupees(r.discount),
    collected: Object.fromEntries(modes.map(m => [m, rupees(r.collected[m])])), refunded: Object.fromEntries(modes.map(m => [m, rupees(r.refunded[m])])),
    collectedTotal: rupees(sum(r.collected)), refundedTotal: rupees(sum(r.refunded)), net: rupees(sum(r.collected) - sum(r.refunded)),
    netByMode: Object.fromEntries(modes.map(m => [m, rupees(r.collected[m] - r.refunded[m])]))
  }));
  const total = { bills: 0, voided: 0, billed: 0, discount: 0, collectedTotal: 0, refundedTotal: 0, net: 0, netByMode: { cash: 0, upi: 0, card: 0 } };
  for (const r of out) { for (const k of ["bills", "voided", "billed", "discount", "collectedTotal", "refundedTotal", "net"]) total[k] = Math.round((total[k] + r[k]) * 100) / 100; for (const m of modes) total.netByMode[m] = Math.round((total.netByMode[m] + r.netByMode[m]) * 100) / 100; }
  return { rows: out, total };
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

/**
 * The last day an order's report is expected: the registration date plus whole days of its longest turnaround.
 * A turnaround under 24 hours is due the same day. It never claims lateness early.
 */
export function dueDate(date, turnaroundHours) {
  const base = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(base)) return "";
  const days = Math.max(0, Math.floor((Number(turnaroundHours) || 0) / 24));
  return new Date(base + days * 864e5).toISOString().slice(0, 10);
}
/** Past due: not yet ready/delivered/cancelled, and the due date is before today. */
export const isOverdue = (order, today) => ["registered", "collected", "processing"].includes(order?.status) && !!dueDate(order.date, order.maxTurnaroundHours) && dueDate(order.date, order.maxTurnaroundHours) < today;
