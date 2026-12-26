/* =========================================================
   LAB OFFICE API (Phase F): referring doctors, expenses and the day book.
   Everything is per laboratory, behind the same token, membership, permission and subscription checks as the rest of /api/lab.
   An expense is never deleted: it is cancelled with a reason, and stays in the record. Referral commission is not built.
========================================================= */
import { validateDoctor, doctorKey, validateExpense, summariseExpenses, dayBook, summariseReferrals, EXPENSE_CATEGORIES, EXPENSE_MODES } from "../public/js/lab-office-core.js";
import { summariseCollection } from "../public/js/lab-core.js";

const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (status, error) => Object.assign(new Error(error), { status });
const LIMIT = 5000, MAX_DAYS = 370;
const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const stripTimes = d => { const { createdAt, updatedAt, ...rest } = d.data(); return { id: d.id, ...rest }; };

export function mountLabOffice({ router, limiter, verifyUser, guard, run, audit, col, todayIST, FieldValue }) {
  function range(req) {
    const to = clean(req.query.to, 10) || todayIST(), from = clean(req.query.from, 10) || to;
    if (!valid(from) || !valid(to)) throw fail(400, "Enter valid dates.");
    if (from > to) throw fail(400, "The start date is after the end date.");
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 >= MAX_DAYS) throw fail(400, "Choose a period of at most one year.");
    return { from, to, group: req.query.group === "month" ? "month" : "day" };
  }
  const inRange = (db, businessId, name, from, to) => db.collection(col(businessId, name)).where("date", ">=", from).where("date", "<=", to).limit(LIMIT + 1).get();

  /* ---------- doctors ---------- */
  router.get("/doctors", limiter, verifyUser, guard("lab.register", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    let doctors = (await db.collection(col(businessId, "lab_doctors")).limit(1000).get()).docs.map(stripTimes);
    if (req.query.active === "1") doctors = doctors.filter(d => d.active !== false);
    doctors.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    res.json({ success: true, doctors });
  }));

  router.post("/doctors", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, c = validateDoctor(req.body);
    if (!c.ok) throw fail(400, c.errors[0]);
    const all = (await db.collection(col(businessId, "lab_doctors")).limit(1000).get()).docs;
    if (all.some(d => doctorKey(d.data().name) === doctorKey(c.value.name))) throw fail(409, "A doctor with this name is already in the list.");
    const ref = db.collection(col(businessId, "lab_doctors")).doc();
    await ref.set({ ...c.value, createdBy: req.user.uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "lab_doctor_added", req, role, { id: ref.id });
    res.status(201).json({ success: true, id: ref.id });
  }));

  router.post("/doctors/:id", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60), ref = db.doc(`${col(businessId, "lab_doctors")}/${id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Doctor not found.");
    const c = validateDoctor({ ...snap.data(), ...req.body });
    if (!c.ok) throw fail(400, c.errors[0]);
    const all = (await db.collection(col(businessId, "lab_doctors")).limit(1000).get()).docs;
    if (all.some(d => d.id !== id && doctorKey(d.data().name) === doctorKey(c.value.name))) throw fail(409, "Another doctor with this name is already in the list.");
    await ref.set({ ...c.value, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, businessId, "lab_doctor_updated", req, role, { id, active: c.value.active });
    res.json({ success: true });
  }));

  // Orders and billed amounts per referring doctor. Counts and totals only; there is no commission here.
  router.get("/doctors/report", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, { from, to } = range(req), snap = await inRange(db, businessId, "lab_orders", from, to);
    const truncated = snap.docs.length > LIMIT;
    if (truncated) { /* only the first LIMIT orders are counted */ }
    const rows = summariseReferrals(snap.docs.slice(0, LIMIT).map(d => d.data()));
    await audit(db, businessId, "doctor_report_viewed", req, role, { from, to });
    res.json({ success: true, from, to, truncated, doctors: rows });
  }));

  /* ---------- expenses ---------- */
  router.get("/expenses", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, { from, to, group } = range(req), snap = await inRange(db, businessId, "lab_expenses", from, to);
    const truncated = snap.docs.length > LIMIT, all = snap.docs.slice(0, LIMIT).map(stripTimes);
    all.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id)));
    await audit(db, businessId, "expenses_viewed", req, role, { from, to });
    res.json({ success: true, from, to, group, truncated, categories: EXPENSE_CATEGORIES, modes: EXPENSE_MODES, expenses: all.slice(0, 300), shown: Math.min(all.length, 300), count: all.length, ...summariseExpenses(all, group) });
  }));

  router.post("/expenses", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, c = validateExpense(req.body, { today: todayIST() });
    if (!c.ok) throw fail(400, c.errors[0]);
    const ref = db.collection(col(businessId, "lab_expenses")).doc();
    await ref.set({ ...c.value, status: "recorded", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "expense_recorded", req, role, { id: ref.id, amount: c.value.amount, category: c.value.category, mode: c.value.mode });
    res.status(201).json({ success: true, id: ref.id });
  }));

  // Cancel, never delete: the entry stays, marked, with who cancelled it and why.
  router.post("/expenses/:id/void", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60), ref = db.doc(`${col(businessId, "lab_expenses")}/${id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Expense not found.");
    if (snap.data().status === "void") throw fail(409, "This expense is already cancelled.");
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for cancelling this expense.");
    await ref.set({ status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: new Date().toISOString(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, businessId, "expense_voided", req, role, { id, amount: snap.data().amount });
    res.json({ success: true });
  }));

  /* ---------- day book ---------- */
  router.get("/daybook", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, { from, to, group } = range(req);
    const [ledger, bills, expenses] = await Promise.all([inRange(db, businessId, "lab_ledger", from, to), inRange(db, businessId, "lab_bills", from, to), inRange(db, businessId, "lab_expenses", from, to)]);
    const truncated = ledger.docs.length > LIMIT || bills.docs.length > LIMIT || expenses.docs.length > LIMIT;
    const coll = summariseCollection(ledger.docs.slice(0, LIMIT).map(d => d.data()), bills.docs.slice(0, LIMIT).map(d => d.data()), group);
    const exp = summariseExpenses(expenses.docs.slice(0, LIMIT).map(d => d.data()), group);
    await audit(db, businessId, "daybook_viewed", req, role, { from, to, group });
    res.json({ success: true, from, to, group, truncated, ...dayBook(coll.rows, exp.rows) });
  }));
}
