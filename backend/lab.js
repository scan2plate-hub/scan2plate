/* =========================================================
   LABORATORY FRONT-OFFICE API  (/api/lab/:businessId)

     POST /tests                      the test catalogue: prices, parameters, units, reference ranges (manager+)
     GET  /tests/:id                  one test's full definition with parameters and ranges (lab staff)
     POST /tests/import               bulk add/update tests by code; dryRun previews (manager+)
     POST /profiles                   a named bundle of tests with its own price (manager+)

   Samples and results (Phase 2). Medical data: API only, role-limited, reads logged by id.
     GET  /samples?date=&status=      the day's samples with their status (lab staff)
     GET  /orders/:id/bench           an order's samples and which tests have results (lab staff)
     POST /samples/:id/status         collected -> received -> processing -> completed, or rejected with a reason
     POST /samples/:id/recollect      a new sample (new accession) after a rejection
     GET  /orders/:id/results/:testId the result sheet for one test of an order (results permission)
     POST /orders/:id/results/:testId save values; formulas and flags are computed here; a change to a saved value needs a reason

   Review, report design and reports (Phase 3).
     POST /orders/:id/results/:testId/verify   technologist verification (verify permission)
     POST /orders/:id/results/:testId/approve  approver sign-off; approved results are locked (approve permission)
     POST /orders/:id/results/:testId/amend    approver correction of a result, with a reason; the approved version is kept
     GET|POST /settings/report                 the laboratory's own report design and signatories (read: lab staff, write: manager+)
     POST /orders/:id/report                   issue a report (a new revision when approved content changed)
     GET  /orders/:id/reports[/:n]             list revisions / read one (logged by id)
   Public, no login (a separate router, /api/lab-verify/:token): says only whether a report number is genuine and current.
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

   Orders, bills and patients never carry test results or clinical notes: those fields are
   refused. Results are accepted only through /orders/:id/results/:testId (Phase 2).
   Audit entries carry record ids and amounts, never a patient's name or phone.
   Refunds are NOT handled by the platform: a cancelled, already-paid order is
   flagged with the amount to hand back so a person settles it.
========================================================= */
import express from "express";
import { randomBytes, createHash } from "node:crypto";
import { resolveAccess, clean } from "./access.js";
import { can, labCan } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { labSubscription } from "../public/js/lab-subscription-core.js";
import {
  PAYMENT_MODES, todayIST, financialYear, invoiceNumber, computeBill, toPaise,
  validatePatient, validateOrderTests, validateRefund, summariseCollection, isOverdue, validateOrderDetails, settle, validatePaymentAmount,
  canMove, labNo, sampleNo, FORWARD_STATUSES, MAX_PAYMENTS, MAX_TESTS_PER_ORDER
} from "../public/js/lab-core.js";
import { validateTestDefinition, listFields, prepareImport, validateProfile } from "../public/js/lab-catalogue-core.js";
import { canVerify, canApprove, isLocked, validateReportSettings, normaliseDesign, reportNo as makeReportNo, isToken, stableStringify, buildReportContent } from "../public/js/lab-report-core.js";
import { mountLabPrices } from "./lab-master.js";
import { mountLabOffice } from "./lab-office.js";
import { mountLabCulture, cultureTestIds, cultureReportContent } from "./lab-culture.js";
import { sellPrice } from "../public/js/lab-price-core.js";
import { planSamples, canMoveSample, recollectAccession, SAMPLE_STATUSES, SAMPLE_REASON_MIN, buildSheet, validateValue } from "../public/js/lab-results-core.js";

