// Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { validateDoctor, doctorKey, validateExpense, summariseExpenses, dayBook, summariseReferrals, EXPENSE_CATEGORIES, MAX_EXPENSE } from "../public/js/lab-office-core.js";

test("doctor: name needed, phone optional but valid, fields trimmed and cleaned", () => {
  assert.equal(validateDoctor({}).ok, false); assert.equal(validateDoctor({ name: "A" }).ok, false);
  assert.equal(validateDoctor({ name: "Dr Sample", phone: "123" }).ok, false);
  const ok = validateDoctor({ name: "  Dr <b>Sample</b>  ", phone: "+91 98765-43210", clinic: "Sample Clinic" });
  assert.equal(ok.ok, true); assert.equal(ok.value.name, "Dr b Sample /b"); assert.equal(ok.value.phone, "9876543210"); assert.equal(ok.value.active, true);
  assert.equal(validateDoctor({ name: "Dr Sample", phone: "" }).value.phone, "");
  assert.equal(doctorKey("Dr. Sample  Name"), doctorKey("sample name"));
});

test("expense: valid, and every bad input is refused with a message", () => {
  const today = "2026-01-10", good = { date: "2026-01-09", category: "Rent", amount: 1500.5, mode: "upi", note: "January rent" };
  const ok = validateExpense(good, { today }); assert.equal(ok.ok, true); assert.deepEqual([ok.value.amount, ok.value.mode, ok.value.category], [1500.5, "upi", "Rent"]);
  assert.equal(validateExpense({ ...good, date: undefined }, { today }).value.date, today, "no date means today");
  for (const bad of [{ date: "2026-01-11" }, { date: "2026-02-30" }, { date: "x" }, { category: "Nope" }, { category: undefined }, { amount: 0 }, { amount: -5 }, { amount: "abc" }, { amount: 1.234 }, { amount: MAX_EXPENSE + 1 }, { mode: "cheque" }, { note: "" }, { note: "   " }]) assert.equal(validateExpense({ ...good, ...bad }, { today }).ok, false, JSON.stringify(bad));
  assert.ok(EXPENSE_CATEGORIES.includes("Other"));
  assert.equal(validateExpense({ ...good, mode: undefined }, { today }).value.mode, "cash", "mode defaults to cash");
});

test("expense totals: whole paise, by day or month, mode and category; cancelled ones are not counted", () => {
  const list = [
    { date: "2026-01-02", category: "Rent", amount: 0.1, mode: "cash" }, { date: "2026-01-02", category: "Rent", amount: 0.2, mode: "cash" },
    { date: "2026-01-03", category: "Other", amount: 100, mode: "upi" }, { date: "2026-02-01", category: "Rent", amount: 50.25, mode: "bank" },
    { date: "2026-01-02", category: "Rent", amount: 999, mode: "cash", status: "void" }
  ];
  const day = summariseExpenses(list, "day");
  assert.equal(day.rows[0].total, 0.3, "0.1 + 0.2 is exactly 0.30"); assert.equal(day.total.total, 150.55); assert.equal(day.total.count, 4);
  assert.deepEqual(day.total.byMode, { cash: 0.3, upi: 100, card: 0, bank: 50.25 });
  assert.deepEqual(day.categories, [{ category: "Other", total: 100 }, { category: "Rent", total: 50.55 }].sort((a, b) => b.total - a.total));
  assert.deepEqual(summariseExpenses(list, "month").rows.map(r => [r.period, r.total]), [["2026-01", 100.3], ["2026-02", 50.25]]);
  assert.deepEqual(summariseExpenses([]).total, { count: 0, total: 0, byMode: { cash: 0, upi: 0, card: 0, bank: 0 } });
});

test("day book: cash in hand is net cash less cash expenses; result is net received less all expenses; periods with only expenses still show", () => {
  const coll = [{ period: "2026-01-02", billed: 1000, net: 900, netByMode: { cash: 500, upi: 400, card: 0 } }];
  const exp = [{ period: "2026-01-02", total: 250, byMode: { cash: 100, upi: 150, card: 0, bank: 0 } }, { period: "2026-01-03", total: 40, byMode: { cash: 40, upi: 0, card: 0, bank: 0 } }];
  const d = dayBook(coll, exp);
  assert.deepEqual(d.rows[0], { period: "2026-01-02", billed: 1000, netReceived: 900, expenses: 250, cashInHand: 400, result: 650 });
  assert.deepEqual(d.rows[1], { period: "2026-01-03", billed: 0, netReceived: 0, expenses: 40, cashInHand: -40, result: -40 });
  assert.deepEqual(d.total, { billed: 1000, netReceived: 900, expenses: 290, cashInHand: 360, result: 610 });
  assert.deepEqual(dayBook([], []).total, { billed: 0, netReceived: 0, expenses: 0, cashInHand: 0, result: 0 });
});

test("referral report: counts and billed only; list doctors by id, free text by name; cancelled orders and blank referrals are skipped; no commission field", () => {
  const rows = summariseReferrals([
    { referredById: "d1", referredBy: "Dr Sample", total: 100 }, { referredById: "d1", referredBy: "Dr Sample", total: 50.5 },
    { referredBy: "Dr. Typed One", total: 10 }, { referredBy: "typed one", total: 5 }, { referredBy: "", total: 99 }, { referredBy: "Dr Sample", total: 1, status: "cancelled" }
  ]);
  assert.deepEqual(rows.map(r => [r.name, r.orders, r.billed]), [["Dr Sample", 2, 150.5], ["Dr. Typed One", 2, 15]]);
  assert.equal(JSON.stringify(rows).includes("ommission"), false);
});
