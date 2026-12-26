/* =========================================================
   LAB OFFICE (Phase F): the referring-doctors list, expenses, and the day book that sets expenses against what was collected.
   Pure rules, no I/O, shared by the backend and the screens.

   Not built, on purpose: referral COMMISSION. How a laboratory pays or does not pay a referrer is its own policy (and may have
   legal limits), so nothing here calculates or suggests one. The doctor report only counts orders and billed amounts.
========================================================= */
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const paise = v => Math.round(Number(v) * 100);
const rupees = p => Math.round(p) / 100;
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/* ---------- doctors ---------- */
export function validateDoctor(input = {}) {
  const errors = [], name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the doctor's name.");
  const phone = String(input.phone ?? "").replace(/\D/g, "").slice(-10);
  if (String(input.phone ?? "").trim() && phone.length !== 10) errors.push("Enter a valid 10-digit phone number, or leave it blank.");
  return { ok: !errors.length, errors, value: { name, qualification: text(input.qualification, 100), registrationNo: text(input.registrationNo, 40), speciality: text(input.speciality, 60), phone: String(input.phone ?? "").trim() ? phone : "", clinic: text(input.clinic, 120), notes: text(input.notes, 200), active: input.active !== false } };
}
export const doctorKey = name => String(name || "").toLowerCase().replace(/^dr\.?\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();

/* ---------- expenses ---------- */
export const EXPENSE_CATEGORIES = ["Rent", "Salaries", "Reagents and consumables", "Electricity and water", "Transport", "Maintenance", "Equipment", "Marketing", "Taxes and fees", "Other"];
export const EXPENSE_MODES = ["cash", "upi", "card", "bank"];
export const MAX_EXPENSE = 10_000_000;

export function validateExpense(input = {}, { today } = {}) {
  const errors = [], date = String(input.date || today || "").trim();
  if (!validDate(date)) errors.push("Enter a valid date.");
  else if (today && date > today) errors.push("An expense cannot be dated in the future.");
  const category = EXPENSE_CATEGORIES.find(c => c === input.category);
  if (!category) errors.push("Choose a category.");
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) errors.push("Enter the amount.");
  else if (amount > MAX_EXPENSE) errors.push("That amount is too large. Check it.");
  else if (Math.abs(paise(amount) - amount * 100) > 1e-6) errors.push("The amount can have at most two decimal places.");
  const mode = String(input.mode || "cash").toLowerCase();
  if (!EXPENSE_MODES.includes(mode)) errors.push("Choose cash, UPI, card or bank.");
  const note = text(input.note, 200);
  if (!note) errors.push("Write what the money was spent on.");
  return { ok: !errors.length, errors, value: { date, category, amount: Math.round(amount * 100) / 100, mode, note, reference: text(input.reference, 60), payee: text(input.payee, 80) } };
}

/** Expenses by period (day or month), by payment mode and by category. Cancelled expenses are not counted. All sums in whole paise. */
export function summariseExpenses(list = [], group = "day") {
  const key = d => (group === "month" ? String(d).slice(0, 7) : String(d)), rows = new Map(), cats = new Map();
  const row = k => { if (!rows.has(k)) rows.set(k, { period: k, count: 0, total: 0, byMode: Object.fromEntries(EXPENSE_MODES.map(m => [m, 0])) }); return rows.get(k); };
  let count = 0, total = 0; const byMode = Object.fromEntries(EXPENSE_MODES.map(m => [m, 0]));
  for (const e of list) {
    if (e.status === "void") continue;
    const p = paise(e.amount), mode = EXPENSE_MODES.includes(e.mode) ? e.mode : "cash", r = row(key(e.date));
    r.count++; r.total += p; r.byMode[mode] += p; count++; total += p; byMode[mode] += p; cats.set(e.category || "Other", (cats.get(e.category || "Other") || 0) + p);
  }
  const out = [...rows.values()].sort((a, b) => a.period.localeCompare(b.period)).map(r => ({ period: r.period, count: r.count, total: rupees(r.total), byMode: Object.fromEntries(EXPENSE_MODES.map(m => [m, rupees(r.byMode[m])])) }));
  return { rows: out, total: { count, total: rupees(total), byMode: Object.fromEntries(EXPENSE_MODES.map(m => [m, rupees(byMode[m])])) }, categories: [...cats.entries()].map(([category, p]) => ({ category, total: rupees(p) })).sort((a, b) => b.total - a.total) };
}

/**
 * The day book: for every period, what was received (net of refunds), what was spent, and the two answers a owner wants:
 * cash in hand (net cash received less cash expenses) and the overall result (net received less all expenses).
 * `collectionRows` are the rows of summariseCollection; `expenseRows` those of summariseExpenses. Whole paise throughout.
 */
export function dayBook(collectionRows = [], expenseRows = []) {
  const map = new Map();
  const get = k => { if (!map.has(k)) map.set(k, { period: k, billed: 0, netReceived: 0, netCash: 0, expenses: 0, cashExpenses: 0 }); return map.get(k); };
  for (const r of collectionRows) { const x = get(r.period); x.billed += paise(r.billed); x.netReceived += paise(r.net); x.netCash += paise(r.netByMode?.cash ?? 0); }
  for (const r of expenseRows) { const x = get(r.period); x.expenses += paise(r.total); x.cashExpenses += paise(r.byMode?.cash ?? 0); }
  const rows = [...map.values()].sort((a, b) => a.period.localeCompare(b.period)).map(x => ({ period: x.period, billed: rupees(x.billed), netReceived: rupees(x.netReceived), expenses: rupees(x.expenses), cashInHand: rupees(x.netCash - x.cashExpenses), result: rupees(x.netReceived - x.expenses) }));
  const sum = k => rupees(rows.reduce((s, r) => s + paise(r[k]), 0));
  return { rows, total: { billed: sum("billed"), netReceived: sum("netReceived"), expenses: sum("expenses"), cashInHand: sum("cashInHand"), result: sum("result") } };
}

/** Orders and billed amounts per referring doctor. Counts only; never a commission. A doctor chosen from the list is grouped by id, free text by normalised name. */
export function summariseReferrals(orders = []) {
  const map = new Map();
  for (const o of orders) {
    if (o.status === "cancelled") continue;
    const name = String(o.referredBy || "").trim(), id = o.referredById || "";
    if (!name && !id) continue;
    const key = id || `n:${doctorKey(name)}`, r = map.get(key) || { doctorId: id, name, orders: 0, billed: 0 };
    r.orders++; r.billed += paise(o.total || 0); map.set(key, r);
  }
  return [...map.values()].map(r => ({ ...r, billed: rupees(r.billed) })).sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name));
}