// Patients, orders and bills hold personal data. They live OUTSIDE restaurants/{id}/ because the rules give a business's
// owner access to everything under that path and a deny cannot cancel a grant. Under labData/ the rules allow no browser
// at all, so every read comes through this API. The test catalogue and counters hold no personal data and stay put.
// lab_testdefs (a test's parameters and reference ranges) is API-only too: it is read on demand, so the live catalogue list stays small.
const PRIVATE = new Set(["lab_patients", "lab_orders", "lab_bills", "lab_testdefs", "lab_samples", "lab_results", "lab_reports", "lab_settings", "lab_ledger", "lab_refunds", "lab_pricehistory", "lab_doctors", "lab_expenses", "lab_culture_panels", "lab_breakpoints"]);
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
  // keepReadable: a laboratory whose plan has lapsed (but is not suspended) can still READ its own records, reports and exports.
  // Anything that writes, and everything while suspended, stays closed.
  const guard = (permission, { keepReadable = false } = {}) => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "laboratory") return res.status(404).json({ success: false, error: "Laboratory not found." });
      if (!labCan(access.role, access.labRole, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      const subscription = labSubscription(access.business);
      if (subscription.locked && !(subscription.readOnly && keepReadable)) return res.status(402).json({ success: false, error: subscription.message || "This laboratory's subscription is not active. Renew it to continue.", state: subscription.state });
      req.ctx = { db, ...access, subscription };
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
  // The list document (name, price, sample, category, parameter count) is what every screen reads live. The definition
  // (parameters, units, reference ranges) is a second document read on demand. A save that sends no `parameters` keeps the
  // parameters already stored, so the older catalogue form cannot wipe them. Every definition change raises `version`.
  const testRefs = (db, businessId, id) => ({ list: db.doc(`${col(businessId, "lab_tests")}/${id}`), def: db.doc(`${col(businessId, "lab_testdefs")}/${id}`) });

  router.post("/tests", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateTestDefinition(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    const sendsParameters = Array.isArray(req.body.parameters);
    if (id) {
      const refs = testRefs(db, businessId, id);
      const existingList = await refs.list.get();
      if (!existingList.exists) throw fail(404, "Test not found.");
      const before = await refs.def.get();
      const previous = before.exists ? before.data() : {};
      const parameters = sendsParameters ? checked.value.parameters : previous.parameters || [];
      const version = (Number(previous.version) || 0) + 1;
      const value = { ...checked.value, parameters };
      const batch = db.batch();
      batch.set(refs.list, { ...listFields(value), version, updatedAt: now, ...(sendsParameters && existingList.data().masterCode ? { masterDetached: true } : {}) }, { merge: true });      // a laboratory that edits an adopted test's parameters is no longer synced from the master      // orders already placed keep the price they were placed at
      batch.set(refs.def, { parameters, version, updatedAt: now, updatedBy: req.user.uid }, { merge: true });
      await batch.commit();
      await audit(db, businessId, "test_updated", req, role, { id, version });
      return res.json({ success: true, id, version });
    }
    const listRef = db.collection(col(businessId, "lab_tests")).doc();
    const refs = testRefs(db, businessId, listRef.id);
    const batch = db.batch();
    batch.set(refs.list, { ...listFields(checked.value), version: 1, createdAt: now, updatedAt: now });
    batch.set(refs.def, { parameters: checked.value.parameters, version: 1, createdAt: now, updatedAt: now, updatedBy: req.user.uid });
    await batch.commit();
    await audit(db, businessId, "test_created", req, role, { id: listRef.id });
    res.status(201).json({ success: true, id: listRef.id });
  }));

  router.get("/tests/:id", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    const id = clean(req.params.id, 60);
    const refs = testRefs(db, businessId, id);
    const [list, def] = await Promise.all([refs.list.get(), refs.def.get()]);
    if (!list.exists) throw fail(404, "Test not found.");
    res.json({ success: true, test: { id, ...list.data(), createdAt: undefined, updatedAt: undefined, parameters: def.exists ? def.data().parameters || [] : [], version: def.exists ? def.data().version || 1 : 1 } });
  }));

  // Bulk add or update by CODE. A dry run changes nothing and says how many would be created, updated or refused. A real run
  // refuses to start while any row is invalid unless the caller says skipInvalid, so nothing is silently dropped.
  router.post("/tests/import", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const prepared = prepareImport(req.body.rows);
    if (!prepared.ok) throw fail(400, prepared.error);
    const existing = new Map();
    for (const doc of (await db.collection(col(businessId, "lab_tests")).limit(5000).get()).docs) { const code = doc.data().code; if (code) existing.set(code, doc.id); }
    const good = prepared.items.filter(i => i.ok);
    const updates = good.filter(i => i.value.code && existing.has(i.value.code)).length;
    const summary = { total: prepared.items.length, valid: good.length, invalid: prepared.invalid, wouldCreate: good.length - updates, wouldUpdate: updates };
    const problems = prepared.items.filter(i => !i.ok).slice(0, 50).map(i => ({ row: i.row, errors: i.errors }));
    if (req.body.dryRun === true) return res.json({ success: true, dryRun: true, ...summary, problems });
    if (prepared.invalid && req.body.skipInvalid !== true) throw fail(400, `${prepared.invalid} row(s) have problems. Fix them, or import only the valid rows.`);
    if (!good.length) throw fail(400, "There are no valid rows to import.");
    const now = FieldValue.serverTimestamp();
    let created = 0, updated = 0;
    for (let i = 0; i < good.length; i += 100) {                           // 2 writes per test: stay well under the 500-write batch limit
      const batch = db.batch();
      for (const item of good.slice(i, i + 100)) {
        const known = item.value.code ? existing.get(item.value.code) : "";
        const id = known || db.collection(col(businessId, "lab_tests")).doc().id;
        const refs = testRefs(db, businessId, id);
        const hasParameters = item.value.parameters.length > 0;
        if (known) {
          batch.set(refs.list, { ...listFields(item.value), updatedAt: now }, { merge: true });
          if (hasParameters) batch.set(refs.def, { parameters: item.value.parameters, updatedAt: now, updatedBy: req.user.uid }, { merge: true });
          updated++;
        } else {
          batch.set(refs.list, { ...listFields(item.value), version: 1, createdAt: now, updatedAt: now });
          batch.set(refs.def, { parameters: item.value.parameters, version: 1, createdAt: now, updatedAt: now, updatedBy: req.user.uid });
          if (item.value.code) existing.set(item.value.code, id);
          created++;
        }
      }
      await batch.commit();
    }
    await audit(db, businessId, "catalogue_imported", req, role, { created, updated, skipped: prepared.invalid });
    res.json({ success: true, dryRun: false, created, updated, skipped: prepared.invalid, problems });
  }));

  mountLabPrices({ router, limiter, verifyUser, guard, run, audit, col, todayIST, FieldValue, testRefs });
  mountLabOffice({ router, limiter, verifyUser, guard, run, audit, col, todayIST, FieldValue });

  /* ---------- profiles and packages ---------- */
  router.post("/profiles", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateProfile(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    for (const testId of checked.value.testIds) if (!(await db.doc(`${col(businessId, "lab_tests")}/${testId}`).get()).exists) throw fail(400, "One of the chosen tests is not in your catalogue.");
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "lab_profiles")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Profile not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });
      await audit(db, businessId, "profile_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "lab_profiles")).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, "profile_created", req, role, { id: ref.id });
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
  router.get("/patients", limiter, verifyUser, guard("lab.register", { keepReadable: true }), run(async (req, res) => {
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

  router.get("/patients/:id", limiter, verifyUser, guard("lab.register", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const snap = await db.doc(`${col(businessId, "lab_patients")}/${id}`).get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    await audit(db, businessId, "patient_viewed", req, role, { id });
    res.json({ success: true, patient: publicPatient(id, snap.data()) });
  }));

  router.get("/orders", limiter, verifyUser, guard("lab.register", { keepReadable: true }), run(async (req, res) => {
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

  router.get("/patients/:id/export", limiter, verifyUser, guard("lab.manage", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const snap = await db.doc(`${col(businessId, "lab_patients")}/${id}`).get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    const [orders, bills, results] = await Promise.all([
      db.collection(col(businessId, "lab_orders")).where("patientId", "==", id).get(),
      db.collection(col(businessId, "lab_bills")).where("patientId", "==", id).get(),
      db.collection(col(businessId, "lab_results")).where("patientId", "==", id).get()
    ]);
    await audit(db, businessId, "patient_exported", req, role, { id, orders: orders.size, bills: bills.size, results: results.size });
    const c = snap.data().consent;
    res.json({ success: true, export: { patient: { ...publicPatient(id, snap.data()), consent: c ? { given: true, version: c.version } : null, erasedReason: snap.data().erasedReason || "" }, orders: orders.docs.map(stripTimes), bills: bills.docs.map(stripTimes), results: results.docs.map(stripTimes), note: "Only the data this system holds: registration details, orders (tests, sample number, status), bills and entered test results. Reports are not stored." } });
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
    const patientId = clean(body.patientId, 60), doctorId = clean(body.doctorId, 60);
    const tests = validateOrderTests(body.testIds, body.profileIds);
    if (!tests.ok) throw fail(400, tests.error);
    const details = validateOrderDetails(body);
    if (!details.ok) throw fail(400, details.error);
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAY_MODES.includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const discountPercent = Number(body.discountPercent || 0);
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Concession must be between 0 and 100%.");
    if (discountPercent > 0) {
      if (!labCan(role, req.ctx.labRole, "lab.manage")) throw fail(403, "Only a manager or the owner can give a concession.");
      if (clean(body.reason, 200).length < 3) throw fail(400, "Enter the reason for the concession.");
    }
    const orderRef = db.collection(col(businessId, "lab_orders")).doc(), billRef = db.collection(col(businessId, "lab_bills")).doc();
    const fy = financialYear(today), billCounter = db.doc(`${col(businessId, "counters")}/lab-receipt-${fy}`), sampleCounter = db.doc(`${col(businessId, "counters")}/lab-sample-${today}`);
    const prefix = clean(business.labReceiptPrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "LAB";
    let order, bill;
    await db.runTransaction(async tx => {
      // every read first
      const patientSnap = await tx.get(db.doc(`${col(businessId, "lab_patients")}/${patientId}`));
      const doctorSnap = doctorId ? await tx.get(db.doc(`${col(businessId, "lab_doctors")}/${doctorId}`)) : null;
      if (doctorId && (!doctorSnap.exists || doctorSnap.data().active === false)) throw fail(400, "Choose a referring doctor from the list, or type the name.");
      const testSnaps = [], profileSnaps = [];
      for (const id of tests.ids) testSnaps.push(await tx.get(db.doc(`${col(businessId, "lab_tests")}/${id}`)));
      for (const id of tests.profileIds) profileSnaps.push(await tx.get(db.doc(`${col(businessId, "lab_profiles")}/${id}`)));
      const packages = profileSnaps.map(snap => {
        if (!snap.exists || snap.data().active === false) throw fail(400, "One of the chosen packages is not available. Refresh and try again.");
        return { id: snap.id, ...snap.data() };
      });
      const memberSnaps = new Map();
      for (const pkg of packages) for (const testId of pkg.testIds || []) if (!memberSnaps.has(testId)) memberSnaps.set(testId, await tx.get(db.doc(`${col(businessId, "lab_tests")}/${testId}`)));
      const billSeq = await tx.get(billCounter), sampleSeq = await tx.get(sampleCounter);
      if (!patientSnap.exists) throw fail(400, "Patient not found.");
      if (patientSnap.data().erased) throw fail(400, "This patient's details have been erased. Register them again to place an order.");
      const chosen = testSnaps.map(snap => {
        if (!snap.exists || snap.data().active === false) throw fail(400, "One of the chosen tests is not available. Refresh and try again.");
        return { id: snap.id, ...snap.data() };
      });
      // A test inside a chosen package is billed once, as part of the package price.
      const packaged = new Map();
      for (const pkg of packages) for (const testId of pkg.testIds || []) if (!packaged.has(testId)) packaged.set(testId, pkg.name);
      for (const t of chosen) if (packaged.has(t.id)) throw fail(400, `${t.name} is already part of the package ${packaged.get(t.id)}. Remove it from the single tests.`);
      const included = [];
      for (const [testId, snap] of memberSnaps) {
        if (!snap.exists || snap.data().active === false) throw fail(400, `A test in the package ${packaged.get(testId)} is no longer available. Ask a manager to fix the package.`);
        included.push({ id: snap.id, ...snap.data(), packageId: packages.find(pkg => (pkg.testIds || []).includes(snap.id)).id });
      }
      if (chosen.length + included.length > MAX_TESTS_PER_ORDER) throw fail(400, `An order can have at most ${MAX_TESTS_PER_ORDER} tests including those in packages.`);
      const computed = computeBill([
        ...chosen.map(t => ({ name: t.name, mrp: sellPrice(t, { today, emergency: body.emergency === true }).amount, qty: 1, gstPercent: Number(t.gstPercent) })),
        ...packages.map(pkg => ({ name: `${pkg.name} (package)`, mrp: Number(pkg.price), qty: 1, gstPercent: Number(pkg.gstPercent) || 0 }))
      ], { billDiscountPercent: discountPercent });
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
      const snapshot = [...chosen, ...included].map(t => ({ ...(t.packageId ? { packageId: t.packageId } : {}), id: t.id, name: t.name, code: t.code || "", price: chosen.includes(t) ? sellPrice(t, { today, emergency: body.emergency === true }).amount : t.price, gstPercent: t.gstPercent, hsn: t.hsn || "", sampleType: t.sampleType, fasting: t.fasting === true, turnaroundHours: t.turnaroundHours }));
      const receiptNo = invoiceNumber(prefix, fy, billNo);
      bill = {
        receiptNo, date: today, status: "open", emergency: body.emergency === true, orderId: orderRef.id, patientId, labNo: patient.labNo, patientName: patient.name,
        packages: packages.map(pkg => ({ id: pkg.id, name: pkg.name, price: pkg.price, gstPercent: pkg.gstPercent || 0, testIds: pkg.testIds })),
        lines: computed.lines.map(l => ({ name: l.name, mrp: l.mrp, gstPercent: l.gstPercent, net: l.net, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst })), discountPercent, concessionReason: discountPercent > 0 ? clean(body.reason, 200) : "",
        totals: computed.totals, total, payments, paid: money.paid, balance: money.balance, paymentState: money.state,
        gstin: clean(business.gstNumber || business.gstin, 15), labName: business.restaurantName || business.name || "", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      order = {
        labNo: patient.labNo, patientId, patientName: patient.name, date: today, sampleNo: sampleNo(today, sampleNumber), status: "registered",
        tests: snapshot, maxTurnaroundHours: Math.max(...snapshot.map(t => Number(t.turnaroundHours) || 0)), fasting: snapshot.some(t => t.fasting),
        packages: packages.map(pkg => ({ id: pkg.id, name: pkg.name })), ...details.value, ...(doctorSnap ? { referredById: doctorId, referredBy: doctorSnap.data().name } : {}), billId: billRef.id, receiptNo, total, paid: money.paid, balance: money.balance, paymentState: money.state,
        createdBy: req.user.uid, createdAt: now, updatedAt: now
      };
      tx.set(billRef, bill);
      tx.set(orderRef, order);
      if (amount > 0) tx.set(db.collection(col(businessId, "lab_ledger")).doc(), { date: today, kind: "payment", mode, amount, receiptNo, orderId: orderRef.id, by: req.user.uid, createdAt: now });
    });
    await audit(db, businessId, "order_registered", req, role, { id: orderRef.id, receiptNo: bill.receiptNo, total: bill.total, paid: bill.paid, tests: order.tests.length, packages: (order.packages || []).length, ...(discountPercent ? { discountPercent } : {}) });
    try { await ensureSamples(db, businessId, orderRef.id, order); } catch (error) { console.warn("lab samples not created at registration (they are created when the bench is opened):", error.message); }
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
      tx.set(db.collection(col(businessId, "lab_ledger")).doc(), { date: todayIST(), kind: "payment", mode, amount: checked.amount, receiptNo: b.receiptNo, orderId: orderRef.id, by: req.user.uid, createdAt: now });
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
    // Once a result exists the work has been done: cancelling would leave results and reports for a void bill.
    if (!(await db.collection(col(businessId, "lab_results")).where("orderId", "==", clean(req.params.id, 60)).limit(1).get()).empty) throw fail(409, "Results have already been entered for this order, so it cannot be cancelled.");
    let refundDue = 0;
    await db.runTransaction(async tx => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) throw fail(404, "Order not found.");
      const o = orderSnap.data();
      if (!canMove(o.status, "cancelled")) throw fail(409, `An order that is ${o.status} cannot be cancelled.`);
      const billRef = db.doc(`${col(businessId, "lab_bills")}/${o.billId}`), billSnap = await tx.get(billRef), now = FieldValue.serverTimestamp();
      refundDue = Number(billSnap.exists ? billSnap.data().paid : 0) || 0;
      if (billSnap.exists && billSnap.data().status !== "void") tx.update(billRef, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now, refundDue, refunded: 0 });
      tx.update(orderRef, { status: "cancelled", cancelReason: reason, refundDue, refunded: 0, refundPending: refundDue, cancelledBy: req.user.uid, cancelledAt: now, updatedAt: now });
    });
    // The order's samples that were never processed are closed, so they leave the work list and the dashboard.
    const orderId = clean(req.params.id, 60), closed = [];
    for (const d of (await db.collection(col(businessId, "lab_samples")).where("orderId", "==", orderId).get()).docs) {
      const sample = d.data();
      if (!["pending", "collected"].includes(sample.status)) continue;
      await db.doc(`${col(businessId, "lab_samples")}/${d.id}`).update({ status: "rejected", rejectedReason: "Order cancelled", history: [...(sample.history || []), { status: "rejected", at: isoNow(), by: req.user.uid, reason: "Order cancelled" }].slice(-50), updatedAt: FieldValue.serverTimestamp() });
      closed.push(d.id);
    }
    await audit(db, businessId, "order_cancelled", req, role, { id: req.params.id, reason, refundDue, samplesClosed: closed.length });
    res.json({ success: true, refundDue });
  }));


  /* ---------- subscription state (the owner can always see it, even when the laboratory is locked) ---------- */
  router.get("/subscription", limiter, verifyUser, run(async (req, res) => {
    const db = getFirestore(), access = await resolveAccess(db, req.user, req.params.businessId);
    if (!access || normalizeBusinessType(access.business.businessType) !== "laboratory") throw fail(404, "Laboratory not found.");
    const b = access.business;
    res.json({ success: true, subscription: labSubscription(b), planName: clean(b.subscriptionPlanName, 60) || "", canRenew: access.role === "owner" || access.role === "admin" });
  }));

  /* ---------- dashboard ---------- */
  // Counts of work waiting, for whoever may see the work list. Money figures only for those who may bill; patient names only for
  // those who may register patients. Every figure is read from the same records the other screens use; nothing is estimated.
  const SAMPLE_DAY_LIMIT = 2000;                 // one day's work list; a laboratory beyond this narrows by status
const DASH_LIMIT = 300;
  router.get("/dashboard", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId, role, labRole } = req.ctx, today = todayIST();
    const seeMoney = labCan(role, labRole, "lab.bill"), seeNames = labCan(role, labRole, "lab.register");
    const by = (name, field, value) => db.collection(col(businessId, name)).where(field, "==", value).limit(DASH_LIMIT + 1).get();
    const [todays, registered, collected, processing, toCollect, toReceive, entered, verified, ledger, dues] = await Promise.all([
      by("lab_orders", "date", today), by("lab_orders", "status", "registered"), by("lab_orders", "status", "collected"), by("lab_orders", "status", "processing"),
      by("lab_samples", "status", "pending"), by("lab_samples", "status", "collected"), by("lab_results", "status", "entered"), by("lab_results", "status", "verified"),
      seeMoney ? by("lab_ledger", "date", today) : null,
      seeMoney ? db.collection(col(businessId, "lab_orders")).where("balance", ">", 0).limit(DASH_LIMIT + 1).get() : null
    ]);
    const truncated = [todays, registered, collected, processing, toCollect, toReceive, entered, verified, ledger, dues].some(r => r && r.docs.length > DASH_LIMIT);
    const rows = r => r.docs.slice(0, DASH_LIMIT).map(d => ({ id: d.id, ...d.data() }));
    const todayOrders = rows(todays).filter(o => o.status !== "cancelled"), byStatus = {};
    for (const o of todayOrders) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
    const open = [...rows(registered), ...rows(collected), ...rows(processing)];
    const out = {
      success: true, date: today, truncated,
      today: { orders: todayOrders.length, cancelled: rows(todays).length - todayOrders.length, byStatus },
      attention: {
        samplesToCollect: Math.min(toCollect.docs.length, DASH_LIMIT), samplesToReceive: Math.min(toReceive.docs.length, DASH_LIMIT),
        resultsToVerify: rows(entered).filter(r => r.complete === true).length, resultsIncomplete: rows(entered).filter(r => r.complete !== true).length,
        resultsToApprove: Math.min(verified.docs.length, DASH_LIMIT), overdueOrders: open.filter(o => isOverdue(o, today)).length, openOrders: open.length
      }
    };
    if (seeMoney) {
      const entries = rows(ledger), paise = kind => entries.filter(e => e.kind === kind).reduce((n, e) => n + Math.round(Number(e.amount || 0) * 100), 0);
      out.money = { billedToday: todayOrders.reduce((n, o) => n + Math.round(Number(o.total || 0) * 100), 0) / 100, receivedToday: paise("payment") / 100, refundedToday: paise("refund") / 100,
        duesCount: rows(dues).filter(o => o.status !== "cancelled").length, duesAmount: rows(dues).filter(o => o.status !== "cancelled").reduce((n, o) => n + Math.round(Number(o.balance || 0) * 100), 0) / 100 };
    }
    if (seeNames) out.latest = todayOrders.slice().sort((a, b) => String(b.sampleNo).localeCompare(String(a.sampleNo))).slice(0, 8).map(o => ({ id: o.id, sampleNo: o.sampleNo, labNo: o.labNo, patientName: o.patientName, status: o.status, tests: (o.tests || []).length }));
    res.json(out);
  }));

  /* ---------- refunds (records, not payments) ----------
     The app never moves money. A refund here is the record that cash/UPI/card was handed back for a cancelled order. */
  router.post("/orders/:id/refund", limiter, verifyUser, guard("lab.void"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const orderRef = db.doc(`${col(businessId, "lab_orders")}/${clean(req.params.id, 60)}`), today = todayIST(), fy = financialYear(today);
    const counter = db.doc(`${col(businessId, "counters")}/lab-refund-${fy}`), refundRef = db.collection(col(businessId, "lab_refunds")).doc();
    const prefix = clean(business.labReceiptPrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "LAB";
    let result;
    await db.runTransaction(async tx => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) throw fail(404, "Order not found.");
      const o = orderSnap.data();
      if (o.status !== "cancelled") throw fail(409, "Only a cancelled order can be refunded. Cancel the order first.");
      const billRef = db.doc(`${col(businessId, "lab_bills")}/${o.billId}`), [billSnap, seq] = [await tx.get(billRef), await tx.get(counter)];
      const b = billSnap.exists ? billSnap.data() : {}, due = Number(o.refundDue) || 0, already = Number(o.refunded) || 0;
      const checked = validateRefund(req.body, Math.round((due - already) * 100) / 100);
      if (!checked.ok) throw fail(400, checked.error);
      const n = Number(seq.exists ? seq.data().next : 1) || 1, now = FieldValue.serverTimestamp(), refundNo = invoiceNumber(`${prefix}-R`, fy, n);
      const refunded = Math.round((already + checked.value.amount) * 100) / 100, pending = Math.round((due - refunded) * 100) / 100;
      tx.set(counter, { next: n + 1, updatedAt: now }, { merge: true });
      tx.set(refundRef, { refundNo, orderId: orderRef.id, billId: o.billId, receiptNo: o.receiptNo, ...checked.value, date: today, by: req.user.uid, createdAt: now });
      tx.set(db.collection(col(businessId, "lab_ledger")).doc(), { date: today, kind: "refund", mode: checked.value.mode, amount: checked.value.amount, receiptNo: o.receiptNo, refundNo, orderId: orderRef.id, by: req.user.uid, createdAt: now });
      tx.update(orderRef, { refunded, refundPending: pending, updatedAt: now });
      if (billSnap.exists) tx.update(billRef, { refunded, updatedAt: now });
      result = { refundNo, amount: checked.value.amount, refunded, pending };
    });
    await audit(db, businessId, "order_refunded", req, role, { id: orderRef.id, refundNo: result.refundNo, amount: result.amount, pending: result.pending });
    res.status(201).json({ success: true, ...result });
  }));
  router.get("/orders/:id/refunds", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    const snap = await db.collection(col(businessId, "lab_refunds")).where("orderId", "==", clean(req.params.id, 60)).get();
    res.json({ success: true, refunds: snap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined })).sort((a, b) => String(a.refundNo).localeCompare(String(b.refundNo))) });
  }));

  /* ---------- collection report ---------- */
  const COLLECTION_MAX_DAYS = 370, COLLECTION_LIMIT = 5000;
  router.get("/collection", limiter, verifyUser, guard("lab.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
    const to = clean(req.query.to, 10) || todayIST(), from = clean(req.query.from, 10) || to;
    if (!valid(from) || !valid(to)) throw fail(400, "Enter valid dates.");
    if (from > to) throw fail(400, "The start date is after the end date.");
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 >= COLLECTION_MAX_DAYS) throw fail(400, "Choose a period of at most one year.");
    const group = req.query.group === "month" ? "month" : "day";
    const [ledger, bills] = await Promise.all([
      db.collection(col(businessId, "lab_ledger")).where("date", ">=", from).where("date", "<=", to).limit(COLLECTION_LIMIT + 1).get(),
      db.collection(col(businessId, "lab_bills")).where("date", ">=", from).where("date", "<=", to).limit(COLLECTION_LIMIT + 1).get()
    ]);
    const truncated = ledger.docs.length > COLLECTION_LIMIT || bills.docs.length > COLLECTION_LIMIT;
    const report = summariseCollection(ledger.docs.slice(0, COLLECTION_LIMIT).map(d => d.data()), bills.docs.slice(0, COLLECTION_LIMIT).map(d => d.data()), group);
    if (firstLookRecently(`${req.user.uid}|collection|${businessId}|${from}|${to}`)) await audit(db, businessId, "collection_viewed", req, role, { from, to, group });
    res.json({ success: true, from, to, group, truncated, ...report });
  }));

  /* ---------- samples ---------- */
  // One sample per sample type in an order. Created when the order is registered, or when the bench is first opened for an older
  // order. The id is fixed (order + type) so creating twice, even at the same moment, can never make a duplicate.
  async function ensureSamples(db, businessId, orderId, order) {
    const plan = planSamples(order.sampleNo, order.tests || []), now = FieldValue.serverTimestamp();
    if (!plan.length) return;
    await db.runTransaction(async tx => {
      const refs = plan.map(item => db.doc(`${col(businessId, "lab_samples")}/${orderId}_${item.sampleType}`));
      const snaps = [];
      for (const ref of refs) snaps.push(await tx.get(ref));
      plan.forEach((item, i) => {
        if (snaps[i].exists) return;
        tx.set(refs[i], { orderId, patientId: order.patientId, labNo: order.labNo, date: order.date, accession: item.accession, sampleType: item.sampleType, testIds: item.testIds, status: "pending", attempt: 0, history: [], createdAt: now, updatedAt: now });
      });
    });
  }
  const isoNow = () => new Date().toISOString();
  const publicSample = d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined });
  async function loadOrder(db, businessId, id) {
    const snap = await db.doc(`${col(businessId, "lab_orders")}/${clean(id, 60)}`).get();
    if (!snap.exists) throw fail(404, "Order not found.");
    return { id: snap.id, ...snap.data() };
  }
  const resultId = (orderId, testId) => `${orderId}_${testId}`;

  router.get("/samples", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todayIST();
    const status = String(req.query.status || "open");
    if (status !== "open" && status !== "all" && !SAMPLE_STATUSES.includes(status)) throw fail(400, "Choose a valid status.");
    const snap = await db.collection(col(businessId, "lab_samples")).where("date", "==", date).limit(SAMPLE_DAY_LIMIT + 1).get();
    const open = new Set(["pending", "collected", "received", "processing"]);
    const samples = snap.docs.map(publicSample).filter(x => status === "all" || (status === "open" ? open.has(x.status) : x.status === status)).sort((a, b) => String(a.accession).localeCompare(String(b.accession))).slice(0, 300);
    if (firstLookRecently(`${req.user.uid}|samples|${date}`)) await audit(db, businessId, "samples_viewed", req, role, { date, count: samples.length });
    res.json({ success: true, date, samples: samples.slice(0, SAMPLE_DAY_LIMIT), truncated: snap.size > SAMPLE_DAY_LIMIT });
  }));

  router.get("/orders/:id/bench", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const order = await loadOrder(db, businessId, req.params.id);
    if (order.status === "cancelled") throw fail(409, "This order was cancelled.");
    await ensureSamples(db, businessId, order.id, order);
    const [samples, results] = await Promise.all([
      db.collection(col(businessId, "lab_samples")).where("orderId", "==", order.id).get(),
      db.collection(col(businessId, "lab_results")).where("orderId", "==", order.id).get()
    ]);
    if (firstLookRecently(`${req.user.uid}|bench|${order.id}`)) await audit(db, businessId, "bench_viewed", req, role, { id: order.id });
    res.json({
      success: true,
      order: { id: order.id, sampleNo: order.sampleNo, labNo: order.labNo, patientName: order.patientName, date: order.date, status: order.status, tests: (order.tests || []).map(t => ({ id: t.id, name: t.name, sampleType: t.sampleType })) },
      samples: samples.docs.map(publicSample).sort((a, b) => String(a.accession).localeCompare(String(b.accession))),
      results: results.docs.map(d => ({ testId: d.data().testId, complete: d.data().complete === true, flagged: d.data().flagged || 0, status: d.data().status || "entered" }))
    });
  }));

  router.post("/samples/:id/status", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const to = String(req.body?.status || ""), reason = clean(req.body?.reason, 200);
    if (!SAMPLE_STATUSES.includes(to) || to === "pending") throw fail(400, "Choose a valid status.");
    if (to === "rejected" && reason.length < SAMPLE_REASON_MIN) throw fail(400, "Enter the reason for rejecting this sample.");
    const ref = db.doc(`${col(businessId, "lab_samples")}/${clean(req.params.id, 80)}`);
    const first = await ref.get();
    if (!first.exists) throw fail(404, "Sample not found.");
    const sample = first.data();
    // Looked up outside the transaction: which tests of this sample have results, and which need them before it can be completed.
    const resultSnaps = await Promise.all(sample.testIds.map(testId => db.doc(`${col(businessId, "lab_results")}/${resultId(sample.orderId, testId)}`).get()));
    if (to === "rejected" && resultSnaps.some(r => r.exists)) throw fail(409, "Results have already been entered for this sample, so it cannot be rejected. Correct the results instead.");
    if (to === "completed") {
      const cultureIds = await cultureTestIds(db, col, businessId);
      for (let i = 0; i < sample.testIds.length; i++) {
        const def = await db.doc(`${col(businessId, "lab_testdefs")}/${sample.testIds[i]}`).get();
        const needs = (def.exists && (def.data().parameters || []).length > 0) || cultureIds.has(sample.testIds[i]);
        if (needs && !(resultSnaps[i].exists && resultSnaps[i].data().complete === true)) throw fail(409, "Enter every result for this sample before completing it.");
      }
    }
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), s = snap.data();
      if (!canMoveSample(s.status, to)) throw fail(409, `A sample that is ${s.status} cannot be marked ${to}.`);
      const history = [...(s.history || []), { status: to, at: isoNow(), by: req.user.uid, ...(reason ? { reason } : {}) }].slice(-50);
      tx.update(ref, { status: to, history, [`${to}At`]: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), ...(to === "rejected" ? { rejectedReason: reason } : {}) });
    });
    await audit(db, businessId, `sample_${to}`, req, role, { id: ref.id, accession: sample.accession });
    res.json({ success: true });
  }));

  router.post("/samples/:id/recollect", limiter, verifyUser, guard("lab.collect"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const ref = db.doc(`${col(businessId, "lab_samples")}/${clean(req.params.id, 80)}`);
    let created = null;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Sample not found.");
      const old = snap.data();
      if (old.status !== "rejected") throw fail(409, "Only a rejected sample can be recollected.");
      if (old.recollected) throw fail(409, "A new sample was already requested for this one.");
      const attempt = (Number(old.attempt) || 0) + 1, now = FieldValue.serverTimestamp();
      const next = db.doc(`${col(businessId, "lab_samples")}/${old.orderId}_${old.sampleType}_r${attempt}`);
      created = { id: next.id, accession: recollectAccession(old.accession, attempt) };
      tx.set(next, { orderId: old.orderId, patientId: old.patientId, labNo: old.labNo, date: old.date, accession: created.accession, sampleType: old.sampleType, testIds: old.testIds, status: "pending", attempt, recollectOf: ref.id, history: [], createdAt: now, updatedAt: now });
      tx.update(ref, { recollected: true, recollectedAs: next.id, updatedAt: now });
    });
    await audit(db, businessId, "sample_recollect", req, role, { id: ref.id, newId: created.id });
    res.status(201).json({ success: true, ...created });
  }));

  /* ---------- results ---------- */
  const ENTRY_STATES = new Set(["received", "processing"]);
  async function resultContext(db, businessId, orderId, testId) {
    const order = await loadOrder(db, businessId, orderId);
    if (order.status === "cancelled") throw fail(409, "This order was cancelled.");
    const line = (order.tests || []).find(t => t.id === testId);
    if (!line) throw fail(404, "That test is not part of this order.");
    await ensureSamples(db, businessId, order.id, order);
    const samples = (await db.collection(col(businessId, "lab_samples")).where("orderId", "==", order.id).get()).docs.map(publicSample);
    // The newest sample of the matching type that carries this test (a recollection replaces a rejected one).
    const sample = samples.filter(x => x.testIds.includes(testId)).sort((a, b) => (b.attempt || 0) - (a.attempt || 0))[0] || null;
    const [patientSnap, defSnap, resultSnap] = await Promise.all([
      db.doc(`${col(businessId, "lab_patients")}/${order.patientId}`).get(),
      db.doc(`${col(businessId, "lab_testdefs")}/${testId}`).get(),
      db.doc(`${col(businessId, "lab_results")}/${resultId(order.id, testId)}`).get()
    ]);
    const patient = patientSnap.exists ? patientSnap.data() : {};
    const existing = resultSnap.exists ? resultSnap.data() : null;
    // A saved result keeps the definition it was entered against, so a later catalogue edit cannot silently re-judge it.
    const parameters = existing ? existing.parameters : defSnap.exists ? defSnap.data().parameters || [] : [];
    const version = existing ? existing.testVersion : defSnap.exists ? defSnap.data().version || 1 : 1;
    return { order, line, sample, patient, existing, parameters, version, onDate: new Date(`${order.date}T12:00:00Z`) };
  }
  const ageText = days => (days === null || days === undefined ? "" : days < 60 ? `${days} days` : days < 730 ? `${Math.floor(days / 30)} months` : `${Math.floor(days / 365)} years`);
  const sheetPayload = (c, entered) => {
    const sheet = buildSheet(c.parameters, entered, c.patient, c.onDate);
    return { sheet, patient: { labNo: c.order.labNo, name: c.order.patientName, gender: c.patient.gender || "", age: ageText(sheet.context.ageDays), ageDays: sheet.context.ageDays } };
  };

  router.get("/orders/:id/results/:testId", limiter, verifyUser, guard("lab.results"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const c = await resultContext(db, businessId, clean(req.params.id, 60), clean(req.params.testId, 60));
    const entered = c.existing?.entered || {};
    const { sheet, patient } = sheetPayload(c, entered);
    if (firstLookRecently(`${req.user.uid}|results|${c.order.id}|${c.line.id}`)) await audit(db, businessId, "results_viewed", req, role, { orderId: c.order.id, testId: c.line.id });
    res.json({
      success: true, test: { id: c.line.id, name: c.line.name }, version: c.version, parameters: c.parameters, entered, patient,
      sample: c.sample ? { id: c.sample.id, accession: c.sample.accession, status: c.sample.status } : null, canEnter: !!c.sample && ENTRY_STATES.has(c.sample.status) && !isLocked(c.existing), status: c.existing?.status || "", remarks: c.existing?.remarks || "", revision: c.existing?.revision || 0, revisions: (c.existing?.revisions || []).length, verifiedAt: c.existing?.verifiedAt || "", approvedAt: c.existing?.approvedAt || "",
      rows: sheet.rows, complete: c.existing?.complete === true, history: (c.existing?.history || []).slice(-20).reverse()
    });
  }));

  const REMARKS_MAX = 500;
  // One handler for a normal save (lab.results) and an approver's amendment (lab.approve). Both recompute everything here.
  const saveResult = amend => run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const orderId = clean(req.params.id, 60), testId = clean(req.params.testId, 60);
    const submitted = req.body?.values;
    if (!submitted || typeof submitted !== "object" || Array.isArray(submitted)) throw fail(400, "Send the values to save.");
    const c = await resultContext(db, businessId, orderId, testId);
    if (amend) { if (!c.existing) throw fail(404, "There is no saved result to amend."); }
    else {
      if (isLocked(c.existing)) throw fail(409, "This result is approved and locked. An approver can amend it, with a reason.");
      if (!c.sample || !ENTRY_STATES.has(c.sample.status)) throw fail(409, "Receive the sample before entering results.");
    }
    if (!c.parameters.length) throw fail(400, "This test has no parameters. Add them in the test catalogue first.");
    const byCode = new Map(c.parameters.map(p => [p.code, p]));
    const previous = c.existing?.entered || {}, next = { ...previous }, changes = [];
    for (const [code, raw] of Object.entries(submitted)) {
      const p = byCode.get(code);
      if (!p) throw fail(400, `Unknown parameter ${clean(code, 20)}.`);
      if (p.formula) continue;                                           // calculated here; anything sent for it is ignored
      const checked = validateValue(p, raw);
      if (!checked.ok) throw fail(400, checked.error);
      const before = previous[code] ?? null;
      if (before === checked.value) continue;
      changes.push({ code, from: before, to: checked.value });
      if (checked.value === null) delete next[code]; else next[code] = checked.value;
    }
    const oldRemarks = c.existing?.remarks || "";
    const remarks = typeof req.body?.remarks === "string" ? clean(req.body.remarks, REMARKS_MAX) : oldRemarks;
    if (remarks !== oldRemarks) changes.push({ code: "_remarks", from: oldRemarks || null, to: remarks || null });
    if (!changes.length) return res.json({ success: true, unchanged: true });
    const corrected = changes.some(x => x.from !== null);
    const reason = clean(req.body?.reason, 200);
    if ((corrected || amend) && reason.length < SAMPLE_REASON_MIN) throw fail(400, amend ? "Enter the reason for amending this result." : "Enter the reason for changing a saved result.");
    const sheet = buildSheet(c.parameters, next, c.patient, c.onDate);
    if (sheet.problems.length) throw fail(400, sheet.problems[0]);
    const complete = c.parameters.filter(p => !p.formula).every(p => next[p.code] !== undefined && next[p.code] !== null);
    const flagged = sheet.rows.filter(r => r.flag && r.flag !== "normal").length;
    const ref = db.doc(`${col(businessId, "lab_results")}/${resultId(orderId, testId)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), live = snap.exists ? snap.data() : null;
      if (!!live !== !!c.existing || (live && (live.history || []).length !== (c.existing.history || []).length)) throw fail(409, "These results were just changed by someone else. Reload and try again.");
      const history = [...(live?.history || []), { at: isoNow(), by: req.user.uid, changes, ...(amend ? { amended: true } : {}), ...(corrected || amend ? { reason } : {}) }].slice(-200);
      const now = FieldValue.serverTimestamp(), wasApproved = live?.status === "approved";
      // Amending an approved result keeps the approved version, so what was once signed off can always be seen.
      const revisions = wasApproved ? [...(live.revisions || []), { revision: live.revision || 0, entered: live.entered, remarks: live.remarks || "", approvedBy: live.approvedBy || "", approvedAt: live.approvedAt || "" }].slice(-20) : live?.revisions || [];
      tx.set(ref, {
        orderId, testId, testName: c.line.name, testVersion: c.version, sampleId: c.sample?.id || live?.sampleId || "", patientId: c.order.patientId, labNo: c.order.labNo, date: c.order.date,
        parameters: c.parameters, entered: next, remarks, complete, flagged, history, revisions, revision: wasApproved ? (live.revision || 0) + 1 : live?.revision || 0,
        status: "entered", verifiedBy: "", verifiedAt: "", approvedBy: "", approvedAt: "",           // any change withdraws verification and approval
        updatedBy: req.user.uid, updatedAt: now, createdAt: live?.createdAt || now, createdBy: live?.createdBy || req.user.uid
      });
    });
    await audit(db, businessId, amend ? "result_amended" : corrected ? "result_corrected" : "result_saved", req, role, { orderId, testId, changed: changes.length, flagged });
    res.json({ success: true, complete, flagged, rows: sheet.rows });
  });
  router.post("/orders/:id/results/:testId", limiter, verifyUser, guard("lab.results"), saveResult(false));
  router.post("/orders/:id/results/:testId/amend", limiter, verifyUser, guard("lab.approve"), saveResult(true));

  /* ---------- verification and approval ---------- */
  const review = (to, check, message) => run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const orderId = clean(req.params.id, 60), testId = clean(req.params.testId, 60);
    const ref = db.doc(`${col(businessId, "lab_results")}/${resultId(orderId, testId)}`);
    const settings = to === "approved" ? (await db.doc(`${col(businessId, "lab_settings")}/report`).get()) : null;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "There is no saved result for this test.");
      const r = snap.data();
      if (!check(r)) throw fail(409, message(r));
      if (to === "approved" && settings?.exists && settings.data().twoPersonApproval === true && r.verifiedBy === req.user.uid) throw fail(403, "Your laboratory requires a different person to approve a result than the one who verified it.");
      const at = isoNow();
      tx.update(ref, { status: to, [`${to === "verified" ? "verifiedBy" : "approvedBy"}`]: req.user.uid, [`${to === "verified" ? "verifiedAt" : "approvedAt"}`]: at, history: [...(r.history || []), { at, by: req.user.uid, action: to }].slice(-200), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, `result_${to}`, req, role, { orderId, testId });
    res.json({ success: true, status: to });
  });
  router.post("/orders/:id/results/:testId/verify", limiter, verifyUser, guard("lab.verify"), review("verified", canVerify, r => r.status !== "entered" ? `This result is already ${r.status}.` : "Enter every value before verifying."));
  router.post("/orders/:id/results/:testId/approve", limiter, verifyUser, guard("lab.approve"), review("approved", canApprove, r => r.status === "approved" ? "This result is already approved." : "A technologist must verify this result first."));

  mountLabCulture({ router, limiter, verifyUser, guard, run, audit, col, FieldValue, loadOrder, ensureSamples, publicSample, resultId, isoNow, stableStringify, ENTRY_STATES, isLocked, REASON_MIN: SAMPLE_REASON_MIN });

  /* ---------- report design ---------- */
  router.get("/settings/report", limiter, verifyUser, guard("lab.collect", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId, business } = req.ctx;
    const snap = await db.doc(`${col(businessId, "lab_settings")}/report`).get();
    const saved = snap.exists ? snap.data() : null;
    res.json({ success: true, configured: !!saved, settings: { labName: business.restaurantName || business.name || "", address: "", phone: "", email: "", website: "", accreditation: "", footerNote: "", logo: "", signatories: [], twoPersonApproval: false, ...normaliseDesign(saved || {}), ...(saved || {}), updatedAt: undefined } });
  }));
  router.post("/settings/report", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateReportSettings(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    await db.doc(`${col(businessId, "lab_settings")}/report`).set({ ...checked.value, twoPersonApproval: req.body?.twoPersonApproval === true, updatedBy: req.user.uid, updatedAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "report_settings_updated", req, role, { signatories: checked.value.signatories.length, logo: !!checked.value.logo });
    res.json({ success: true });
  }));

  /* ---------- reports ---------- */
  const reportsOf = async (db, businessId, orderId) => (await db.collection(col(businessId, "lab_reports")).where("orderId", "==", orderId).get()).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.revision - b.revision);

  router.post("/orders/:id/report", limiter, verifyUser, guard("lab.approve"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const order = await loadOrder(db, businessId, clean(req.params.id, 60));
    if (order.status === "cancelled") throw fail(409, "This order was cancelled.");
    const settingsSnap = await db.doc(`${col(businessId, "lab_settings")}/report`).get();
    if (!settingsSnap.exists) throw fail(409, "Set up the report design (laboratory name and signatory) before issuing a report.");
    const settings = settingsSnap.data();
    const signatory = (settings.signatories || []).find(s => s.id === clean(req.body?.signatoryId, 12)) || (settings.signatories || [])[0];
    if (!signatory) throw fail(409, "Add at least one authorised signatory in the report design before issuing a report.");
    const [resultDocs, sampleDocs, patientSnap, previous] = await Promise.all([
      db.collection(col(businessId, "lab_results")).where("orderId", "==", order.id).get(),
      db.collection(col(businessId, "lab_samples")).where("orderId", "==", order.id).get(),
      db.doc(`${col(businessId, "lab_patients")}/${order.patientId}`).get(),
      reportsOf(db, businessId, order.id)
    ]);
    const results = resultDocs.docs.map(d => d.data());
    const approved = results.filter(r => r.status === "approved");
    if (!approved.length) throw fail(409, "No result in this order has been approved yet.");
    const patientDoc = patientSnap.exists ? patientSnap.data() : {}, onDate = new Date(`${order.date}T12:00:00Z`);
    const tests = approved.sort((a, b) => String(a.testName).localeCompare(String(b.testName))).map(r => ({ name: r.testName, rows: r.kind === "culture" ? [] : buildSheet(r.parameters, r.entered, patientDoc, onDate).rows, ...(r.kind === "culture" ? { culture: cultureReportContent(r.culture, "") } : {}), remarks: r.remarks || "", approvedOn: String(r.approvedAt || "").slice(0, 10) }));
    const approvedIds = new Set(approved.map(r => r.testId)), pending = [], cultureIds = await cultureTestIds(db, col, businessId);
    for (const line of order.tests || []) {
      if (approvedIds.has(line.id)) continue;
      const def = await db.doc(`${col(businessId, "lab_testdefs")}/${line.id}`).get();
      if ((def.exists && (def.data().parameters || []).length) || cultureIds.has(line.id)) pending.push(line.name);
    }
    const ctx = buildSheet([], {}, patientDoc, onDate).context;
    const samples = sampleDocs.docs.map(d => d.data()).filter(x => x.status !== "rejected");
    const content = buildReportContent({
      settings, signatory, order, samples, tests, pending,
      patient: { name: order.patientName, labNo: order.labNo, gender: patientDoc.gender || "", age: ageText(ctx.ageDays) }
    });
    const hash = createHash("sha256").update(stableStringify(content)).digest("hex");
    const latest = previous[previous.length - 1] || null;
    if (latest && latest.hash === hash) throw fail(409, `Nothing has changed since revision ${latest.revision}, so no new report was made.`);
    const revision = latest ? latest.revision + 1 : 1, token = randomBytes(16).toString("hex"), now = FieldValue.serverTimestamp(), issuedOn = todayIST();
    const fy = financialYear(issuedOn), counter = db.doc(`${col(businessId, "counters")}/lab-report-${fy}`);
    const newRef = db.doc(`${col(businessId, "lab_reports")}/${order.id}_r${revision}`);
    let number = latest?.reportNo || "";
    await db.runTransaction(async tx => {
      const [counterSnap, dupe] = [latest ? null : await tx.get(counter), await tx.get(newRef)];
      if (dupe.exists) throw fail(409, "A report was just issued for this order. Reload and check it.");
      if (!latest) { const seq = Number(counterSnap.exists ? counterSnap.data().next : 1) || 1; number = makeReportNo(fy, seq, settings.reportPrefix); tx.set(counter, { next: seq + 1, updatedAt: now }, { merge: true }); }
      tx.set(newRef, { design: normaliseDesign(settings), orderId: order.id, patientId: order.patientId, labNo: order.labNo, revision, reportNo: number, token, hash, content, issuedOn, issuedAt: isoNow(), issuedBy: req.user.uid, signatoryId: signatory.id, createdAt: now });
      tx.set(db.doc(`labVerify/${token}`), { businessId, reportId: newRef.id, reportNo: number, revision, labName: settings.labName, issuedOn, supersededBy: 0, createdAt: now });
      if (latest) { tx.update(db.doc(`${col(businessId, "lab_reports")}/${latest.id}`), { supersededBy: revision }); tx.update(db.doc(`labVerify/${latest.token}`), { supersededBy: revision }); }
    });
    await audit(db, businessId, "report_issued", req, role, { orderId: order.id, revision, reportNo: number, tests: tests.length });
    res.status(201).json({ success: true, revision, reportNo: number, token });
  }));

  router.get("/orders/:id/reports", limiter, verifyUser, guard("lab.collect", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    const list = await reportsOf(db, businessId, clean(req.params.id, 60));
    res.json({ success: true, reports: list.map(r => ({ revision: r.revision, reportNo: r.reportNo, issuedOn: r.issuedOn, issuedAt: r.issuedAt, current: !r.supersededBy })) });
  }));
  router.get("/orders/:id/reports/:n", limiter, verifyUser, guard("lab.collect", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const orderId = clean(req.params.id, 60), n = Math.floor(Number(req.params.n));
    if (!Number.isInteger(n) || n < 1) throw fail(400, "Choose a report revision.");
    const snap = await db.doc(`${col(businessId, "lab_reports")}/${orderId}_r${n}`).get();
    if (!snap.exists) throw fail(404, "Report not found.");
    const r = snap.data();
    if (firstLookRecently(`${req.user.uid}|report|${orderId}|${n}`)) await audit(db, businessId, "report_viewed", req, role, { orderId, revision: n });
    res.json({ success: true, report: { revision: r.revision, reportNo: r.reportNo, issuedOn: r.issuedOn, token: r.token, current: !r.supersededBy, design: normaliseDesign(r.design || {}), content: r.content } });
  }));

  return router;
}

/* ---------- public report check (no login) ----------
   Anyone holding a report can scan its QR code. The answer says only whether the report number is genuine and whether it is
   the current revision: never a patient's name, results or any other detail. Tokens are 128-bit random, so they cannot be guessed. */
export function createLabVerifyRouter({ getFirestore, limiter }) {
  const router = express.Router();
  router.get("/:token", limiter, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = String(req.params.token || "");
    if (!isToken(token)) return res.status(404).json({ valid: false });
    try {
      const snap = await getFirestore().doc(`labVerify/${token}`).get();
      if (!snap.exists) return res.status(404).json({ valid: false });
      const v = snap.data();
      res.json({ valid: true, labName: v.labName, reportNo: v.reportNo, revision: v.revision, issuedOn: v.issuedOn, current: !v.supersededBy, supersededByRevision: v.supersededBy || null });
    } catch (error) {
      console.error("lab verify failed:", error.message);
      res.status(500).json({ valid: false, error: "Could not check this report right now." });
    }
  });
  return router;
}
