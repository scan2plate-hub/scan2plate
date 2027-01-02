/* =========================================================
   HOSPITAL FRONT-OFFICE API  (/api/hospital/:businessId)

     POST /doctors                    consultation fee, daily limit (manager+)
     POST /patients                   register; UHID issued here
     POST /visits                     book an OPD visit; token issued here
     POST /visits/:id/status          in-consult, done, no-show, cancelled
     POST /visits/:id/payment         collect the consultation fee, numbered receipt
     POST /bills/:id/void             reverse a receipt (manager+)

   READS go through the API, not the browser, so each one can be limited to
   the role that needs it and logged (ids only, never names or phones):
     GET  /patients?q=                search (2+ characters, 20 results; never a full list)
     GET  /patients/:id               one patient
     GET  /visits?date=               one day's queue
     GET  /bills                      latest receipts (cashier+)
     GET  /patients/:id/export        everything held about a patient (manager+)
     POST /patients/:id/erase         remove a patient's personal details (manager+)

   NO CLINICAL DATA is accepted or stored: only who, which doctor, which day,
   queue position and the fee. Audit entries carry record ids only, never a
   patient's name or phone.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { hospitalCan } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, todayIST, financialYear, invoiceNumber, computeBill,
  validateDoctor, validatePatient, canMove, uhid, tokenDocId, isDate, daysBetween, BOOK_AHEAD_DAYS
} from "../public/js/hospital-core.js";

// Patients, visits, receipts and token counters hold personal data. They live OUTSIDE restaurants/{id}/, because the
// rules give a business's owner access to everything under that path and a deny cannot cancel a grant. Under
// hospitalData/ the rules allow no browser at all, so every read has to come through this API, where it is limited
// by role and logged. Doctors and counters hold no personal data and stay where they were.
const PRIVATE = new Set(["hospital_patients", "hospital_visits", "hospital_bills", "hospital_tokens"]);
const col = (id, name) => (PRIVATE.has(name) ? `hospitalData/${id}/${name}` : `restaurants/${id}/${name}`);
const ERASED = "Erased patient";
const CONSENT_VERSION = "v1";
const SEARCH_LIMIT = 20;
const publicPatient = (id, p) => ({ id, name: p.name || "", uhid: p.uhid || "", phone: p.phone || "", gender: p.gender || "", age: p.age ?? "", dob: p.dob || "", guardianName: p.guardianName || "", address: p.address || "", registeredOn: p.registeredOn || "", consentRecorded: Boolean(p.consent?.given), erased: p.erased === true });
const fail = (status, error) => Object.assign(new Error(error), { status });

export function createHospitalRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, ...(req.ctx?.hospitalRole ? { hospitalRole: req.ctx.hospitalRole } : {}), source: "hospital-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("hospital audit log failed:", error.message); }
  }
  // A screen that refreshes would otherwise write an audit line every few seconds. One line per person, kind and day is enough.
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
      if (!access || normalizeBusinessType(access.business.businessType) !== "hospital") return res.status(404).json({ success: false, error: "Hospital not found." });
      if (![].concat(permission).some(p => hospitalCan(access.role, access.hospitalRole, p))) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This hospital's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("hospital guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("hospital route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  /* ---------- doctors ---------- */
  router.post("/doctors", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateDoctor(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "hospital_doctors")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Doctor not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });      // visits already booked keep the fee they were booked at
      await audit(db, businessId, "doctor_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "hospital_doctors")).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, "doctor_created", req, role, { id: ref.id });
    res.status(201).json({ success: true, id: ref.id });
  }));

  /* ---------- patients ---------- */
  router.post("/patients", limiter, verifyUser, guard("hospital.register"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validatePatient(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    // A NEW registration records that the patient (or guardian) was told their details are stored and agreed.
    // The wording shown to staff is the hospital's own responsibility; this only records that it was confirmed.
    if (!id && req.body.consent !== true) throw fail(400, "Confirm that the patient has been told how their details are stored and agrees.");
    // Relatives share a phone number, but the same person must not be registered twice.
    const sameNumber = await db.collection(col(businessId, "hospital_patients")).where("phone", "==", v.phone).get();
    const twin = sameNumber.docs.find(d => d.id !== id && String(d.data().name).toLowerCase() === v.name.toLowerCase() && (d.data().dob || "") === v.dob && (d.data().age || "") === v.age);
    if (twin) throw fail(409, `This patient is already registered (UHID ${twin.data().uhid}).`);
    if (id) {
      const ref = db.doc(`${col(businessId, "hospital_patients")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Patient not found.");
      const current = await ref.get();
      if (current.exists && current.data().erased) throw fail(409, "This patient's details have been erased and cannot be edited.");
      await ref.set({ ...v, nameLower: v.name.toLowerCase(), updatedAt: now }, { merge: true });          // the UHID never changes
      await audit(db, businessId, "patient_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "hospital_patients")).doc();
    const counterRef = db.doc(`${col(businessId, "counters")}/hospital-uhid`);
    let number = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      number = uhid(sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.set(ref, { ...v, nameLower: v.name.toLowerCase(), uhid: number, registeredOn: todayIST(), createdBy: req.user.uid, createdAt: now, updatedAt: now, consent: { given: true, version: CONSENT_VERSION, by: req.user.uid, at: now } });
    });
    await audit(db, businessId, "patient_registered", req, role, { id: ref.id, uhid: number });
    res.status(201).json({ success: true, id: ref.id, uhid: number });
  }));


  /* ---------- reads (limited by role, logged by id) ---------- */
  router.get("/patients", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, q = clean(req.query.q, 60);
    if (q.length < 2) throw fail(400, "Type at least 2 characters to search.");
    const coll = db.collection(col(businessId, "hospital_patients")), found = new Map();
    const add = snap => snap.docs.forEach(d => { if (!d.data().erased) found.set(d.id, publicPatient(d.id, d.data())); });
    const digits = q.replace(/\D/g, ""), lower = q.toLowerCase();
    if (/^p\d+$/i.test(q)) add(await coll.where("uhid", "==", q.toUpperCase()).limit(SEARCH_LIMIT).get());
    if (digits.length >= 3 && digits.length === q.replace(/\s/g, "").length) add(await coll.where("phone", ">=", digits).where("phone", "<=", `${digits}\uf8ff`).limit(SEARCH_LIMIT).get());
    if (/[a-z]/i.test(q) && !/^p\d+$/i.test(q)) add(await coll.where("nameLower", ">=", lower).where("nameLower", "<=", `${lower}\uf8ff`).limit(SEARCH_LIMIT).get());
    const patients = [...found.values()].slice(0, SEARCH_LIMIT);
    await audit(db, businessId, "patient_search", req, role, { queryLength: q.length, resultIds: patients.map(p => p.id) });
    res.json({ success: true, patients, note: "Search matches the start of a name, a phone number or a UHID." });
  }));

  router.get("/patients/:id", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const snap = await db.doc(`${col(businessId, "hospital_patients")}/${id}`).get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    await audit(db, businessId, "patient_viewed", req, role, { id });
    res.json({ success: true, patient: publicPatient(id, snap.data()) });
  }));

  router.get("/visits", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, date = clean(req.query.date, 10) || todayIST();
    if (!isDate(date)) throw fail(400, "Enter a valid date.");
    const snap = await db.collection(col(businessId, "hospital_visits")).where("date", "==", date).limit(500).get();
    const visits = snap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined }));
    if (firstLookRecently(`${req.user.uid}|queue|${businessId}|${date}`)) await audit(db, businessId, "queue_viewed", req, role, { date, count: visits.length });
    res.json({ success: true, visits });
  }));

  router.get("/bills", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const snap = await db.collection(col(businessId, "hospital_bills")).orderBy("createdAt", "desc").limit(100).get();
    const bills = snap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined }));
    if (firstLookRecently(`${req.user.uid}|bills|${businessId}`)) await audit(db, businessId, "receipts_viewed", req, role, { count: bills.length });
    res.json({ success: true, bills });
  }));

  router.get("/patients/:id/export", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const snap = await db.doc(`${col(businessId, "hospital_patients")}/${id}`).get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    const [visits, bills] = await Promise.all([
      db.collection(col(businessId, "hospital_visits")).where("patientId", "==", id).get(),
      db.collection(col(businessId, "hospital_bills")).where("patientId", "==", id).get()
    ]);
    const clean_ = d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined });
    await audit(db, businessId, "patient_exported", req, role, { id, visits: visits.size, bills: bills.size });
    res.json({ success: true, export: { patient: { ...publicPatient(id, snap.data()), consent: snap.data().consent ? { given: true, version: snap.data().consent.version } : null, erasedReason: snap.data().erasedReason || "" }, visits: visits.docs.map(clean_), receipts: bills.docs.map(clean_), note: "Only the data this system holds: registration details, visit queue entries and fee receipts. It holds no clinical records." } });
  }));

  // Removes a patient's personal details. UHID, visit and receipt numbers and amounts stay: receipts are accounting records,
  // and how long they must be kept is a decision for the hospital and its accountant.
  router.post("/patients/:id/erase", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60), reason = clean(req.body?.reason, 200), today = todayIST();
    if (reason.length < 3) throw fail(400, "Enter the reason for erasing this patient's details.");
    const ref = db.doc(`${col(businessId, "hospital_patients")}/${id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    if (snap.data().erased) throw fail(409, "This patient's details are already erased.");
    const visits = await db.collection(col(businessId, "hospital_visits")).where("patientId", "==", id).get();
    if (visits.docs.some(d => ["waiting", "in-consult"].includes(d.data().status) && d.data().date >= today)) throw fail(409, "This patient has a visit that is still open. Finish or cancel it first.");
    const bills = await db.collection(col(businessId, "hospital_bills")).where("patientId", "==", id).get();
    const now = FieldValue.serverTimestamp();
    const docs = [...visits.docs, ...bills.docs];
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach(d => batch.update(d.ref, { patientName: ERASED, updatedAt: now }));
      await batch.commit();
    }
    await ref.set({ name: ERASED, nameLower: "", phone: "", gender: "", dob: "", age: "", guardianName: "", address: "", erased: true, erasedAt: now, erasedBy: req.user.uid, erasedReason: reason, updatedAt: now }, { merge: true });
    await audit(db, businessId, "patient_erased", req, role, { id, uhid: snap.data().uhid, visits: visits.size, bills: bills.size });
    res.json({ success: true, visitsUpdated: visits.size, receiptsUpdated: bills.size });
  }));

  /* ---------- OPD visits ---------- */
  router.post("/visits", limiter, verifyUser, guard("hospital.register"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const patientId = clean(body.patientId, 60), doctorId = clean(body.doctorId, 60), date = clean(body.date, 10) || today;
    if (!isDate(date)) throw fail(400, "Enter a valid date.");
    if (date < today) throw fail(400, "A visit cannot be booked for a past date.");
    if (daysBetween(today, date) > BOOK_AHEAD_DAYS) throw fail(400, `Visits can be booked at most ${BOOK_AHEAD_DAYS} days ahead.`);
    const visitRef = db.doc(`${col(businessId, "hospital_visits")}/${patientId}_${doctorId}_${date}`);   // one live visit per patient, doctor and day
    const tokenRef = db.doc(`${col(businessId, "hospital_tokens")}/${tokenDocId(doctorId, date)}`);
    let visit;
    await db.runTransaction(async tx => {
      const patientSnap = await tx.get(db.doc(`${col(businessId, "hospital_patients")}/${patientId}`));
      const doctorSnap = await tx.get(db.doc(`${col(businessId, "hospital_doctors")}/${doctorId}`));
      const existing = await tx.get(visitRef), tokens = await tx.get(tokenRef);
      if (!patientSnap.exists) throw fail(400, "Patient not found.");
      if (patientSnap.data().erased) throw fail(400, "This patient's details have been erased. Register them again to book a visit.");
      if (!doctorSnap.exists || doctorSnap.data().active === false) throw fail(400, "Choose a doctor who is currently available.");
      if (existing.exists && !["cancelled", "no-show"].includes(existing.data().status)) throw fail(409, "This patient already has a visit with this doctor on that day.");
      const doctor = doctorSnap.data(), patient = patientSnap.data();
      const token = Number(tokens.exists ? tokens.data().next : 1) || 1;
      if (doctor.maxPerDay > 0 && token > doctor.maxPerDay) throw fail(409, `Dr ${doctor.name} has no more tokens for ${date} (limit ${doctor.maxPerDay}).`);
      const now = FieldValue.serverTimestamp();
      tx.set(tokenRef, { next: token + 1, doctorId, date, updatedAt: now }, { merge: true });
      visit = { patientId, uhid: patient.uhid, patientName: patient.name, doctorId, doctorName: doctor.name, speciality: doctor.speciality || "", date, token, status: "waiting", fee: doctor.fee, gstPercent: doctor.gstPercent, hsn: doctor.hsn || "", billId: "", createdBy: req.user.uid, createdAt: now, updatedAt: now };
      tx.set(visitRef, visit);
    });
    await audit(db, businessId, "visit_booked", req, role, { id: visitRef.id, token: visit.token });
    res.status(201).json({ success: true, id: visitRef.id, token: visit.token });
  }));

  router.post("/visits/:id/status", limiter, verifyUser, guard(["hospital.register", "hospital.consult"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const to = String(req.body?.status || ""), reason = clean(req.body?.reason, 200);
    if (!["in-consult", "done", "no-show", "cancelled"].includes(to)) throw fail(400, "Choose a valid status.");
    const ref = db.doc(`${col(businessId, "hospital_visits")}/${clean(req.params.id, 120)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Visit not found.");
      const v = snap.data();
      if (!canMove(v.status, to)) throw fail(409, `A ${v.status} visit cannot be marked ${to}.`);
      if (to === "cancelled" && reason.length < 3) throw fail(400, "Enter the reason for cancelling.");
      if (["cancelled", "no-show"].includes(to) && v.billId) throw fail(409, "A receipt has been issued for this visit. Void it first.");
      tx.update(ref, { status: to, ...(reason ? { statusReason: reason } : {}), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, `visit_${to}`, req, role, { id: req.params.id });
    res.json({ success: true });
  }));

  /* ---------- billing ---------- */
  router.post("/visits/:id/payment", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId, role, hospitalRole, business } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.filter(m => m !== "credit").includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const discountPercent = Number(body.discountPercent || 0);
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Concession must be between 0 and 100%.");
    if (discountPercent > 0) {
      if (!hospitalCan(role, hospitalRole, "hospital.manage")) throw fail(403, "Only a manager or the owner can give a concession.");
      if (clean(body.reason, 200).length < 3) throw fail(400, "Enter the reason for the concession.");
    }
    const visitRef = db.doc(`${col(businessId, "hospital_visits")}/${clean(req.params.id, 120)}`), billRef = db.collection(col(businessId, "hospital_bills")).doc();
    const fy = financialYear(today), counterRef = db.doc(`${col(businessId, "counters")}/hospital-receipt-${fy}`);
    const prefix = clean(business.hospitalReceiptPrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "OPD";
    let bill;
    await db.runTransaction(async tx => {
      const snap = await tx.get(visitRef), counter = await tx.get(counterRef);
      if (!snap.exists) throw fail(404, "Visit not found.");
      const v = snap.data();
      if (v.billId) throw fail(409, "This visit has already been paid.");
      if (["cancelled", "no-show"].includes(v.status)) throw fail(409, `A ${v.status} visit cannot be billed.`);
      if (!(Number(v.fee) > 0)) throw fail(409, "This doctor has no consultation fee set, so there is nothing to collect.");
      const computed = computeBill([{ mrp: Number(v.fee), qty: 1, gstPercent: Number(v.gstPercent), discountPercent }], { billDiscountPercent: 0 });
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      bill = {
        receiptNo: invoiceNumber(prefix, fy, sequence), date: today, status: "paid", visitId: visitRef.id, patientId: v.patientId, uhid: v.uhid, patientName: v.patientName, doctorName: v.doctorName, token: v.token, visitDate: v.date,
        item: `OPD consultation - Dr ${v.doctorName}`, hsn: v.hsn || "", gstPercent: v.gstPercent, discountPercent, concessionReason: discountPercent > 0 ? clean(body.reason, 200) : "",
        totals: computed.totals, total: computed.totals.total, payment: { mode, reference: clean(body.payment?.reference, 60) },
        gstin: clean(business.gstNumber || business.gstin, 15), hospitalName: business.restaurantName || business.name || "", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(billRef, bill);
      tx.update(visitRef, { billId: billRef.id, receiptNo: bill.receiptNo, updatedAt: now });
    });
    await audit(db, businessId, "opd_payment", req, role, { id: billRef.id, receiptNo: bill.receiptNo, total: bill.total, ...(discountPercent ? { discountPercent } : {}) });
    res.status(201).json({ success: true, id: billRef.id, bill: { ...bill, createdAt: undefined } });
  }));

  router.post("/bills/:id/void", limiter, verifyUser, guard("hospital.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for voiding this receipt.");
    const ref = db.doc(`${col(businessId, "hospital_bills")}/${clean(req.params.id, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Receipt not found.");
      const b = snap.data();
      if (b.status === "void") throw fail(409, "This receipt is already void.");
      const visitRef = db.doc(`${col(businessId, "hospital_visits")}/${b.visitId}`);
      const visit = await tx.get(visitRef), now = FieldValue.serverTimestamp();
      if (visit.exists && visit.data().billId === ref.id) tx.update(visitRef, { billId: "", receiptNo: "", updatedAt: now });
      tx.update(ref, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now });
    });
    await audit(db, businessId, "opd_receipt_voided", req, role, { id: req.params.id, reason });
    res.json({ success: true });
  }));

  return router;
}
