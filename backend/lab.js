/* =========================================================
   LABORATORY FRONT-OFFICE API  (/api/lab/:businessId)

     POST /tests                      the test catalogue and prices (manager+)
     POST /patients                   register; lab number issued here
     POST /orders                     register an order: tests, bill, sample number, first payment
     POST /orders/:id/status          sample collected -> processing -> report ready -> delivered
     POST /orders/:id/payment         collect (part of) the balance
     POST /orders/:id/cancel          cancel an order and void its bill (manager+)

   READS go through the API, not the browser, so each is limited to the role
   that needs it and logged (ids only, never names, phones or search text):
     GET  /patients?q=                search (2+ characters, 20 results; never a full list)
     GET  /patients/:id               one patient
     GET  /orders?date=               one day's orders
     GET  /bills                      latest bills (cashier+)
     GET  /dues                       orders with a balance due (cashier+)
     GET  /patients/:id/export        everything held about a patient (manager+)
     POST /patients/:id/erase         remove a patient's personal details (manager+)

   NO TEST RESULTS, no reports and no clinical notes are accepted or stored:
   only who, which tests were ordered, the sample number, status and money.
   Audit entries carry record ids and amounts, never a patient's name or phone.
   Refunds are NOT handled by the platform: a cancelled, already-paid order is
   flagged with the amount to hand back so a person settles it.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, todayIST, financialYear, invoiceNumber, computeBill, toPaise,
  validateTest, validatePatient, validateOrderTests, validateOrderDetails, settle, validatePaymentAmount,
  canMove, labNo, sampleNo, FORWARD_STATUSES, MAX_PAYMENTS
} from "../public/js/lab-core.js";

// Patients, orders and bills hold personal data. They live OUTSIDE restaurants/{id}/ because the rules give a business's
// owner access to everything under that path and a deny cannot cancel a grant. Under labData/ the rules allow no browser
// at all, so every read comes through this API. The test catalogue and counters hold no personal data and stay put.
const PRIVATE = new Set(["lab_patients", "lab_orders", "lab_bills"]);
const col = (id, name) => (PRIVATE.has(name) ? `labData/${id}/${name}` : `restaurants/${id}/${name}`);
const ERASED = "Erased patient";
const CONSENT_VERSION = "v1";
const SEARCH_LIMIT = 20;
const publicPatient = (id, p) => ({ id, name: p.name || "", labNo: p.labNo || "", phone: p.phone || "", gender: p.gender || "", age: p.age ?? "", dob: p.dob || "", guardianName: p.guardianName || "", address: p.address || "", registeredOn: p.registeredOn || "", consentRecorded: Boolean(p.consent?.given), erased: p.erased === true });
const stripTimes = d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined });
const fail = (status, error) => Object.assign(new Error(error), { status });
const PAY_MODES = PAYMENT_MODES.filter(mode => mode !== "credit");

export function createLabRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, source: "lab-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("lab audit log failed:", error.message); }
  }
  // A screen that refreshes would otherwise write an audit line every few seconds: one line per person, kind and window is enough.
  const recentlyLogged = new Map();
  const firstLookRecently = key => {
    const now = Date.now(), last = recentlyLogged.get(key);
    if (last && now - last < 10 * 60_000) return false;
    recentlyLogged.set(key, now);
    if (recentlyLogged.size > 5000) for (const [k, t] of recentlyLogged) if (now - t > 10 * 60_000) recentlyLogged.delete(k);
    return true;
  };
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "laboratory") return res.status(404).json({ success: false, error: "Laboratory not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This laboratory's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("lab guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("lab route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  /* ---------- test catalogue ---------- */
  router.post("/tests", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateTest(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "lab_tests")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Test not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });      // orders already placed keep the price they were placed at
      await audit(db, businessId, "test_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "lab_tests")).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, "test_created", req, role, { id: ref.id });
    res.status(201).json({ success: true, id: ref.id });
  }));

  /* ---------- patients ---------- */
  router.post("/patients", limiter, verifyUser, guard("lab.register"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validatePatient(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    // A NEW registration records that the patient (or guardian) was told their details are stored and agreed.
    // The wording shown to staff is the laboratory's own responsibility; this only records that it was confirmed.
    if (!id && req.body.consent !== true) throw fail(400, "Confirm that the patient has been told how their details are stored and agrees.");
    const sameNumber = await db.collection(col(businessId, "lab_patients")).where("phone", "==", v.phone).get();
    const twin = sameNumber.docs.find(d => d.id !== id && String(d.data().name).toLowerCase() === v.name.toLowerCase() && (d.data().dob || "") === v.dob && (d.data().age || "") === v.age);
    if (twin) throw fail(409, `This patient is already registered (lab number ${twin.data().labNo}).`);
    if (id) {
      const ref = db.doc(`${col(businessId, "lab_patients")}/${id}`);
      const current = await ref.get();
      if (!current.exists) throw fail(404, "Patient not found.");
      if (current.data().erased) throw fail(409, "This patient's details have been erased and cannot be edited.");
      await ref.set({ ...v, nameLower: v.name.toLowerCase(), updatedAt: now }, { merge: true });          // the lab number never changes
      await audit(db, businessId, "patient_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "lab_patients")).doc();
    const counterRef = db.doc(`${col(businessId, "counters")}/lab-patient`);
    let number = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      number = labNo(sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.set(ref, { ...v, nameLower: v.name.toLowerCase(), labNo: number, registeredOn: todayIST(), createdBy: req.user.uid, createdAt: now, updatedAt: now, consent: { given: true, version: CONSENT_VERSION, by: req.user.uid, at: now } });
    });
    await audit(db, businessId, "patient_registered", req, role, { id: ref.id, labNo: number });
    res.status(201).json({ success: true, id: ref.id, labNo: number });
  }));


  /* ---------- reads (limited by role, logged by id) ---------- */
  router.get("/patients", limiter, verifyUser, guard("lab.register"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, q = clean(req.query.q, 60);
    if (q.length < 2) throw fail(400, "Type at least 2 characters to search.");
    const coll = db.collection(col(businessId, "lab_patients")), found = new Map();
    const add = snap => snap.docs.forEach(d => { if (!d.data().erased) found.set(d.id, publicPatient(d.id, d.data())); });
    const digits = q.replace(/\D/g, ""), lower = q.toLowerCase(), isLabNo = /^l\d+$/i.test(q);
    if (isLabNo) add(await coll.where("labNo", "==", q.toUpperCase()).limit(SEARCH_LIMIT).get());
    if (digits.length >= 3 && digits.length === q.replace(/\s/g, "").length) add(await coll.where("phone", ">=", digits).where("phone", "<=", `${digits}\uf8ff`).limit(SEARCH_LIMIT).get());
    if (/[a-z]/i.test(q) && !isLabNo) add(await coll.where("nameLower", ">=", lower).where("nameLower", "<=", `${lower}\uf8ff`).limit(SEARCH_LIMIT).get());
    const patients = [...found.values()].slice(0, SEARCH_LIMIT);
    await audit(db, businessId, "patient_search", req, role, { queryLength: q.length, resultIds: patients.map(p => p.id) });
    res.json({ success: true, patients });
  }));

  router.get("/patients/:id", limiter, verifyUser, guard("lab.register"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const snap = await db.doc(`${col(businessId, "lab_patients")}/${id}`).get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    await audit(db, businessId, "patient_viewed", req, role, { id });
    res.json({ success: true, patient: publicPatient(id, snap.data()) });
  }));

  router.get("/orders", limiter, verifyUser, guard("lab.register"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, date = clean(req.query.date, 10) || todayIST();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw fail(400, "Enter a valid date.");
    const snap = await db.collection(col(businessId, "lab_orders")).where("date", "==", date).limit(500).get();
    const orders = snap.docs.map(stripTimes);
    if (firstLookRecently(`${req.user.uid}|orders|${businessId}|${date}`)) await audit(db, businessId, "orders_viewed", req, role, { date, count: orders.length });
    res.json({ success: true, orders });
  }));

  router.get("/bills", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const snap = await db.collection(col(businessId, "lab_bills")).orderBy("createdAt", "desc").limit(100).get();
    const bills = snap.docs.map(stripTimes);
    if (firstLookRecently(`${req.user.uid}|bills|${businessId}`)) await audit(db, businessId, "bills_viewed", req, role, { count: bills.length });
    res.json({ success: true, bills });
  }));

  router.get("/dues", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const snap = await db.collection(col(businessId, "lab_orders")).where("balance", ">", 0).limit(200).get();
    const dues = snap.docs.map(stripTimes).filter(o => o.status !== "cancelled");
    if (firstLookRecently(`${req.user.uid}|dues|${businessId}`)) await audit(db, businessId, "dues_viewed", req, role, { count: dues.length });
    res.json({ success: true, dues });
  }));

  router.get("/patients/:id/export", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const snap = await db.doc(`${col(businessId, "lab_patients")}/${id}`).get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    const [orders, bills] = await Promise.all([
      db.collection(col(businessId, "lab_orders")).where("patientId", "==", id).get(),
      db.collection(col(businessId, "lab_bills")).where("patientId", "==", id).get()
    ]);
    await audit(db, businessId, "patient_exported", req, role, { id, orders: orders.size, bills: bills.size });
    const c = snap.data().consent;
    res.json({ success: true, export: { patient: { ...publicPatient(id, snap.data()), consent: c ? { given: true, version: c.version } : null, erasedReason: snap.data().erasedReason || "" }, orders: orders.docs.map(stripTimes), bills: bills.docs.map(stripTimes), note: "Only the data this system holds: registration details, orders (tests, sample number, status) and bills. It holds no test results or reports." } });
  }));

  // Removes a patient's personal details. Lab number, sample/bill numbers, tests and amounts stay: bills are accounting
  // records, and how long they must be kept is a decision for the laboratory and its accountant.
  router.post("/patients/:id/erase", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60), reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for erasing this patient's details.");
    const ref = db.doc(`${col(businessId, "lab_patients")}/${id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    if (snap.data().erased) throw fail(409, "This patient's details are already erased.");
    const orders = await db.collection(col(businessId, "lab_orders")).where("patientId", "==", id).get();
    if (orders.docs.some(d => !["delivered", "cancelled"].includes(d.data().status))) throw fail(409, "This patient has an order that is still open. Deliver or cancel it first.");
    const bills = await db.collection(col(businessId, "lab_bills")).where("patientId", "==", id).get();
    const now = FieldValue.serverTimestamp();
    const ops = [...orders.docs.map(d => [d.ref, { patientName: ERASED, collectionAddress: "", referredBy: "", updatedAt: now }]), ...bills.docs.map(d => [d.ref, { patientName: ERASED, updatedAt: now }])];
    for (let i = 0; i < ops.length; i += 400) {
      const batch = db.batch();
      ops.slice(i, i + 400).forEach(([r, data]) => batch.update(r, data));
      await batch.commit();
    }
    await ref.set({ name: ERASED, nameLower: "", phone: "", gender: "", dob: "", age: "", guardianName: "", address: "", erased: true, erasedAt: now, erasedBy: req.user.uid, erasedReason: reason, updatedAt: now }, { merge: true });
    await audit(db, businessId, "patient_erased", req, role, { id, labNo: snap.data().labNo, orders: orders.size, bills: bills.size });
    res.json({ success: true, ordersUpdated: orders.size, billsUpdated: bills.size });
  }));

  /* ---------- orders ---------- */
  router.post("/orders", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const body = req.body || {}, today = todayIST();
    const patientId = clean(body.patientId, 60);
    const tests = validateOrderTests(body.testIds);
    if (!tests.ok) throw fail(400, tests.error);
    const details = validateOrderDetails(body);
    if (!details.ok) throw fail(400, details.error);
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAY_MODES.includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const discountPercent = Number(body.discountPercent || 0);
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Concession must be between 0 and 100%.");
    if (discountPercent > 0) {
      if (!can(role, "lab.manage")) throw fail(403, "Only a manager or the owner can give a concession.");
      if (clean(body.reason, 200).length < 3) throw fail(400, "Enter the reason for the concession.");
    }
    const orderRef = db.collection(col(businessId, "lab_orders")).doc(), billRef = db.collection(col(businessId, "lab_bills")).doc();
    const fy = financialYear(today), billCounter = db.doc(`${col(businessId, "counters")}/lab-receipt-${fy}`), sampleCounter = db.doc(`${col(businessId, "counters")}/lab-sample-${today}`);
    const prefix = clean(business.labReceiptPrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "LAB";
    let order, bill;
    await db.runTransaction(async tx => {
      // every read first
      const patientSnap = await tx.get(db.doc(`${col(businessId, "lab_patients")}/${patientId}`));
      const testSnaps = [];
      for (const id of tests.ids) testSnaps.push(await tx.get(db.doc(`${col(businessId, "lab_tests")}/${id}`)));
      const billSeq = await tx.get(billCounter), sampleSeq = await tx.get(sampleCounter);
      if (!patientSnap.exists) throw fail(400, "Patient not found.");
      if (patientSnap.data().erased) throw fail(400, "This patient's details have been erased. Register them again to place an order.");
      const chosen = testSnaps.map(snap => {
        if (!snap.exists || snap.data().active === false) throw fail(400, "One of the chosen tests is not available. Refresh and try again.");
        return { id: snap.id, ...snap.data() };
      });
      const computed = computeBill(chosen.map(t => ({ name: t.name, mrp: Number(t.price), qty: 1, gstPercent: Number(t.gstPercent) })), { billDiscountPercent: discountPercent });
      const total = computed.totals.total;
      if (!(total > 0)) throw fail(409, "These tests have no price set, so there is nothing to bill.");
      let amount = body.payment?.amount === undefined || body.payment?.amount === "" ? total : Number(body.payment.amount);
      if (!Number.isFinite(amount) || amount < 0 || toPaise(amount) > toPaise(total)) throw fail(400, "The amount received cannot be more than the bill total.");
      if (toPaise(amount) !== amount * 100 && Math.abs(toPaise(amount) - amount * 100) > 1e-6) throw fail(400, "The amount can have at most two decimal places.");
      const payments = amount > 0 ? [{ mode, amount, reference: clean(body.payment?.reference, 60), by: req.user.uid, at: todayIST() }] : [];
      const money = settle(total, payments);
      const billNo = Number(billSeq.exists ? billSeq.data().next : 1) || 1, sampleNumber = Number(sampleSeq.exists ? sampleSeq.data().next : 1) || 1, now = FieldValue.serverTimestamp(), patient = patientSnap.data();
      tx.set(billCounter, { next: billNo + 1, updatedAt: now }, { merge: true });
      tx.set(sampleCounter, { next: sampleNumber + 1, date: today, updatedAt: now }, { merge: true });
      const snapshot = chosen.map(t => ({ id: t.id, name: t.name, code: t.code || "", price: t.price, gstPercent: t.gstPercent, hsn: t.hsn || "", sampleType: t.sampleType, fasting: t.fasting === true, turnaroundHours: t.turnaroundHours }));
      const receiptNo = invoiceNumber(prefix, fy, billNo);
      bill = {
        receiptNo, date: today, status: "open", orderId: orderRef.id, patientId, labNo: patient.labNo, patientName: patient.name,
        lines: computed.lines.map(l => ({ name: l.name, mrp: l.mrp, gstPercent: l.gstPercent, net: l.net, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst })), discountPercent, concessionReason: discountPercent > 0 ? clean(body.reason, 200) : "",
        totals: computed.totals, total, payments, paid: money.paid, balance: money.balance, paymentState: money.state,
        gstin: clean(business.gstNumber || business.gstin, 15), labName: business.restaurantName || business.name || "", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      order = {
        labNo: patient.labNo, patientId, patientName: patient.name, date: today, sampleNo: sampleNo(today, sampleNumber), status: "registered",
        tests: snapshot, maxTurnaroundHours: Math.max(...snapshot.map(t => Number(t.turnaroundHours) || 0)), fasting: snapshot.some(t => t.fasting),
        ...details.value, billId: billRef.id, receiptNo, total, paid: money.paid, balance: money.balance, paymentState: money.state,
        createdBy: req.user.uid, createdAt: now, updatedAt: now
      };
      tx.set(billRef, bill);
      tx.set(orderRef, order);
    });
    await audit(db, businessId, "order_registered", req, role, { id: orderRef.id, receiptNo: bill.receiptNo, total: bill.total, paid: bill.paid, tests: order.tests.length, ...(discountPercent ? { discountPercent } : {}) });
    res.status(201).json({ success: true, id: orderRef.id, sampleNo: order.sampleNo, bill: { ...bill, createdAt: undefined } });
  }));

  router.post("/orders/:id/status", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const to = String(req.body?.status || "");
    if (!FORWARD_STATUSES.includes(to)) throw fail(400, "Choose a valid status.");
    const ref = db.doc(`${col(businessId, "lab_orders")}/${clean(req.params.id, 60)}`);
    let balance = 0;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Order not found.");
      const o = snap.data();
      if (!canMove(o.status, to)) throw fail(409, `An order that is ${o.status} cannot be marked ${to}.`);
      balance = Number(o.balance) || 0;
      tx.update(ref, { status: to, [`${to}At`]: FieldValue.serverTimestamp(), [`${to}By`]: req.user.uid, updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, `order_${to}`, req, role, { id: req.params.id, ...(to === "delivered" && balance > 0 ? { deliveredWithBalance: balance } : {}) });
    res.json({ success: true, balance });
  }));

  router.post("/orders/:id/payment", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const mode = String(req.body?.mode || "cash").toLowerCase();
    if (!PAY_MODES.includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const orderRef = db.doc(`${col(businessId, "lab_orders")}/${clean(req.params.id, 60)}`);
    let result;
    await db.runTransaction(async tx => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) throw fail(404, "Order not found.");
      const o = orderSnap.data();
      if (o.status === "cancelled") throw fail(409, "A cancelled order cannot take payment.");
      const billRef = db.doc(`${col(businessId, "lab_bills")}/${o.billId}`), billSnap = await tx.get(billRef);
      if (!billSnap.exists || billSnap.data().status === "void") throw fail(409, "This order's bill is void.");
      const b = billSnap.data();
      if (!(settle(b.total, b.payments).balance > 0)) throw fail(409, "This bill is already fully paid.");
      if ((b.payments || []).length >= MAX_PAYMENTS) throw fail(409, `A bill can take at most ${MAX_PAYMENTS} payments.`);
      const checked = validatePaymentAmount(req.body?.amount, settle(b.total, b.payments).balance);
      if (!checked.ok) throw fail(400, checked.error);
      const payments = [...(b.payments || []), { mode, amount: checked.amount, reference: clean(req.body?.reference, 60), by: req.user.uid, at: todayIST() }];
      const money = settle(b.total, payments), now = FieldValue.serverTimestamp();
      tx.update(billRef, { payments, paid: money.paid, balance: money.balance, paymentState: money.state, updatedAt: now });
      tx.update(orderRef, { paid: money.paid, balance: money.balance, paymentState: money.state, updatedAt: now });
      result = { receiptNo: b.receiptNo, amount: checked.amount, ...money };
    });
    await audit(db, businessId, "order_payment", req, role, { id: req.params.id, receiptNo: result.receiptNo, amount: result.amount, balance: result.balance });
    res.json({ success: true, ...result });
  }));

  router.post("/orders/:id/cancel", limiter, verifyUser, guard("lab.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for cancelling this order.");
    const orderRef = db.doc(`${col(businessId, "lab_orders")}/${clean(req.params.id, 60)}`);
    let refundDue = 0;
    await db.runTransaction(async tx => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) throw fail(404, "Order not found.");
      const o = orderSnap.data();
      if (!canMove(o.status, "cancelled")) throw fail(409, `An order that is ${o.status} cannot be cancelled.`);
      const billRef = db.doc(`${col(businessId, "lab_bills")}/${o.billId}`), billSnap = await tx.get(billRef), now = FieldValue.serverTimestamp();
      refundDue = Number(billSnap.exists ? billSnap.data().paid : 0) || 0;
      if (billSnap.exists && billSnap.data().status !== "void") tx.update(billRef, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now, refundDue });
      tx.update(orderRef, { status: "cancelled", cancelReason: reason, refundDue, cancelledBy: req.user.uid, cancelledAt: now, updatedAt: now });
    });
    await audit(db, businessId, "order_cancelled", req, role, { id: req.params.id, reason, refundDue });
    res.json({ success: true, refundDue });
  }));

  return router;
}
