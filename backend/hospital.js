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

   CLINICAL (slice 2), written only by a consulting role, read only by a clinical role, every read audited by id:
     GET  /visits/:id/clinical            the visit's note and prescriptions
     POST /visits/:id/consultation        save the note (each earlier version is kept)
     POST /visits/:id/prescriptions       issue a numbered prescription (immutable; cancel, never edit)
     POST /prescriptions/:id/cancel       cancel with a reason (kept, marked)
     GET  /patients/:id/clinical          this patient's earlier visits (diagnosis line only)
   WARDS, BEDS AND INPATIENTS (slice 3; the bed board shows patient names, so wards, rooms and beds are in the closed path too):
     GET  /beds/board                     wards with rooms and beds, counts and occupancy
     POST /wards, /rooms, /beds           set up (hospital.beds); a bed's status and patient never change here
     POST /beds/:id/status                available, cleaning or blocked (never an occupied bed)
     POST /admissions                     admit: bed, patient and admission number in ONE transaction
     POST /admissions/:id/transfer        move bed: both beds and the admission in one transaction
     POST /admissions/:id/discharge       discharge or other exit: bed goes to cleaning, in one transaction
     GET  /admissions, /admissions/:id    current inpatients; one admission with its bed history
     POST /admissions/:id/discharge-summary, GET /admissions/:id/clinical   the doctor's summary (consult / clinical)
   INPATIENT BILLING (slice 4; money is whole paise, a bill is the sum of its lines, nothing is deleted):
     GET  /tariffs, POST /tariffs          price list (hospital.bill reads, hospital.manage edits)
     GET  /admissions/:id/bill             charges, receipts and the summary
     POST /admissions/:id/charges          a charge from the tariff (free-text price needs hospital.manage)
     POST /admissions/:id/bed-charges      bed and nursing for every day so far, once per day
     POST /charges/:id/reverse             a negative line that keeps the reason (hospital.void)
     POST /admissions/:id/payments         deposit, payment or refund (refund needs hospital.void)
   PHARMACY (slice 5; hospital.pharmacy; stock in whole units, expired stock is never dispensed):
     GET  /pharmacy/drugs                  stock position: usable, expired, expiring, reorder, batches
     POST /pharmacy/drugs                  drug master
     POST /pharmacy/batches                goods received (a repeat of a batch adds to it)
     POST /pharmacy/batches/:id/adjust     count correction or write-off, with a reason
     POST /pharmacy/dispense               first-expiry-first-out; charged to an admission's bill in the same transaction
     GET  /pharmacy/prescription?number=   the medicines on an issued prescription, patient name and UHID only
     GET  /pharmacy/dispenses              today's dispensing
   LABORATORY AND RADIOLOGY ORDERS (slice 6; results are typed by people, nothing is computed, flagged or interpreted):
     POST /admissions/:id/investigations   order a test (hospital.consult); charged to the inpatient bill in the same transaction
     POST /visits/:id/investigations       order for an outpatient visit (recorded, not billed)
     GET  /investigations, /investigations/:id   worklist and detail (hospital.investigate or hospital.clinical)
     POST /investigations/:id/start        sample taken / patient in the scan room (investigate or nursing)
     POST /investigations/:id/send-out     sent to an outside laboratory: needs the patient's consent, records which laboratory
     POST /investigations/:id/result       enter the result (investigate or consult); a change after reporting needs a reason, the earlier version is kept
     POST /investigations/:id/cancel       cancel before a result exists; reverses the charge with the reason
   NURSING, EMERGENCY, OPERATION THEATRE (slice 7; typed by people, nothing scored, flagged or decided by software):
     POST /admissions/:id/observations       record vitals/intake-output/note (hospital.nursing); append-only
     GET  /admissions/:id/observations       the chart, newest first (nursing or clinical)
     POST /emergency, GET /emergency         register an emergency arrival, the board (open cases, triage order as chosen by staff)
     POST /emergency/:id/triage|start|close  staff choose the level; start treatment; close with an outcome (admitted needs an admission)
     POST /ot, GET /ot?day=                  book a theatre slot for an admitted patient; clashes refused
     POST /ot/:id/status|record              scheduled -> in progress -> completed or cancelled; typed pre/operative/post-op notes
   STAFF, ATTENDANCE, REPORTS (slice 8):
     POST /staff, GET /staff, POST /staff/:id/active      staff records, qualifications and registration numbers (hospital.manage)
     POST /attendance, GET /attendance?day=, /attendance/month?month=   daily marks (present, absent, leave, half day); no shifts or pay
     GET  /reports/summary?from=&to=         per-day counts and money in whole paise, totals, collections by mode (hospital.reports)
     GET  /reports/admissions?from=&to=      admission and discharge register: numbers, dates, doctor, outcome (no diagnosis)
   FIRST-RUN SETUP (slice 10):
     GET  /setup            the hospital's own details and which setup steps are done (hospital.manage)
     POST /setup/profile    save registration number, type, contact, GSTIN (check character verified); printed on documents
   Clinical text is stored as written. Nothing here interprets it, flags it or checks a drug. A doctor who logs in
   may write only for the doctor profile their login is linked to. Audit entries carry record ids only: never a
   name, phone, diagnosis or medicine.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { hospitalCan } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import { hasValidGstinChecksum } from "../public/js/company-core.js";
import {
  PAYMENT_MODES, todayIST, financialYear, invoiceNumber, computeBill,
  validateDoctor, validatePatient, validateConsultation, validatePrescriptionItems, validateWard, validateRoom, validateBed, validateAdmission, validateDischarge, validateDischargeSummary, countBeds, stayDays, bedCharge, BED_STATUSES, CHARGE_TYPES, validateHospitalProfile, setupSteps, validateStaff, validateAttendance, validateReportRange, summariseReport, validateObservation, validateEmergencyCase, validateEmergencyClose, validateOtBooking, validateOtRecord, TRIAGE_LEVELS, validateInvestigationOrder, validateResult, validateSendOut, validateDrug, validateBatchReceipt, validateDispense, expiryState, allocateFefo, usableStock, expiredStock, needsReorder, validateTariff, validateChargeInput, validatePayment, chargeAmountPaise, rateForClass, summariseBill, canMove, uhid, tokenDocId, isDate, daysBetween, BOOK_AHEAD_DAYS
} from "../public/js/hospital-core.js";

// Patients, visits, receipts and token counters hold personal data. They live OUTSIDE restaurants/{id}/, because the
// rules give a business's owner access to everything under that path and a deny cannot cancel a grant. Under
// hospitalData/ the rules allow no browser at all, so every read has to come through this API, where it is limited
// by role and logged. Doctors and counters hold no personal data and stay where they were.
const PRIVATE = new Set(["hospital_patients", "hospital_visits", "hospital_bills", "hospital_tokens", "hospital_consultations", "hospital_prescriptions", "hospital_wards", "hospital_rooms", "hospital_beds", "hospital_admissions", "hospital_bed_events", "hospital_discharge_summaries", "hospital_tariffs", "hospital_charges", "hospital_payments", "hospital_drugs", "hospital_batches", "hospital_dispenses", "hospital_stock_events", "hospital_investigations", "hospital_nursing", "hospital_emergency", "hospital_ot", "hospital_staff", "hospital_attendance", "hospital_settings"]);
const col = (id, name) => (PRIVATE.has(name) ? `hospitalData/${id}/${name}` : `restaurants/${id}/${name}`);
const ERASED = "Erased patient";
const CONSENT_VERSION = "v1";
const SEARCH_LIMIT = 20;
const publicPatient = (id, p) => ({ id, name: p.name || "", uhid: p.uhid || "", phone: p.phone || "", gender: p.gender || "", age: p.age ?? "", dob: p.dob || "", guardianName: p.guardianName || "", address: p.address || "", registeredOn: p.registeredOn || "", consentRecorded: Boolean(p.consent?.given), erased: p.erased === true });
const fail = (status, error) => Object.assign(new Error(error), { status });
// Ids become part of a database path, so nothing but a plain document id is accepted: no "/", no "." or "..", no reserved "__x__".
// An id with a slash could otherwise address a nested record (an old revision, for example) that no route is meant to open.
export const safeId = value => typeof value === "string" && /^[\w.@:-]{1,160}$/.test(value) && !/^\.{1,2}$/.test(value) && !/^__.*__$/.test(value);
// The queue, as every hospital role sees it. Listed field by field, so a field added to a visit later is not shown to everyone by accident.
const visitView = (id, v) => ({ id, patientId: v.patientId, uhid: v.uhid, patientName: v.patientName, doctorId: v.doctorId, doctorName: v.doctorName, speciality: v.speciality || "", date: v.date, token: v.token, status: v.status, fee: v.fee, gstPercent: v.gstPercent, hsn: v.hsn || "", billId: v.billId || "", receiptNo: v.receiptNo || "" });
const ID_KEY = /^(id|userUid|[a-zA-Z]+Id)$/;
const badId = source => Object.entries(source && typeof source === "object" ? source : {}).some(([key, value]) => key !== "businessId" && ID_KEY.test(key) && value !== undefined && value !== null && value !== "" && !safeId(value));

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
      if (badId(req.params) || badId(req.body) || badId(req.query)) return res.status(400).json({ success: false, error: "That record id is not valid." });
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
    // A doctor profile may be linked to a login of THIS hospital, so that the doctor sees and writes only their own patients.
    if (checked.value.userUid) {
      const member = await db.doc(`memberships/${checked.value.userUid}_${businessId}`).get();
      if (!member.exists || (member.data().status || "active") !== "active") throw fail(400, "That login is not an active member of this hospital. Add them in the Team tab first.");
      if (member.data().hospitalRole !== "doctor" && !["owner", "admin"].includes(member.data().role)) throw fail(400, "That login does not have the doctor role. Change their role in the Team tab first.");
    }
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
    const visits = snap.docs.map(d => visitView(d.id, d.data()));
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
    const own = name => db.collection(col(businessId, name)).where("patientId", "==", id).get();
    const [visits, bills, notes, scripts, admissions, charges, payments, dispenses, tests, nursing, summaries, emergency, ot] = await Promise.all(["hospital_visits", "hospital_bills", "hospital_consultations", "hospital_prescriptions", "hospital_admissions", "hospital_charges", "hospital_payments", "hospital_dispenses", "hospital_investigations", "hospital_nursing", "hospital_discharge_summaries", "hospital_emergency", "hospital_ot"].map(own));
    // Staff ids and emails are the hospital's own records, not the patient's.
    const clean_ = d => { const { createdAt, updatedAt, createdBy, createdByEmail, postedBy, voidedBy, voidedAt, ...rest } = d.data(); return { id: d.id, ...rest }; };
    await audit(db, businessId, "patient_exported", req, role, { id, visits: visits.size, bills: bills.size, admissions: admissions.size });
    const withheld = { consultations: notes.size, prescriptions: scripts.size, dispenses: dispenses.size, investigations: tests.size, observations: nursing.size, dischargeSummaries: summaries.size, emergencyVisits: emergency.size, operations: ot.size };
    res.json({ success: true, export: { patient: { ...publicPatient(id, snap.data()), consent: snap.data().consent ? { given: true, version: snap.data().consent.version } : null, erasedReason: snap.data().erasedReason || "" }, visits: visits.docs.map(clean_), receipts: bills.docs.map(clean_),
      admissions: admissions.docs.map(d => { const { dischargeNote, ...a } = publicAdmission(d.id, d.data(), todayIST()); return { ...a, schemeCardNumber: d.data().schemeCardNumber || "" }; }), inpatientCharges: charges.docs.map(clean_), inpatientPayments: payments.docs.map(clean_),
      clinicalRecords: withheld, note: "Registration details, visit queue entries, fee receipts, admissions and inpatient bills. Clinical records (notes, prescriptions, medicines, tests, observations, discharge summaries, emergency and operation records) are not included here: only the number held is shown, because the person exporting may not be allowed to read them. They are released by the treating doctor or the hospital owner." } });
  }));

  // Removes a patient's personal details. UHID, visit and receipt numbers and amounts stay: receipts are accounting records,
  // and how long they must be kept is a decision for the hospital and its accountant.
  router.post("/patients/:id/erase", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60), reason = clean(req.body?.reason, 200), today = todayIST();
    if (reason.length < 3) throw fail(400, "Enter the reason for erasing this patient's details.");
    const ref = db.doc(`${col(businessId, "hospital_patients")}/${id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Patient not found.");
    if (snap.data().erased) throw fail(409, "This patient's details are already erased.");
    if (snap.data().activeAdmissionId) throw fail(409, "This patient is admitted. Discharge them first.");
    const own = name => db.collection(col(businessId, name)).where("patientId", "==", id).get();
    const visits = await own("hospital_visits");
    if (visits.docs.some(d => ["waiting", "in-consult"].includes(d.data().status) && d.data().date >= today)) throw fail(409, "This patient has a visit that is still open. Finish or cancel it first.");
    const [bills, admissions, payments, dispenses, tests, ot, linkedCases, notes, scripts, summaries, nursing] = await Promise.all(["hospital_bills", "hospital_admissions", "hospital_payments", "hospital_dispenses", "hospital_investigations", "hospital_ot", "hospital_emergency", "hospital_consultations", "hospital_prescriptions", "hospital_discharge_summaries", "hospital_nursing"].map(own));
    // Someone who arrived unregistered has a case with no patient id; it is tied to them through the admission it was closed with.
    const cases = new Map(linkedCases.docs.map(d => [d.id, d]));
    for (const a of admissions.docs) for (const d of (await db.collection(col(businessId, "hospital_emergency")).where("admissionId", "==", a.id).get()).docs) cases.set(d.id, d);
    if ([...cases.values()].some(d => ["waiting", "in_treatment"].includes(d.data().status))) throw fail(409, "This patient has an emergency case that is still open. Close it first.");
    const now = FieldValue.serverTimestamp();
    // Every record that carries a copy of the name, a phone number, or a relative's details.
    const named = [...visits.docs, ...bills.docs, ...payments.docs, ...dispenses.docs, ...tests.docs, ...ot.docs].map(d => [d.ref, { patientName: ERASED }]);
    const docs = [...named, ...admissions.docs.map(d => [d.ref, { patientName: ERASED, attendantName: "", attendantPhone: "", attendantRelation: "", schemeCardNumber: "" }]), ...[...cases.values()].map(d => [d.ref, { name: ERASED, phone: "", broughtBy: "", age: "", gender: "" }])];
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      docs.slice(i, i + 400).forEach(([target, change]) => batch.update(target, { ...change, updatedAt: now }));
      await batch.commit();
    }
    await ref.set({ name: ERASED, nameLower: "", phone: "", gender: "", dob: "", age: "", guardianName: "", address: "", erased: true, erasedAt: now, erasedBy: req.user.uid, erasedReason: reason, updatedAt: now }, { merge: true });
    await audit(db, businessId, "patient_erased", req, role, { id, uhid: snap.data().uhid, visits: visits.size, bills: bills.size, otherRecords: docs.length - visits.size - bills.size });
    // Clinical records are medical records, not contact details: they stay, and how long they must be kept is a legal question for the hospital.
    res.json({ success: true, visitsUpdated: visits.size, receiptsUpdated: bills.size, otherRecordsUpdated: docs.length - visits.size - bills.size, clinicalRecordsRetained: notes.size + scripts.size + summaries.size + nursing.size + tests.size + ot.size + cases.size });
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
    await doctorScope(db, businessId, req, await visitFor(db, businessId, req.params.id));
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
    await audit(db, businessId, "opd_receipt_voided", req, role, { id: req.params.id });      // the reason is typed by hand, so it stays on the receipt and out of the log
    res.json({ success: true });
  }));

  /* ---------- clinical: consultation note and prescription (slice 2) ---------- */
  // A login with the doctor role may only work on visits booked with the doctor profile linked to that login. Owner and admin
  // (who hold the same permissions) are not limited; a doctor with no linked profile is refused rather than trusted.
  async function doctorScope(db, businessId, req, visit) {
    if (req.ctx.hospitalRole !== "doctor" || ["owner", "admin"].includes(req.ctx.role)) return;
    const doc = visit.doctorId ? await db.doc(`${col(businessId, "hospital_doctors")}/${visit.doctorId}`).get() : null;
    if (!doc?.exists || doc.data().userUid !== req.user.uid) throw fail(403, "This patient is booked with a different doctor. Ask the hospital manager to link your login to your doctor profile if this is wrong.");
  }
  const visitFor = async (db, businessId, id) => {
    const snap = await db.doc(`${col(businessId, "hospital_visits")}/${clean(id, 120)}`).get();
    if (!snap.exists) throw fail(404, "Visit not found.");
    return { id: snap.id, ...snap.data() };
  };
  const writable = visit => { if (!["in-consult", "done"].includes(visit.status)) throw fail(409, visit.status === "waiting" ? "Call the patient in before writing the consultation." : `A ${visit.status} visit has no consultation.`); };
  const strip = d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined });

  router.get("/visits/:id/clinical", limiter, verifyUser, guard("hospital.clinical"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, visit = await visitFor(db, businessId, req.params.id);
    await doctorScope(db, businessId, req, visit);
    const [note, rx] = await Promise.all([db.doc(`${col(businessId, "hospital_consultations")}/${visit.id}`).get(), db.collection(col(businessId, "hospital_prescriptions")).where("visitId", "==", visit.id).get()]);
    await audit(db, businessId, "clinical_read", req, role, { visitId: visit.id });
    res.json({ success: true, visit: { id: visit.id, patientId: visit.patientId, patientName: visit.patientName, uhid: visit.uhid, doctorName: visit.doctorName, date: visit.date, token: visit.token, status: visit.status },
      consultation: note.exists ? strip(note) : null, prescriptions: rx.docs.map(strip).sort((a, b) => String(a.number).localeCompare(String(b.number))) });
  }));

  router.post("/visits/:id/consultation", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, visit = await visitFor(db, businessId, req.params.id);
    writable(visit); await doctorScope(db, businessId, req, visit);
    const checked = validateConsultation(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const ref = db.doc(`${col(businessId, "hospital_consultations")}/${visit.id}`), now = FieldValue.serverTimestamp();
    let revision = 1;
    await db.runTransaction(async tx => {
      const prior = await tx.get(ref);
      if (prior.exists) {                                        // the earlier version is kept, never overwritten
        revision = (Number(prior.data().revision) || 1) + 1;
        tx.set(db.doc(`${col(businessId, "hospital_consultations")}/${visit.id}/revisions/${revision - 1}`), { ...prior.data(), supersededAt: now, supersededBy: req.user.uid });
        tx.set(ref, { ...checked.value, revision, updatedBy: req.user.uid, updatedAt: now }, { merge: true });
      } else {
        tx.set(ref, { ...checked.value, visitId: visit.id, patientId: visit.patientId, uhid: visit.uhid, doctorId: visit.doctorId, date: visit.date, revision, createdBy: req.user.uid, createdAt: now, updatedBy: req.user.uid, updatedAt: now });
      }
    });
    await audit(db, businessId, "consultation_saved", req, role, { visitId: visit.id, revision });
    res.json({ success: true, revision });
  }));

  router.post("/visits/:id/prescriptions", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx, visit = await visitFor(db, businessId, req.params.id);
    writable(visit); await doctorScope(db, businessId, req, visit);
    const checked = validatePrescriptionItems(req.body?.items);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const doctorSnap = visit.doctorId ? await db.doc(`${col(businessId, "hospital_doctors")}/${visit.doctorId}`).get() : null, doctor = doctorSnap?.exists ? doctorSnap.data() : {};
    const today = todayIST(), fy = financialYear(today), counterRef = db.doc(`${col(businessId, "counters")}/hospital-rx-${fy}`), ref = db.collection(col(businessId, "hospital_prescriptions")).doc();
    let number = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef), sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
      number = invoiceNumber("RX", fy, sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      // The doctor's name and registration number are copied on, so a later correction to the profile cannot rewrite an old prescription.
      tx.set(ref, { number, status: "issued", visitId: visit.id, patientId: visit.patientId, uhid: visit.uhid, doctorId: visit.doctorId || "", doctorName: visit.doctorName || "", doctorRegistration: doctor.registrationNumber || "", date: today, items: checked.items, createdBy: req.user.uid, createdAt: now });
    });
    await audit(db, businessId, "prescription_issued", req, role, { id: ref.id, visitId: visit.id, number, items: checked.items.length });
    res.status(201).json({ success: true, id: ref.id, number });
  }));

  router.post("/prescriptions/:id/cancel", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for cancelling this prescription.");
    const ref = db.doc(`${col(businessId, "hospital_prescriptions")}/${clean(req.params.id, 60)}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Prescription not found.");
    if (snap.data().status === "cancelled") throw fail(409, "This prescription is already cancelled.");
    await doctorScope(db, businessId, req, await visitFor(db, businessId, snap.data().visitId));
    await ref.update({ status: "cancelled", cancelReason: reason, cancelledBy: req.user.uid, cancelledAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "prescription_cancelled", req, role, { id: ref.id, number: snap.data().number });
    res.json({ success: true });
  }));

  router.get("/patients/:id/clinical", limiter, verifyUser, guard("hospital.clinical"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const patient = await db.doc(`${col(businessId, "hospital_patients")}/${id}`).get();
    if (!patient.exists) throw fail(404, "Patient not found.");
    const [visits, notes, rx] = await Promise.all(["hospital_visits", "hospital_consultations", "hospital_prescriptions"].map(c => db.collection(col(businessId, c)).where("patientId", "==", id).get()));
    const doctorOnly = req.ctx.hospitalRole === "doctor" && !["owner", "admin"].includes(req.ctx.role);
    let mine = null;
    if (doctorOnly) mine = new Set((await db.collection(col(businessId, "hospital_doctors")).where("userUid", "==", req.user.uid).get()).docs.map(d => d.id));
    const noteByVisit = new Map(notes.docs.map(d => [d.id, d.data()]));
    const rxCount = new Map();
    for (const d of rx.docs) if (d.data().status !== "cancelled") rxCount.set(d.data().visitId, (rxCount.get(d.data().visitId) || 0) + 1);
    const history = visits.docs.map(d => ({ id: d.id, ...d.data() })).filter(v => !mine || mine.has(v.doctorId))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.token || 0) - (a.token || 0)).slice(0, 20)
      .map(v => ({ visitId: v.id, date: v.date, doctorName: v.doctorName, status: v.status, diagnosis: noteByVisit.get(v.id)?.diagnosis || "", followUpDate: noteByVisit.get(v.id)?.followUpDate || "", hasNote: noteByVisit.has(v.id), prescriptions: rxCount.get(v.id) || 0 }));
    await audit(db, businessId, "patient_clinical_history_read", req, role, { id, visits: history.length });
    res.json({ success: true, history });
  }));

  /* ---------- wards, rooms and beds (slice 3) ---------- */
  const MAX_BEDS = 2000;
  const keep = (v, extra = {}) => ({ ...v, ...extra });
  async function upsertMaster(req, res, name, audited, validate, prepare) {
    const { db, businessId, role } = req.ctx;
    const checked = validate(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp(), coll = col(businessId, name);
    const extra = await prepare(db, businessId, checked.value, id);
    if (id) {
      const ref = db.doc(`${coll}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Not found.");
      await ref.set(keep(checked.value, { ...extra, updatedAt: now }), { merge: true });
      await audit(db, businessId, `${audited}_updated`, req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(coll).doc();
    await ref.set(keep(checked.value, { ...extra, createdBy: req.user.uid, createdAt: now, updatedAt: now }));
    await audit(db, businessId, `${audited}_created`, req, role, { id: ref.id });
    res.status(201).json({ success: true, id: ref.id });
  }
  router.post("/wards", limiter, verifyUser, guard("hospital.beds"), run((req, res) => upsertMaster(req, res, "hospital_wards", "ward", validateWard, async () => ({}))));
  router.post("/rooms", limiter, verifyUser, guard("hospital.beds"), run((req, res) => upsertMaster(req, res, "hospital_rooms", "room", validateRoom, async (db, businessId, v) => {
    if (!(await db.doc(`${col(businessId, "hospital_wards")}/${v.wardId}`).get()).exists) throw fail(400, "That ward does not exist.");
    return {};
  })));
  router.post("/beds", limiter, verifyUser, guard("hospital.beds"), run((req, res) => upsertMaster(req, res, "hospital_beds", "bed", validateBed, async (db, businessId, v, id) => {
    if (!(await db.doc(`${col(businessId, "hospital_wards")}/${v.wardId}`).get()).exists) throw fail(400, "That ward does not exist.");
    if (v.roomId) { const room = await db.doc(`${col(businessId, "hospital_rooms")}/${v.roomId}`).get(); if (!room.exists || room.data().wardId !== v.wardId) throw fail(400, "That room is not in this ward."); }
    const all = await db.collection(col(businessId, "hospital_beds")).get();
    if (!id && all.size >= MAX_BEDS) throw fail(409, `A hospital can hold at most ${MAX_BEDS} beds here.`);
    if (all.docs.some(d => d.id !== id && d.data().wardId === v.wardId && String(d.data().bedNo).toLowerCase() === v.bedNo.toLowerCase())) throw fail(409, "This ward already has a bed with that number.");
    if (id) { const cur = all.docs.find(d => d.id === id); if (cur && cur.data().status === "occupied" && (v.active === false || cur.data().wardId !== v.wardId)) throw fail(409, "This bed is occupied. Discharge or transfer the patient first."); }
    return id ? {} : { status: "available", admissionId: "", patientId: "", patientName: "", uhid: "" };
  })));

  router.post("/beds/:id/status", limiter, verifyUser, guard("hospital.admit"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, status = String(req.body?.status || ""), reason = clean(req.body?.reason, 200);
    if (!["available", "cleaning", "blocked"].includes(status)) throw fail(400, "A bed can be set to available, cleaning or blocked. It becomes occupied only by admitting a patient.");
    if (status === "blocked" && reason.length < 3) throw fail(400, "Enter the reason for blocking this bed.");
    const ref = db.doc(`${col(businessId, "hospital_beds")}/${clean(req.params.id, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Bed not found.");
      if (snap.data().status === "occupied") throw fail(409, `Bed ${snap.data().bedNo} is occupied. Discharge or transfer the patient first.`);
      const now = FieldValue.serverTimestamp();
      tx.update(ref, { status, blockedReason: status === "blocked" ? reason : "", updatedAt: now });
      tx.set(db.collection(col(businessId, "hospital_bed_events")).doc(), { kind: "bed_status", bedId: ref.id, bedNo: snap.data().bedNo, status, reason: status === "blocked" ? reason : "", by: req.user.uid, at: now });
    });
    await audit(db, businessId, "bed_status_set", req, role, { id: ref.id, status });
    res.json({ success: true });
  }));

  router.get("/beds/board", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const [wards, rooms, beds] = await Promise.all(["hospital_wards", "hospital_rooms", "hospital_beds"].map(c => db.collection(col(businessId, c)).get()));
    const rows = c => c.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined, occupiedAt: undefined }));
    const allBeds = rows(beds), allRooms = rows(rooms);
    const board = rows(wards).sort((a, b) => String(a.name).localeCompare(String(b.name))).map(ward => {
      const wardBeds = allBeds.filter(b => b.wardId === ward.id).sort((a, b) => String(a.bedNo).localeCompare(String(b.bedNo), undefined, { numeric: true }));
      return { ward, rooms: allRooms.filter(r => r.wardId === ward.id), beds: wardBeds, counts: countBeds(wardBeds) };
    });
    if (firstLookRecently(`${businessId}:${req.user.uid}:board:${todayIST()}`)) await audit(db, businessId, "bed_board_viewed", req, role, {});
    res.json({ success: true, wards: board, totals: countBeds(allBeds) });
  }));

  /* ---------- admissions: admit, transfer, discharge (slice 3) ---------- */
  const wardAllows = (ward, patient) => !ward || !ward.gender || ward.gender === "any" || ward.gender === patient.gender;
  const event = (db, businessId, tx, data) => tx.set(db.collection(col(businessId, "hospital_bed_events")).doc(), { ...data, by: data.by, at: FieldValue.serverTimestamp() });
  const admissionRef = (db, businessId, id) => db.doc(`${col(businessId, "hospital_admissions")}/${clean(id, 60)}`);

  router.post("/admissions", limiter, verifyUser, guard("hospital.admit"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateAdmission(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, today = todayIST(), fy = financialYear(today);
    const patientRef = db.doc(`${col(businessId, "hospital_patients")}/${v.patientId}`), doctorRef = db.doc(`${col(businessId, "hospital_doctors")}/${v.doctorId}`), bedRef = db.doc(`${col(businessId, "hospital_beds")}/${v.bedId}`);
    const counterRef = db.doc(`${col(businessId, "counters")}/hospital-admission-${fy}`), ref = db.collection(col(businessId, "hospital_admissions")).doc();
    let admission;
    await db.runTransaction(async tx => {
      const patientSnap = await tx.get(patientRef), doctorSnap = await tx.get(doctorRef), bedSnap = await tx.get(bedRef), counter = await tx.get(counterRef);
      if (!patientSnap.exists) throw fail(400, "Patient not found.");
      const patient = patientSnap.data();
      if (patient.erased) throw fail(400, "This patient's details have been erased. Register them again before admitting.");
      if (patient.activeAdmissionId) throw fail(409, "This patient is already admitted. Discharge or transfer them instead.");
      if (!doctorSnap.exists || doctorSnap.data().active === false) throw fail(400, "Choose a consultant who is currently available.");
      if (!bedSnap.exists) throw fail(400, "That bed does not exist.");
      const bed = bedSnap.data();
      if (bed.active === false) throw fail(409, `Bed ${bed.bedNo} is not in service.`);
      if (bed.status === "occupied") throw fail(409, `Bed ${bed.bedNo} was taken a moment ago. Refresh the bed board and pick another.`);
      if (bed.status === "blocked") throw fail(409, `Bed ${bed.bedNo} is blocked${bed.blockedReason ? `: ${bed.blockedReason}` : ""}.`);
      if (bed.status !== "available") throw fail(409, `Bed ${bed.bedNo} is being cleaned. Mark it available first.`);
      const wardSnap = await tx.get(db.doc(`${col(businessId, "hospital_wards")}/${bed.wardId}`));
      if (!wardSnap.exists || wardSnap.data().active === false) throw fail(409, "This bed's ward is not in service.");
      if (!wardAllows(wardSnap.data(), patient)) throw fail(409, `${wardSnap.data().name} is a ${wardSnap.data().gender} ward.`);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp(), doctor = doctorSnap.data();
      admission = { admissionNo: invoiceNumber("ADM", fy, sequence), patientId: v.patientId, uhid: patient.uhid, patientName: patient.name, doctorId: v.doctorId, doctorName: doctor.name, wardId: bed.wardId, roomId: bed.roomId || "", bedId: v.bedId, bedNo: bed.bedNo,
        admissionType: v.admissionType, attendantName: v.attendantName, attendantPhone: v.attendantPhone, attendantRelation: v.attendantRelation, patientCategory: v.patientCategory, schemeName: v.schemeName, schemeCardNumber: v.schemeCardNumber,
        status: "admitted", admittedDay: today, admittedAt: now, createdBy: req.user.uid, createdAt: now, updatedAt: now };
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.set(ref, admission);
      tx.update(bedRef, { status: "occupied", admissionId: ref.id, patientId: v.patientId, patientName: patient.name, uhid: patient.uhid, occupiedAt: now, blockedReason: "", updatedAt: now });
      tx.update(patientRef, { activeAdmissionId: ref.id, updatedAt: now });
      event(db, businessId, tx, { kind: "admission", admissionId: ref.id, patientId: v.patientId, toBedId: v.bedId, toBedNo: bed.bedNo, toWardId: bed.wardId, by: req.user.uid });
    });
    await postBedDays(db, businessId, ref.id, today, req.user.uid).catch(() => 0);      // a failure here is harmless: the bill screen posts missing days
    await audit(db, businessId, "patient_admitted", req, role, { id: ref.id, admissionNo: admission.admissionNo, bedId: v.bedId });
    res.status(201).json({ success: true, id: ref.id, admissionNo: admission.admissionNo });
  }));

  router.post("/admissions/:id/transfer", limiter, verifyUser, guard("hospital.admit"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, toBedId = clean(req.body?.toBedId, 60), reason = clean(req.body?.reason, 200);
    if (!toBedId) throw fail(400, "Choose the bed to move the patient to.");
    if (reason.length < 3) throw fail(400, "Enter the reason for the transfer.");
    const ref = admissionRef(db, businessId, req.params.id), toRef = db.doc(`${col(businessId, "hospital_beds")}/${toBedId}`);
    await postBedDays(db, businessId, ref.id, todayIST(), req.user.uid).catch(() => 0);   // days up to today are billed at the bed being left
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Admission not found.");
      const a = snap.data();
      if (a.status !== "admitted") throw fail(409, "Only an admitted patient can be transferred.");
      if (a.bedId === toBedId) throw fail(409, "The patient is already in that bed.");
      const toSnap = await tx.get(toRef), fromRef = db.doc(`${col(businessId, "hospital_beds")}/${a.bedId}`), fromSnap = await tx.get(fromRef), patientSnap = await tx.get(db.doc(`${col(businessId, "hospital_patients")}/${a.patientId}`));
      if (!toSnap.exists) throw fail(400, "That bed does not exist.");
      const to = toSnap.data();
      if (to.active === false) throw fail(409, `Bed ${to.bedNo} is not in service.`);
      if (to.status !== "available") throw fail(409, to.status === "occupied" ? `Bed ${to.bedNo} was taken a moment ago. Refresh the bed board and pick another.` : `Bed ${to.bedNo} is ${to.status}.`);
      const wardSnap = await tx.get(db.doc(`${col(businessId, "hospital_wards")}/${to.wardId}`));
      if (!wardSnap.exists || wardSnap.data().active === false) throw fail(409, "That bed's ward is not in service.");
      if (!wardAllows(wardSnap.data(), patientSnap.data() || {})) throw fail(409, `${wardSnap.data().name} is a ${wardSnap.data().gender} ward.`);
      const now = FieldValue.serverTimestamp();
      tx.update(toRef, { status: "occupied", admissionId: ref.id, patientId: a.patientId, patientName: a.patientName, uhid: a.uhid, occupiedAt: now, blockedReason: "", updatedAt: now });
      if (fromSnap.exists) tx.update(fromRef, { status: "cleaning", admissionId: "", patientId: "", patientName: "", uhid: "", occupiedAt: null, updatedAt: now });
      tx.update(ref, { bedId: toBedId, bedNo: to.bedNo, wardId: to.wardId, roomId: to.roomId || "", updatedAt: now });
      event(db, businessId, tx, { kind: "transfer", admissionId: ref.id, patientId: a.patientId, fromBedId: a.bedId, fromBedNo: a.bedNo, fromWardId: a.wardId, toBedId, toBedNo: to.bedNo, toWardId: to.wardId, reason, by: req.user.uid });
    });
    await audit(db, businessId, "patient_transferred", req, role, { id: ref.id, toBedId });
    res.json({ success: true });
  }));

  router.post("/admissions/:id/discharge", limiter, verifyUser, guard("hospital.admit"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateDischarge(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const ref = admissionRef(db, businessId, req.params.id), today = todayIST();
    const pre = await ref.get();
    if (pre.exists && pre.data().status === "admitted") {
      await postBedDays(db, businessId, ref.id, today, req.user.uid);
      // A normal discharge waits for the bill to be settled. A manager can let it through, with a reason that is kept. Other exits
      // (referred, left against advice, absconded, expired) are never blocked: the balance is simply left outstanding.
      if (checked.value.dischargeType === "discharged") {
        const { summary } = await loadBill(db, businessId, ref.id);
        if (summary.balance > 0) {
          const override = req.body?.allowOutstanding === true && hospitalCan(role, req.ctx.hospitalRole, "hospital.manage") && checked.value.note.length >= 3;
          if (!override) throw fail(409, `The bill still has ₹${(summary.balance / 100).toFixed(2)} outstanding. Collect it first, or ask a manager to discharge with the balance left open (a note is required).`);
        }
      }
    }
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Admission not found.");
      const a = snap.data();
      if (a.status !== "admitted") throw fail(409, "This patient has already left.");
      const bedRef = db.doc(`${col(businessId, "hospital_beds")}/${a.bedId}`), bedSnap = await tx.get(bedRef), patientRef = db.doc(`${col(businessId, "hospital_patients")}/${a.patientId}`), patientSnap = await tx.get(patientRef);
      const now = FieldValue.serverTimestamp();
      tx.update(ref, { status: checked.value.dischargeType, dischargeNote: checked.value.note, dischargedDay: today, dischargedAt: now, dischargedBy: req.user.uid, updatedAt: now });
      if (bedSnap.exists && bedSnap.data().admissionId === ref.id) tx.update(bedRef, { status: "cleaning", admissionId: "", patientId: "", patientName: "", uhid: "", occupiedAt: null, updatedAt: now });
      if (patientSnap.exists && patientSnap.data().activeAdmissionId === ref.id) tx.update(patientRef, { activeAdmissionId: "", updatedAt: now });
      event(db, businessId, tx, { kind: "discharge", admissionId: ref.id, patientId: a.patientId, fromBedId: a.bedId, fromBedNo: a.bedNo, fromWardId: a.wardId, reason: checked.value.dischargeType, by: req.user.uid });
    });
    await audit(db, businessId, "patient_discharged", req, role, { id: ref.id, type: checked.value.dischargeType });
    res.json({ success: true });
  }));

  const publicAdmission = (id, a, today) => ({ id, admissionNo: a.admissionNo, patientId: a.patientId, uhid: a.uhid, patientName: a.patientName, doctorId: a.doctorId, doctorName: a.doctorName, wardId: a.wardId, bedId: a.bedId, bedNo: a.bedNo, admissionType: a.admissionType,
    attendantName: a.attendantName || "", attendantPhone: a.attendantPhone || "", attendantRelation: a.attendantRelation || "", patientCategory: a.patientCategory || "", schemeName: a.schemeName || "", status: a.status, admittedDay: a.admittedDay, dischargedDay: a.dischargedDay || "", dischargeNote: a.dischargeNote || "",
    days: stayDays(a.admittedDay, a.dischargedDay || today) });
  // Roles that only need to know who is in which bed (pharmacist, accountant, laboratory) do not get the relative's phone number, the scheme
  // or the free-text discharge and transfer notes.
  const seesAdmissionDetail = req => ["hospital.admit", "hospital.register", "hospital.clinical"].some(p => hospitalCan(req.ctx.role, req.ctx.hospitalRole, p));
  const admissionFor = (req, id, a, today) => {
    const full = publicAdmission(id, a, today);
    if (seesAdmissionDetail(req)) return full;
    const { attendantName, attendantPhone, attendantRelation, patientCategory, schemeName, dischargeNote, ...basic } = full;
    return basic;
  };
  router.get("/admissions", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, today = todayIST();
    const wanted = ["admitted", "discharged"].includes(req.query.status) ? req.query.status : "admitted";
    const snap = await db.collection(col(businessId, "hospital_admissions")).where("status", "==", wanted).limit(300).get();
    if (firstLookRecently(`${businessId}:${req.user.uid}:admissions:${today}`)) await audit(db, businessId, "inpatients_viewed", req, role, { count: snap.size });
    res.json({ success: true, admissions: snap.docs.map(d => admissionFor(req, d.id, d.data(), today)).sort((a, b) => String(a.bedNo).localeCompare(String(b.bedNo), undefined, { numeric: true })) });
  }));
  router.get("/admissions/:id", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, snap = await admissionRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    if (firstLookRecently(`${businessId}:${req.user.uid}:admission:${snap.id}`)) await audit(db, businessId, "admission_viewed", req, role, { id: snap.id });
    const detail = seesAdmissionDetail(req);
    const events = await db.collection(col(businessId, "hospital_bed_events")).where("admissionId", "==", snap.id).get();
    res.json({ success: true, admission: admissionFor(req, snap.id, snap.data(), todayIST()), events: events.docs.map(d => d.data()).sort((a, b) => (a.at?.toMillis?.() ?? 0) - (b.at?.toMillis?.() ?? 0)).map(({ at, by, reason, ...e }) => (detail ? { ...e, reason: reason || "" } : e)) });
  }));

  router.post("/admissions/:id/discharge-summary", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, snap = await admissionRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    const a = snap.data(); await doctorScope(db, businessId, req, a);
    const checked = validateDischargeSummary(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const ref = db.doc(`${col(businessId, "hospital_discharge_summaries")}/${snap.id}`), now = FieldValue.serverTimestamp();
    let revision = 1;
    await db.runTransaction(async tx => {
      const prior = await tx.get(ref);
      if (prior.exists) {
        revision = (Number(prior.data().revision) || 1) + 1;
        tx.set(db.doc(`${col(businessId, "hospital_discharge_summaries")}/${snap.id}/revisions/${revision - 1}`), { ...prior.data(), supersededAt: now, supersededBy: req.user.uid });
        tx.set(ref, { ...checked.value, revision, updatedBy: req.user.uid, updatedAt: now }, { merge: true });
      } else tx.set(ref, { ...checked.value, admissionId: snap.id, patientId: a.patientId, uhid: a.uhid, doctorId: a.doctorId, revision, createdBy: req.user.uid, createdAt: now, updatedBy: req.user.uid, updatedAt: now });
    });
    await audit(db, businessId, "discharge_summary_saved", req, role, { admissionId: snap.id, revision });
    res.json({ success: true, revision });
  }));
  router.get("/admissions/:id/clinical", limiter, verifyUser, guard("hospital.clinical"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, snap = await admissionRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    await doctorScope(db, businessId, req, snap.data());
    const summary = await db.doc(`${col(businessId, "hospital_discharge_summaries")}/${snap.id}`).get();
    await audit(db, businessId, "clinical_read", req, role, { admissionId: snap.id });
    res.json({ success: true, admission: publicAdmission(snap.id, snap.data(), todayIST()), summary: summary.exists ? strip(summary) : null });
  }));

  /* ---------- inpatient billing (slice 4) ---------- */
  const MAX_BED_DAYS = 200;
  async function roomClassOf(db, businessId, bedId) {
    const bed = (await db.doc(`${col(businessId, "hospital_beds")}/${bedId}`).get()).data() || {};
    const room = bed.roomId ? (await db.doc(`${col(businessId, "hospital_rooms")}/${bed.roomId}`).get()).data() : null;
    return { bed, room, roomClass: room?.roomType || "general" };
  }
  /* One bed line (and one nursing line) per admission per day. The line's id is fixed by admission and day, and it is written
     in a transaction only when absent, so running this twice, or two people at once, can never charge Tuesday twice. A day
     already posted, or reversed, is left alone. */
  async function postBedDays(db, businessId, admissionId, uptoDay, uid) {
    const aref = admissionRef(db, businessId, admissionId), snap = await aref.get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    const a = snap.data(), last = a.dischargedDay && a.dischargedDay < uptoDay ? a.dischargedDay : uptoDay;
    if (!a.admittedDay || last < a.admittedDay) return 0;
    const { bed, room } = await roomClassOf(db, businessId, a.bedId), ward = (await db.doc(`${col(businessId, "hospital_wards")}/${a.wardId}`).get()).data() || {};
    const bedPaise = Math.round(bedCharge(bed, room, ward) * 100), nursePaise = Math.round((Number(ward.nursingChargePerDay) || 0) * 100);
    const days = []; for (let d = a.admittedDay, n = 0; d <= last && n < MAX_BED_DAYS; n++) { days.push(d); d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10); }
    let posted = 0;
    await db.runTransaction(async tx => {
      posted = 0; const writes = [];
      for (const day of days) {
        for (const [kind, ratePaise, label] of [["bed", bedPaise, `Bed charge - ${a.bedNo}`], ["nursing", nursePaise, "Nursing charge"]]) {
          if (!(ratePaise > 0)) continue;
          const ref = db.doc(`${col(businessId, "hospital_charges")}/${kind}_${admissionId}_${day}`);
          if ((await tx.get(ref)).exists) continue;
          writes.push([ref, { admissionId, patientId: a.patientId, tariffId: "", code: "", name: label, chargeType: kind, quantity: 1, ratePaise, discountPaise: 0, gstPercent: 0, amountPaise: ratePaise, dayKey: day, auto: true, reversalOf: "", isReversed: false, postedBy: uid, createdAt: FieldValue.serverTimestamp() }]);
        }
      }
      for (const [ref, data] of writes) { tx.set(ref, data); posted++; }
    });
    return posted;
  }
  async function loadBill(db, businessId, admissionId) {
    const [items, receipts] = await Promise.all([db.collection(col(businessId, "hospital_charges")).where("admissionId", "==", admissionId).get(), db.collection(col(businessId, "hospital_payments")).where("admissionId", "==", admissionId).get()]);
    const at = d => d.dayKey || "", byTime = (a, b) => String(at(a)).localeCompare(String(at(b))) || String(a.id).localeCompare(String(b.id));
    const charges = items.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined })).sort(byTime), pays = receipts.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined })).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.receiptNo).localeCompare(String(b.receiptNo)));
    return { charges, receipts: pays, summary: summariseBill(charges, pays) };
  }

  router.get("/tariffs", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId } = req.ctx, snap = await db.collection(col(businessId, "hospital_tariffs")).get();
    res.json({ success: true, tariffs: snap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined })).sort((a, b) => String(a.name).localeCompare(String(b.name))) });
  }));
  router.post("/tariffs", limiter, verifyUser, guard("hospital.manage"), run((req, res) => upsertMaster(req, res, "hospital_tariffs", "tariff", validateTariff, async (db, businessId, v, id) => {
    const all = await db.collection(col(businessId, "hospital_tariffs")).get();
    if (v.code && all.docs.some(d => d.id !== id && d.data().code === v.code)) throw fail(409, "Another tariff already has this code.");
    return {};
  })));

  router.get("/admissions/:id/bill", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, snap = await admissionRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    const bill = await loadBill(db, businessId, snap.id);
    if (firstLookRecently(`${businessId}:${req.user.uid}:ipdbill:${snap.id}`)) await audit(db, businessId, "ipd_bill_viewed", req, role, { admissionId: snap.id });
    res.json({ success: true, admission: admissionFor(req, snap.id, snap.data(), todayIST()), ...bill });
  }));

  router.post("/admissions/:id/bed-charges", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, posted = await postBedDays(db, businessId, clean(req.params.id, 60), todayIST(), req.user.uid);
    if (posted) await audit(db, businessId, "bed_charges_posted", req, role, { admissionId: req.params.id, lines: posted });
    res.json({ success: true, posted });
  }));

  router.post("/admissions/:id/charges", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId, role, hospitalRole } = req.ctx, checked = validateChargeInput(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, manager = hospitalCan(role, hospitalRole, "hospital.manage"), snap = await admissionRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    const a = snap.data();
    if (a.status !== "admitted") throw fail(409, "Charges can be added only while the patient is admitted.");
    if (v.discountPaise > 0 && !manager) throw fail(403, "Only a manager or the owner can give a discount.");
    if (v.discountPaise > 0 && v.reason.length < 3) throw fail(400, "Enter the reason for the discount.");
    let line;
    if (v.tariffId) {
      const t = await db.doc(`${col(businessId, "hospital_tariffs")}/${v.tariffId}`).get();
      if (!t.exists || t.data().active === false) throw fail(400, "Choose a charge from the current price list.");
      const { roomClass } = await roomClassOf(db, businessId, a.bedId), tt = t.data();
      line = { tariffId: t.id, code: tt.code || "", name: tt.name, chargeType: tt.chargeType, ratePaise: rateForClass(tt, roomClass), gstPercent: Number(tt.gstPercent) || 0 };
    } else {
      if (!manager) throw fail(403, "Choose a charge from the price list. Only a manager or the owner can enter a price by hand.");
      if (v.name.length < 2 || v.ratePaise === null) throw fail(400, "Enter the description and the price.");
      if (v.reason.length < 3) throw fail(400, "Enter why this is not on the price list.");
      line = { tariffId: "", code: "", name: v.name, chargeType: CHARGE_TYPES.includes(v.chargeType) ? v.chargeType : "other", ratePaise: v.ratePaise, gstPercent: v.gstPercent };
    }
    const amountPaise = chargeAmountPaise({ quantity: v.quantity, ratePaise: line.ratePaise, discountPaise: v.discountPaise, gstPercent: line.gstPercent });
    if (!(amountPaise > 0)) throw fail(400, "There is nothing to charge: the amount is zero.");
    const ref = db.collection(col(businessId, "hospital_charges")).doc();
    await ref.set({ admissionId: snap.id, patientId: a.patientId, ...line, quantity: v.quantity, discountPaise: v.discountPaise, amountPaise, note: v.note, reason: v.reason, dayKey: todayIST(), auto: false, reversalOf: "", isReversed: false, postedBy: req.user.uid, createdAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "charge_posted", req, role, { id: ref.id, admissionId: snap.id, amountPaise, ...(v.discountPaise ? { discountPaise: v.discountPaise } : {}) });
    res.status(201).json({ success: true, id: ref.id, amountPaise });
  }));

  router.post("/charges/:id/reverse", limiter, verifyUser, guard("hospital.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "A cancelled charge needs a reason. It stays on the bill either way.");
    const ref = db.doc(`${col(businessId, "hospital_charges")}/${clean(req.params.id, 120)}`), rev = db.collection(col(businessId, "hospital_charges")).doc();
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Charge not found.");
      const c = snap.data();
      if (c.reversalOf) throw fail(409, "A reversal cannot itself be reversed.");
      if (c.isReversed) throw fail(409, "This charge has already been reversed.");
      const now = FieldValue.serverTimestamp();
      tx.set(rev, { admissionId: c.admissionId, patientId: c.patientId, tariffId: c.tariffId || "", code: c.code || "", name: `Reversal: ${c.name}`, chargeType: c.chargeType, quantity: c.quantity, ratePaise: -c.ratePaise, discountPaise: 0, gstPercent: c.gstPercent || 0, amountPaise: -c.amountPaise, dayKey: todayIST(), auto: false, reversalOf: snap.id, isReversed: false, reason, postedBy: req.user.uid, createdAt: now });
      tx.update(ref, { isReversed: true, reversalReason: reason, updatedAt: now });
    });
    await audit(db, businessId, "charge_reversed", req, role, { id: req.params.id, reversalId: rev.id });
    res.json({ success: true, id: rev.id });
  }));

  router.post("/admissions/:id/payments", limiter, verifyUser, guard("hospital.bill"), run(async (req, res) => {
    const { db, businessId, role, hospitalRole } = req.ctx;
    if (req.body?.kind === "refund" && !hospitalCan(role, hospitalRole, "hospital.void")) throw fail(403, "Only a manager or the owner can refund.");
    const checked = validatePayment(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value;
    const today = todayIST(), fy = financialYear(today), aref = admissionRef(db, businessId, req.params.id), counterRef = db.doc(`${col(businessId, "counters")}/hospital-ipd-receipt-${fy}`), pref = db.collection(col(businessId, "hospital_payments")).doc();
    let receiptNo = "";
    await db.runTransaction(async tx => {
      const snap = await tx.get(aref), counter = await tx.get(counterRef);
      if (!snap.exists) throw fail(404, "Admission not found.");
      const a = snap.data(), held = Number(a.receivedPaise) || 0, delta = v.kind === "refund" ? -v.amountPaise : v.amountPaise;
      if (v.kind === "refund" && v.amountPaise > held) throw fail(409, "A refund cannot be more than what has been received for this stay.");
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
      receiptNo = invoiceNumber("IPR", fy, sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.update(aref, { receivedPaise: held + delta, updatedAt: now });
      tx.set(pref, { receiptNo, admissionId: snap.id, admissionNo: a.admissionNo, patientId: a.patientId, uhid: a.uhid, patientName: a.patientName, ...v, date: today, createdBy: req.user.uid, createdAt: now });
    });
    await audit(db, businessId, `ipd_${v.kind}`, req, role, { id: pref.id, receiptNo, amountPaise: v.amountPaise, mode: v.mode });
    res.status(201).json({ success: true, id: pref.id, receiptNo });
  }));

  /* ---------- pharmacy (slice 5) ---------- */
  const batchKey = (drugId, batchNo) => `${drugId}_${batchNo.replace(/[^A-Z0-9]/g, "_")}`;
  const stockEvent = (db, businessId, tx, data) => tx.set(db.collection(col(businessId, "hospital_stock_events")).doc(), { ...data, at: FieldValue.serverTimestamp() });

  router.get("/pharmacy/drugs", limiter, verifyUser, guard("hospital.pharmacy"), run(async (req, res) => {
    const { db, businessId } = req.ctx, today = todayIST();
    const [drugs, batches] = await Promise.all([db.collection(col(businessId, "hospital_drugs")).get(), db.collection(col(businessId, "hospital_batches")).get()]);
    const by = new Map(); for (const b of batches.docs) { const d = b.data(); if (!by.has(d.drugId)) by.set(d.drugId, []); by.get(d.drugId).push({ id: b.id, ...d, createdAt: undefined, updatedAt: undefined }); }
    res.json({ success: true, today, drugs: drugs.docs.map(d => { const drug = { id: d.id, ...d.data(), createdAt: undefined, updatedAt: undefined }, own = (by.get(d.id) || []).sort((a, b) => String(a.expiryMonth).localeCompare(String(b.expiryMonth))).map(b => ({ ...b, state: expiryState(b.expiryMonth, today) }));
      return { drug, batches: own, usable: usableStock(own, today), expired: expiredStock(own, today), expiring: own.filter(b => b.state === "expiring" && b.quantity > 0).length, reorder: needsReorder(drug, own, today) }; }).sort((a, b) => String(a.drug.name).localeCompare(String(b.drug.name))) });
  }));
  router.post("/pharmacy/drugs", limiter, verifyUser, guard("hospital.pharmacy"), run((req, res) => upsertMaster(req, res, "hospital_drugs", "drug", validateDrug, async (db, businessId, v, id) => {
    const all = await db.collection(col(businessId, "hospital_drugs")).get();
    if (all.docs.some(d => d.id !== id && d.data().name.toLowerCase() === v.name.toLowerCase() && (d.data().strength || "") === v.strength && d.data().form === v.form)) throw fail(409, "This drug (same name, strength and form) is already in the list.");
    return {};
  })));

  router.post("/pharmacy/batches", limiter, verifyUser, guard("hospital.pharmacy"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, today = todayIST(), checked = validateBatchReceipt(req.body, today);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, drugRef = db.doc(`${col(businessId, "hospital_drugs")}/${v.drugId}`), ref = db.doc(`${col(businessId, "hospital_batches")}/${batchKey(v.drugId, v.batchNo)}`);
    let total = 0;
    await db.runTransaction(async tx => {
      const drug = await tx.get(drugRef), cur = await tx.get(ref), now = FieldValue.serverTimestamp();
      if (!drug.exists || drug.data().active === false) throw fail(400, "Choose a drug from the list.");
      if (cur.exists) {
        const c = cur.data();
        if (c.batchNo !== v.batchNo || c.expiryMonth !== v.expiryMonth) throw fail(409, `Batch ${v.batchNo} is already in stock with expiry ${c.expiryMonth}. A different expiry means a different batch number.`);
        total = (Number(c.quantity) || 0) + v.quantity;
        tx.update(ref, { quantity: total, costPaise: v.costPaise, ratePaise: v.ratePaise, mrpPaise: v.mrpPaise, supplier: v.supplier || c.supplier || "", updatedAt: now });
      } else { total = v.quantity; tx.set(ref, { drugId: v.drugId, drugName: drug.data().name, batchNo: v.batchNo, expiryMonth: v.expiryMonth, quantity: v.quantity, costPaise: v.costPaise, ratePaise: v.ratePaise, mrpPaise: v.mrpPaise, supplier: v.supplier, receivedDay: today, createdBy: req.user.uid, createdAt: now, updatedAt: now }); }
      stockEvent(db, businessId, tx, { kind: "receive", batchId: ref.id, drugId: v.drugId, batchNo: v.batchNo, change: v.quantity, after: total, supplier: v.supplier, invoiceNo: v.invoiceNo, by: req.user.uid, day: today });
    });
    await audit(db, businessId, "stock_received", req, role, { batchId: ref.id, quantity: v.quantity });
    res.status(201).json({ success: true, id: ref.id, quantity: total });
  }));

  router.post("/pharmacy/batches/:id/adjust", limiter, verifyUser, guard("hospital.pharmacy"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, target = Number(req.body?.quantity), reason = clean(req.body?.reason, 200);
    if (!Number.isInteger(target) || target < 0 || target > 1_000_000) throw fail(400, "Enter the counted quantity as a whole number, zero or more.");
    if (reason.length < 3) throw fail(400, "A stock adjustment needs a reason. It is the only record of why the count changed.");
    const ref = db.doc(`${col(businessId, "hospital_batches")}/${clean(req.params.id, 120)}`); let before = 0;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref); if (!snap.exists) throw fail(404, "Batch not found.");
      before = Number(snap.data().quantity) || 0; const now = FieldValue.serverTimestamp();
      tx.update(ref, { quantity: target, updatedAt: now });
      stockEvent(db, businessId, tx, { kind: "adjust", batchId: ref.id, drugId: snap.data().drugId, batchNo: snap.data().batchNo, change: target - before, after: target, reason, by: req.user.uid, day: todayIST() });
    });
    await audit(db, businessId, "stock_adjusted", req, role, { batchId: ref.id, before, after: target });
    res.json({ success: true });
  }));

  router.get("/pharmacy/prescription", limiter, verifyUser, guard("hospital.pharmacy"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, number = clean(req.query.number, 30).toUpperCase();
    if (!/^[A-Z0-9/-]{6,30}$/.test(number)) throw fail(400, "Enter the prescription number, for example RX/2026-27/00001.");
    const found = await db.collection(col(businessId, "hospital_prescriptions")).where("number", "==", number).limit(1).get();
    if (found.empty) throw fail(404, "No prescription has this number.");
    const rx = found.docs[0], d = rx.data(), patient = (await db.doc(`${col(businessId, "hospital_patients")}/${d.patientId}`).get()).data() || {};
    const done = await db.collection(col(businessId, "hospital_dispenses")).where("prescriptionId", "==", rx.id).get();
    await audit(db, businessId, "prescription_looked_up", req, role, { id: rx.id });
    // Only what a pharmacist needs: who, which medicines, and what has already gone out. No diagnosis, no consultation note.
    res.json({ success: true, prescription: { id: rx.id, number: d.number, status: d.status, date: d.date, doctorName: d.doctorName, doctorRegistration: d.doctorRegistration || "", uhid: d.uhid, patientName: patient.erased ? "" : patient.name || "", items: d.items || [] },
      dispensed: done.docs.map(x => ({ number: x.data().number, drugName: x.data().drugName, quantity: x.data().quantity, day: x.data().day })) });
  }));

  router.post("/pharmacy/dispense", limiter, verifyUser, guard("hospital.pharmacy"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, today = todayIST(), fy = financialYear(today), checked = validateDispense(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, drugSnap = await db.doc(`${col(businessId, "hospital_drugs")}/${v.drugId}`).get();
    if (!drugSnap.exists || drugSnap.data().active === false) throw fail(400, "Choose a drug from the list.");
    const drug = drugSnap.data(), restricted = drug.isScheduleH === true || drug.isNarcotic === true;
    if (restricted && !v.prescriptionId && v.orderNote.length < 3) throw fail(400, `${drug.name} is a controlled drug. Dispense it against an issued prescription, or for an inpatient enter who ordered it.`);
    const batches = (await db.collection(col(businessId, "hospital_batches")).where("drugId", "==", v.drugId).get()).docs.map(d => ({ id: d.id, ...d.data() }));
    const plan = allocateFefo(batches, v.quantity, today);
    if (!plan.complete) throw fail(409, `Only ${usableStock(batches, today)} unit(s) of ${drug.name} are in date and in stock, and ${v.quantity} were asked for. Expired stock is never dispensed to make up a shortfall.`);
    if (plan.picks.some(p => !(p.ratePaise > 0))) throw fail(409, "A batch being used has no selling rate. Correct it before dispensing.");
    const counterRef = db.doc(`${col(businessId, "counters")}/hospital-pharmacy-${fy}`), dispRef = db.collection(col(businessId, "hospital_dispenses")).doc();
    const aref = v.admissionId ? admissionRef(db, businessId, v.admissionId) : null, rxRef = v.prescriptionId ? db.doc(`${col(businessId, "hospital_prescriptions")}/${v.prescriptionId}`) : null;
    let record;
    await db.runTransaction(async tx => {
      const refs = plan.picks.map(p => db.doc(`${col(businessId, "hospital_batches")}/${p.batchId}`)), snaps = [];
      for (const r of refs) snaps.push(await tx.get(r));
      const counter = await tx.get(counterRef), adm = aref ? await tx.get(aref) : null, rx = rxRef ? await tx.get(rxRef) : null;
      let who;
      if (adm) { if (!adm.exists) throw fail(404, "Admission not found."); if (adm.data().status !== "admitted") throw fail(409, "Medicines can be dispensed to an inpatient only while they are admitted."); who = adm.data(); }
      else { if (!rx.exists) throw fail(404, "Prescription not found."); if (rx.data().status !== "issued") throw fail(409, "This prescription has been cancelled."); who = rx.data(); }
      const patientSnap = await tx.get(db.doc(`${col(businessId, "hospital_patients")}/${who.patientId}`)), patient = patientSnap.data() || {};
      if (patient.erased) throw fail(409, "This patient's details have been erased.");
      snaps.forEach((s, i) => {
        const pick = plan.picks[i];
        if (!s.exists) throw fail(409, `Batch ${pick.batchNo} is no longer in stock. Try again.`);
        if (expiryState(s.data().expiryMonth, today) === "expired") throw fail(409, `Batch ${pick.batchNo} has expired.`);
        if ((Number(s.data().quantity) || 0) < pick.take) throw fail(409, `Batch ${pick.batchNo} had ${pick.take} unit(s) a moment ago and has ${Number(s.data().quantity) || 0} now. Someone else dispensed from it. Try again.`);
      });
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp(), name = `${drug.name}${drug.strength ? ` ${drug.strength}` : ""}`;
      let amount = 0;
      snaps.forEach((s, i) => {
        const pick = plan.picks[i], line = chargeAmountPaise({ quantity: pick.take, ratePaise: pick.ratePaise, gstPercent: drug.gstPercent }); amount += line;
        tx.update(refs[i], { quantity: (Number(s.data().quantity) || 0) - pick.take, updatedAt: now });
        stockEvent(db, businessId, tx, { kind: "dispense", batchId: pick.batchId, drugId: v.drugId, batchNo: pick.batchNo, change: -pick.take, after: (Number(s.data().quantity) || 0) - pick.take, dispenseId: dispRef.id, by: req.user.uid, day: today });
        if (adm) tx.set(db.collection(col(businessId, "hospital_charges")).doc(), { admissionId: aref.id, patientId: who.patientId, tariffId: "", code: drug.code || "", name: `${name} (batch ${pick.batchNo})`, chargeType: "pharmacy", quantity: pick.take, ratePaise: pick.ratePaise, discountPaise: 0, gstPercent: Number(drug.gstPercent) || 0, amountPaise: line, dayKey: today, auto: true, dispenseId: dispRef.id, reversalOf: "", isReversed: false, postedBy: req.user.uid, createdAt: now });
      });
      record = { number: invoiceNumber("PH", fy, sequence), drugId: v.drugId, drugName: name, quantity: v.quantity, picks: plan.picks.map(p => ({ batchNo: p.batchNo, take: p.take, ratePaise: p.ratePaise })), amountPaise: amount, patientId: who.patientId, uhid: who.uhid, patientName: patient.name || who.patientName || "", admissionId: aref?.id || "", admissionNo: who.admissionNo || "", prescriptionId: rxRef?.id || "", prescriptionNumber: rx ? rx.data().number : "", controlled: restricted, orderNote: v.orderNote, billedToAdmission: Boolean(adm), day: today, by: req.user.uid, createdAt: now };
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.set(dispRef, record);
    });
    await audit(db, businessId, "medicine_dispensed", req, role, { id: dispRef.id, number: record.number, quantity: v.quantity, drugId: v.drugId, ...(record.controlled ? { controlled: true } : {}) });
    res.status(201).json({ success: true, id: dispRef.id, number: record.number, amountPaise: record.amountPaise, billedToAdmission: record.billedToAdmission });
  }));

  router.get("/pharmacy/dispenses", limiter, verifyUser, guard("hospital.pharmacy"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, day = isDate(req.query.day) ? req.query.day : todayIST();
    const snap = await db.collection(col(businessId, "hospital_dispenses")).where("day", "==", day).limit(300).get();
    if (firstLookRecently(`${businessId}:${req.user.uid}:dispenses:${day}`)) await audit(db, businessId, "dispenses_viewed", req, role, { day, count: snap.size });
    res.json({ success: true, day, dispenses: snap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: undefined })).sort((a, b) => String(b.number).localeCompare(String(a.number))) });
  }));

  /* ---------- laboratory and radiology orders (slice 6) ---------- */
  const invRef = (db, businessId, id) => db.doc(`${col(businessId, "hospital_investigations")}/${clean(id, 60)}`);
  const invView = (id, d, withResult) => ({ id, number: d.number, department: d.department, testName: d.testName, priority: d.priority, status: d.status, clinicalNote: d.clinicalNote || "", patientId: d.patientId, uhid: d.uhid, patientName: d.patientName, doctorId: d.doctorId || "", doctorName: d.doctorName || "",
    admissionId: d.admissionId || "", admissionNo: d.admissionNo || "", visitId: d.visitId || "", billed: d.billed === true, orderedDay: d.orderedDay, external: d.external === true, externalLab: d.externalLab || "", reportedDay: d.reportedDay || "", revision: d.revision || 0, hasResult: Boolean(d.result),
    ...(withResult ? { result: d.result || null, cancelReason: d.cancelReason || "" } : {}) });
  async function ownDoctorIds(db, businessId, req) {      // a doctor's login sees only the orders of their own doctor profile
    if (req.ctx.hospitalRole !== "doctor" || ["owner", "admin"].includes(req.ctx.role)) return null;
    const snap = await db.collection(col(businessId, "hospital_doctors")).where("userUid", "==", req.user.uid).get();
    return snap.docs.map(d => d.id);
  }
  async function placeOrder(req, res, { admission, visit }) {
    const { db, businessId, role } = req.ctx, checked = validateInvestigationOrder(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, subject = admission || visit, today = todayIST(), fy = financialYear(today);
    await doctorScope(db, businessId, req, subject);
    const t = await db.doc(`${col(businessId, "hospital_tariffs")}/${v.tariffId}`).get();
    if (!t.exists || t.data().active === false || !["lab", "radiology"].includes(t.data().department)) throw fail(400, "Choose a laboratory or radiology test from the price list.");
    const tt = t.data(), ref = db.collection(col(businessId, "hospital_investigations")).doc(), counterRef = db.doc(`${col(businessId, "counters")}/hospital-inv-${tt.department}-${fy}`);
    const roomClass = admission ? (await roomClassOf(db, businessId, admission.bedId)).roomClass : "general", ratePaise = rateForClass(tt, roomClass), amountPaise = chargeAmountPaise({ quantity: 1, ratePaise, gstPercent: tt.gstPercent });
    const aref = admission ? admissionRef(db, businessId, admission.id) : null, chargeRef = admission && amountPaise > 0 ? db.collection(col(businessId, "hospital_charges")).doc() : null;
    let number = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef), cur = aref ? await tx.get(aref) : null, now = FieldValue.serverTimestamp();
      if (cur && cur.data().status !== "admitted") throw fail(409, "Tests can be ordered only while the patient is admitted.");
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1; number = invoiceNumber(tt.department === "radiology" ? "RAD" : "LAB", fy, sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      if (chargeRef) tx.set(chargeRef, { admissionId: admission.id, patientId: subject.patientId, tariffId: t.id, code: tt.code || "", name: tt.name, chargeType: "investigation", quantity: 1, ratePaise, discountPaise: 0, gstPercent: Number(tt.gstPercent) || 0, amountPaise, dayKey: today, auto: true, investigationId: ref.id, reversalOf: "", isReversed: false, postedBy: req.user.uid, createdAt: now });
      tx.set(ref, { number, department: tt.department, tariffId: t.id, testName: tt.name, priority: v.priority, clinicalNote: v.clinicalNote, status: "ordered", patientId: subject.patientId, uhid: subject.uhid, patientName: subject.patientName, doctorId: subject.doctorId || "", doctorName: subject.doctorName || "",
        admissionId: admission?.id || "", admissionNo: admission?.admissionNo || "", visitId: visit?.id || "", billed: Boolean(chargeRef), chargeId: chargeRef?.id || "", amountPaise: chargeRef ? amountPaise : 0, orderedDay: today, orderedBy: req.user.uid, createdAt: now, updatedAt: now });
    });
    await audit(db, businessId, "investigation_ordered", req, role, { id: ref.id, number, department: tt.department, ...(chargeRef ? { amountPaise } : {}) });
    res.status(201).json({ success: true, id: ref.id, number, billed: Boolean(chargeRef) });
  }
  router.post("/admissions/:id/investigations", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const snap = await admissionRef(req.ctx.db, req.ctx.businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Admission not found.");
    return placeOrder(req, res, { admission: { id: snap.id, ...snap.data() } });
  }));
  router.post("/visits/:id/investigations", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const visit = await visitFor(req.ctx.db, req.ctx.businessId, req.params.id);
    if (!["in-consult", "done"].includes(visit.status)) throw fail(409, "Tests can be ordered once the patient has been called in.");
    return placeOrder(req, res, { visit });
  }));

  // The tests that can be ordered: names and department only. Prices stay with the billing roles.
  router.get("/investigations/catalogue", limiter, verifyUser, guard(["hospital.investigate", "hospital.clinical", "hospital.consult"]), run(async (req, res) => {
    const { db, businessId } = req.ctx, snap = await db.collection(col(businessId, "hospital_tariffs")).get();
    res.json({ success: true, tests: snap.docs.filter(d => d.data().active !== false && ["lab", "radiology"].includes(d.data().department)).map(d => ({ id: d.id, name: d.data().name, department: d.data().department })).sort((a, b) => a.name.localeCompare(b.name)) });
  }));
  router.get("/investigations", limiter, verifyUser, guard(["hospital.investigate", "hospital.clinical"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, q = req.query, own = await ownDoctorIds(db, businessId, req);
    if (own && !own.length) throw fail(403, "Your login is not linked to a doctor profile. Ask the hospital manager to link it.");
    let ref = db.collection(col(businessId, "hospital_investigations"));
    const status = ["ordered", "in_progress", "reported", "cancelled"].includes(q.status) ? q.status : "";
    if (status) ref = ref.where("status", "==", status);
    if (["lab", "radiology"].includes(q.department)) ref = ref.where("department", "==", q.department);
    if (q.admissionId) ref = ref.where("admissionId", "==", clean(q.admissionId, 60));
    if (q.patientId) ref = ref.where("patientId", "==", clean(q.patientId, 60));
    if (own) ref = ref.where("doctorId", "in", own.slice(0, 30));      // in the query, not after it: otherwise other doctors' orders use up the 300
    const rows = (await ref.limit(300).get()).docs.map(d => invView(d.id, d.data(), false));
    if (firstLookRecently(`${businessId}:${req.user.uid}:investigations:${status}:${q.department || ""}`)) await audit(db, businessId, "investigations_viewed", req, role, { count: rows.length });
    res.json({ success: true, investigations: rows.sort((a, b) => (a.priority === "urgent" ? 0 : 1) - (b.priority === "urgent" ? 0 : 1) || String(a.number).localeCompare(String(b.number))) });
  }));
  router.get("/investigations/:id", limiter, verifyUser, guard(["hospital.investigate", "hospital.clinical"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, snap = await invRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Order not found.");
    await doctorScope(db, businessId, req, snap.data());
    await audit(db, businessId, "investigation_read", req, role, { id: snap.id });
    res.json({ success: true, investigation: invView(snap.id, snap.data(), true) });
  }));

  async function moveInvestigation(req, res, { allowed, to, audited, prepare }) {
    const { db, businessId, role } = req.ctx, ref = invRef(db, businessId, req.params.id), pre = await ref.get();
    if (!pre.exists) throw fail(404, "Order not found.");
    await doctorScope(db, businessId, req, pre.data());
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Order not found.");
      const d = snap.data();
      if (!allowed.includes(d.status)) throw fail(409, `This order is ${d.status.replace("_", " ")}.`);
      tx.update(ref, { ...(to ? { status: to } : {}), ...prepare(d), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, audited, req, role, { id: req.params.id });
    res.json({ success: true });
  }
  router.post("/investigations/:id/start", limiter, verifyUser, guard(["hospital.investigate", "hospital.nursing"]), run((req, res) => moveInvestigation(req, res, { allowed: ["ordered"], to: "in_progress", audited: "investigation_started", prepare: () => ({ startedBy: req.user.uid, startedDay: todayIST() }) })));
  router.post("/investigations/:id/send-out", limiter, verifyUser, guard(["hospital.investigate", "hospital.consult"]), run((req, res) => {
    const checked = validateSendOut(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    return moveInvestigation(req, res, { allowed: ["ordered", "in_progress"], to: "in_progress", audited: "investigation_sent_out", prepare: () => ({ external: true, externalLab: checked.value.labName, consent: { given: true, by: req.user.uid, day: todayIST() } }) });
  }));

  router.post("/investigations/:id/result", limiter, verifyUser, guard(["hospital.investigate", "hospital.consult"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, ref = invRef(db, businessId, req.params.id), today = todayIST(), reason = clean(req.body?.reason, 200);
    const pre = await ref.get();
    if (!pre.exists) throw fail(404, "Order not found.");
    await doctorScope(db, businessId, req, pre.data());
    const checked = validateResult(req.body, pre.data().department);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    let revision = 1;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), d = snap.data(), now = FieldValue.serverTimestamp();
      if (d.status === "cancelled") throw fail(409, "This order was cancelled.");
      if (d.status === "reported") {
        if (reason.length < 3) throw fail(400, "A result that has been reported can be changed only with a reason. The earlier version is kept.");
        revision = (Number(d.revision) || 1) + 1;
        tx.set(db.doc(`${col(businessId, "hospital_investigations")}/${snap.id}/revisions/${revision - 1}`), { result: d.result, reportedBy: d.reportedBy, reportedDay: d.reportedDay, supersededBy: req.user.uid, supersededAt: now, reason });
      }
      tx.update(ref, { status: "reported", result: checked.value, revision, reportedBy: req.user.uid, reportedByRole: req.ctx.hospitalRole || role, reportedDay: today, updatedAt: now });
    });
    await audit(db, businessId, "investigation_reported", req, role, { id: ref.id, revision });
    res.json({ success: true, revision });
  }));

  router.post("/investigations/:id/cancel", limiter, verifyUser, guard(["hospital.consult", "hospital.void"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, ref = invRef(db, businessId, req.params.id), reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for cancelling this order.");
    const pre = await ref.get(); if (!pre.exists) throw fail(404, "Order not found.");
    await doctorScope(db, businessId, req, pre.data());
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), d = snap.data(); if (!["ordered", "in_progress"].includes(d.status)) throw fail(409, d.status === "reported" ? "A reported test cannot be cancelled. Correct the result instead." : "This order is already cancelled.");
      const cref = d.chargeId ? db.doc(`${col(businessId, "hospital_charges")}/${d.chargeId}`) : null, c = cref ? await tx.get(cref) : null, now = FieldValue.serverTimestamp();
      if (c?.exists && !c.data().isReversed) {
        const x = c.data();
        tx.set(db.collection(col(businessId, "hospital_charges")).doc(), { admissionId: x.admissionId, patientId: x.patientId, tariffId: x.tariffId || "", code: x.code || "", name: `Reversal: ${x.name}`, chargeType: x.chargeType, quantity: x.quantity, ratePaise: -x.ratePaise, discountPaise: 0, gstPercent: x.gstPercent || 0, amountPaise: -x.amountPaise, dayKey: todayIST(), auto: true, reversalOf: cref.id, isReversed: false, reason, postedBy: req.user.uid, createdAt: now });
        tx.update(cref, { isReversed: true, reversalReason: reason, updatedAt: now });
      }
      tx.update(ref, { status: "cancelled", cancelReason: reason, cancelledBy: req.user.uid, updatedAt: now });
    });
    await audit(db, businessId, "investigation_cancelled", req, role, { id: ref.id });
    res.json({ success: true });
  }));

  /* ---------- nursing observations (slice 7) ---------- */
  const obsView = (id, d) => ({ id, ...d.values, note: d.note || "", day: d.day, time: d.time, recordedByRole: d.recordedByRole || "", recordedByName: d.recordedByName || "" });
  router.post("/admissions/:id/observations", limiter, verifyUser, guard("hospital.nursing"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateObservation(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const aSnap = await admissionRef(db, businessId, req.params.id).get();
    if (!aSnap.exists) throw fail(404, "Admission not found.");
    if (aSnap.data().status !== "admitted") throw fail(409, "Observations can be recorded only while the patient is admitted.");
    const { note, ...values } = checked.value, ref = db.collection(`${col(businessId, "hospital_nursing")}`).doc(), now = FieldValue.serverTimestamp(), stamp = new Date(Date.now() + 5.5 * 3600_000).toISOString();
    await ref.set({ kind: "observation", admissionId: aSnap.id, patientId: aSnap.data().patientId, values, note, day: todayIST(), time: stamp.slice(11, 16), recordedBy: req.user.uid, recordedByRole: req.ctx.hospitalRole || role, recordedByName: clean(req.user.name || "", 80), createdAt: now });
    await audit(db, businessId, "observation_recorded", req, role, { id: ref.id, admissionId: aSnap.id });
    res.status(201).json({ success: true, id: ref.id });
  }));
  router.get("/admissions/:id/observations", limiter, verifyUser, guard(["hospital.nursing", "hospital.clinical"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, aSnap = await admissionRef(db, businessId, req.params.id).get();
    if (!aSnap.exists) throw fail(404, "Admission not found.");
    await doctorScope(db, businessId, req, aSnap.data());
    const snap = await db.collection(col(businessId, "hospital_nursing")).where("admissionId", "==", aSnap.id).limit(500).get();
    const rows = snap.docs.map(d => ({ sort: `${d.data().day} ${d.data().time}`, row: obsView(d.id, d.data()) })).sort((a, b) => b.sort.localeCompare(a.sort)).map(x => x.row);
    if (firstLookRecently(`${businessId}:${req.user.uid}:obs:${aSnap.id}`)) await audit(db, businessId, "observations_viewed", req, role, { admissionId: aSnap.id, count: rows.length });
    res.json({ success: true, observations: rows });
  }));

  /* ---------- emergency (slice 7) ---------- */
  const erRef = (db, businessId, id) => db.doc(`${col(businessId, "hospital_emergency")}/${clean(id, 60)}`);
  const erView = (id, d) => ({ id, number: d.number, patientId: d.patientId || "", uhid: d.uhid || "", name: d.name, age: d.age || "", gender: d.gender || "", complaint: d.complaint, triage: d.triage || 0, triageLabel: TRIAGE_LEVELS[d.triage] || "Not triaged", arrivalMode: d.arrivalMode, broughtBy: d.broughtBy || "", isMedicoLegal: d.isMedicoLegal === true, status: d.status, arrivedDay: d.arrivedDay, arrivedTime: d.arrivedTime, admissionId: d.admissionId || "", outcomeNote: d.outcomeNote || "" });
  router.post("/emergency", limiter, verifyUser, guard(["hospital.register", "hospital.nursing", "hospital.consult"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateEmergencyCase(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, today = todayIST(), fy = financialYear(today), ref = db.collection(col(businessId, "hospital_emergency")).doc(), counterRef = db.doc(`${col(businessId, "counters")}/hospital-er-${fy}`);
    let patient = null;
    if (v.patientId) { const ps = await db.doc(`${col(businessId, "hospital_patients")}/${v.patientId}`).get(); if (!ps.exists || ps.data().erased) throw fail(400, "Patient not found."); patient = ps.data(); }
    let number = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef), now = FieldValue.serverTimestamp(), n = Number(counter.exists ? counter.data().next : 1) || 1, stamp = new Date(Date.now() + 5.5 * 3600_000).toISOString();
      number = invoiceNumber("ER", fy, n); tx.set(counterRef, { next: n + 1, updatedAt: now }, { merge: true });
      tx.set(ref, { number, ...v, name: patient ? patient.name : v.name, uhid: patient?.uhid || "", age: patient ? String(patient.age || "") : v.age, gender: patient ? patient.gender || "" : v.gender, status: "waiting", arrivedDay: today, arrivedTime: stamp.slice(11, 16), triagedBy: v.triage ? req.user.uid : "", registeredBy: req.user.uid, createdAt: now, updatedAt: now });
    });
    await audit(db, businessId, "emergency_registered", req, role, { id: ref.id, number, triage: v.triage || 0 });
    res.status(201).json({ success: true, id: ref.id, number });
  }));
  router.get("/emergency", limiter, verifyUser, guard(["hospital.clinical", "hospital.register", "hospital.nursing"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, all = req.query.closed === "1", day = isDate(req.query.day) ? req.query.day : todayIST();
    const snap = await db.collection(col(businessId, "hospital_emergency")).where("status", "in", all ? ["admitted", "discharged", "referred", "lama", "expired"] : ["waiting", "in_treatment"]).limit(300).get();
    let rows = snap.docs.map(d => erView(d.id, d.data())); if (all) rows = rows.filter(r => r.arrivedDay === day);
    rows.sort((a, b) => ((a.triage || 9) - (b.triage || 9)) || `${a.arrivedDay} ${a.arrivedTime}`.localeCompare(`${b.arrivedDay} ${b.arrivedTime}`));
    if (firstLookRecently(`${businessId}:${req.user.uid}:er:${all}`)) await audit(db, businessId, "emergency_viewed", req, role, { count: rows.length });
    const clinical = ["hospital.clinical", "hospital.nursing"].some(p => hospitalCan(role, req.ctx.hospitalRole, p));
    res.json({ success: true, cases: clinical ? rows : rows.map(({ outcomeNote, ...r }) => r) });      // the front desk sees the queue, not how the visit ended clinically
  }));
  async function erMove(req, res, { from, audited, build }) {
    const { db, businessId, role } = req.ctx, ref = erRef(db, businessId, req.params.id);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref); if (!snap.exists) throw fail(404, "Case not found.");
      if (!from.includes(snap.data().status)) throw fail(409, `This case is ${snap.data().status.replace("_", " ")}.`);
      const extra = await build(tx, snap.data()); tx.update(ref, { ...extra, updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, audited, req, role, { id: req.params.id }); res.json({ success: true });
  }
  router.post("/emergency/:id/triage", limiter, verifyUser, guard(["hospital.nursing", "hospital.consult"]), run((req, res) => {
    const level = Number(req.body?.triage); if (!TRIAGE_LEVELS[level]) throw fail(400, "Choose a triage level from 1 to 5.");
    return erMove(req, res, { from: ["waiting", "in_treatment"], audited: "emergency_triaged", build: async () => ({ triage: level, triagedBy: req.user.uid }) });
  }));
  router.post("/emergency/:id/start", limiter, verifyUser, guard(["hospital.nursing", "hospital.consult"]), run((req, res) => erMove(req, res, { from: ["waiting"], audited: "emergency_started", build: async () => ({ status: "in_treatment", startedBy: req.user.uid }) })));
  router.post("/emergency/:id/close", limiter, verifyUser, guard("hospital.consult"), run((req, res) => {
    const checked = validateEmergencyClose(req.body); if (!checked.ok) throw fail(400, checked.errors[0]);
    const { db, businessId } = req.ctx, v = checked.value;
    return erMove(req, res, { from: ["waiting", "in_treatment"], audited: "emergency_closed", build: async (tx, d) => {
      let admissionId = "", link = {};
      if (v.status === "admitted") {
        admissionId = clean(req.body.admissionId, 60); const a = admissionId ? await tx.get(admissionRef(db, businessId, admissionId)) : null;
        if (!a?.exists || (d.patientId && a.data().patientId !== d.patientId)) throw fail(400, "Admit the patient first (register the patient, then admit), then close the case with that admission.");
        if (!d.patientId) link = { patientId: a.data().patientId, uhid: a.data().uhid || "" };      // an unregistered arrival is now a known patient
      }
      return { ...link, status: v.status, outcomeNote: v.note, admissionId, closedBy: req.user.uid, closedDay: todayIST() };
    } });
  }));

  /* ---------- operation theatre (slice 7) ---------- */
  const otRef = (db, businessId, id) => db.doc(`${col(businessId, "hospital_ot")}/${clean(id, 60)}`);
  const otView = (id, d, withNotes) => ({ id, number: d.number, admissionId: d.admissionId, admissionNo: d.admissionNo, patientName: d.patientName, uhid: d.uhid, doctorId: d.doctorId, doctorName: d.doctorName, procedure: d.procedure, theatre: d.theatre, day: d.day, time: d.time || "", anaesthesia: d.anaesthesia || "", teamNote: d.teamNote || "", status: d.status, cancelReason: d.cancelReason || "", ...(withNotes ? { record: d.record || null } : { hasRecord: Boolean(d.record) }) });
  router.post("/ot", limiter, verifyUser, guard(["hospital.consult", "hospital.manage"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateOtBooking(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value, today = todayIST(), fy = financialYear(today);
    if (v.day < today) throw fail(400, "The operation date cannot be in the past.");
    const aSnap = await admissionRef(db, businessId, v.admissionId).get();
    if (!aSnap.exists || aSnap.data().status !== "admitted") throw fail(400, "Choose an admitted patient.");
    await doctorScope(db, businessId, req, aSnap.data());
    const surgeonId = v.doctorId || aSnap.data().doctorId, dSnap = await db.doc(`${col(businessId, "hospital_doctors")}/${surgeonId}`).get();
    if (!dSnap.exists || dSnap.data().active === false) throw fail(400, "Choose a surgeon who is currently available.");
    const ref = db.collection(col(businessId, "hospital_ot")).doc(), counterRef = db.doc(`${col(businessId, "counters")}/hospital-ot-${fy}`);
    let number = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef), same = await tx.get(db.collection(col(businessId, "hospital_ot")).where("day", "==", v.day)), n = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
      if (v.time && same.docs.some(d => ["scheduled", "in_progress"].includes(d.data().status) && d.data().theatre.toLowerCase() === v.theatre.toLowerCase() && d.data().time === v.time)) throw fail(409, `${v.theatre} is already booked at ${v.time} that day.`);
      number = invoiceNumber("OT", fy, n); tx.set(counterRef, { next: n + 1, updatedAt: now }, { merge: true });
      tx.set(ref, { number, ...v, doctorId: surgeonId, doctorName: dSnap.data().name, admissionNo: aSnap.data().admissionNo, patientId: aSnap.data().patientId, patientName: aSnap.data().patientName, uhid: aSnap.data().uhid, status: "scheduled", bookedBy: req.user.uid, createdAt: now, updatedAt: now });
    });
    await audit(db, businessId, "ot_booked", req, role, { id: ref.id, number }); res.status(201).json({ success: true, id: ref.id, number });
  }));
  router.get("/ot", limiter, verifyUser, guard(["hospital.clinical", "hospital.manage"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, day = isDate(req.query.day) ? req.query.day : todayIST(), own = await ownDoctorIds(db, businessId, req);
    if (own && !own.length) throw fail(403, "Your login is not linked to a doctor profile. Ask the hospital manager to link it.");
    let ref = db.collection(col(businessId, "hospital_ot")).where("day", "==", day);
    if (own) ref = ref.where("doctorId", "in", own.slice(0, 30));
    const rows = (await ref.limit(200).get()).docs.map(d => otView(d.id, d.data(), false));
    rows.sort((a, b) => (a.time || "99").localeCompare(b.time || "99"));
    if (firstLookRecently(`${businessId}:${req.user.uid}:ot:${day}`)) await audit(db, businessId, "ot_viewed", req, role, { count: rows.length });
    res.json({ success: true, day, bookings: rows });
  }));
  router.get("/ot/:id", limiter, verifyUser, guard(["hospital.clinical", "hospital.manage"]), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, snap = await otRef(db, businessId, req.params.id).get();
    if (!snap.exists) throw fail(404, "Booking not found.");
    await doctorScope(db, businessId, req, snap.data());
    // A hospital manager plans the theatre list but does not read the surgeon's notes, here as everywhere else.
    const clinical = hospitalCan(role, req.ctx.hospitalRole, "hospital.clinical");
    await audit(db, businessId, "ot_read", req, role, { id: snap.id, ...(clinical ? {} : { withoutNotes: true }) });
    res.json({ success: true, booking: { ...otView(snap.id, snap.data(), clinical), notesWithheld: !clinical } });
  }));
  async function otMove(req, res, { from, to, audited, extra = () => ({}) }) {
    const { db, businessId, role } = req.ctx, ref = otRef(db, businessId, req.params.id);
    const pre = await ref.get(); if (!pre.exists) throw fail(404, "Booking not found.");
    await doctorScope(db, businessId, req, pre.data());
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), st = snap.data().status;
      if (!from.includes(st)) throw fail(409, `This booking is ${st.replace("_", " ")}.`);
      tx.update(ref, { status: to, ...extra(), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, audited, req, role, { id: req.params.id }); res.json({ success: true });
  }
  router.post("/ot/:id/status", limiter, verifyUser, guard(["hospital.consult", "hospital.nursing", "hospital.manage"]), run((req, res) => {
    const to = String(req.body?.status || "");
    if (to === "in_progress") return otMove(req, res, { from: ["scheduled"], to, audited: "ot_started", extra: () => ({ startedBy: req.user.uid }) });
    if (to === "completed") return otMove(req, res, { from: ["in_progress"], to, audited: "ot_completed", extra: () => ({ completedBy: req.user.uid }) });
    if (to === "cancelled") { const reason = clean(req.body?.reason, 200); if (reason.length < 3) throw fail(400, "Enter the reason for cancelling."); return otMove(req, res, { from: ["scheduled"], to, audited: "ot_cancelled", extra: () => ({ cancelReason: reason }) }); }
    throw fail(400, "Choose in progress, completed or cancelled.");
  }));
  router.post("/ot/:id/record", limiter, verifyUser, guard("hospital.consult"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateOtRecord(req.body); if (!checked.ok) throw fail(400, checked.errors[0]);
    const ref = otRef(db, businessId, req.params.id), pre = await ref.get(); if (!pre.exists) throw fail(404, "Booking not found.");
    await doctorScope(db, businessId, req, pre.data());
    if (!["in_progress", "completed"].includes(pre.data().status)) throw fail(409, "Notes can be written once the operation has started.");
    let revision = 1;
    await db.runTransaction(async tx => {
      const d = (await tx.get(ref)).data(), now = FieldValue.serverTimestamp();
      if (d.record) {                                             // the earlier notes are kept, never overwritten
        revision = (Number(d.record.revision) || 1) + 1;
        tx.set(db.doc(`${col(businessId, "hospital_ot")}/${ref.id}/revisions/${revision - 1}`), { ...d.record, supersededBy: req.user.uid, supersededAt: now });
      }
      tx.update(ref, { record: { ...checked.value, revision, updatedBy: req.user.uid, updatedDay: todayIST() }, updatedAt: now });
    });
    await audit(db, businessId, "ot_record_saved", req, role, { id: ref.id, revision }); res.json({ success: true, revision });
  }));

  /* ---------- staff and attendance (slice 8) ---------- */
  const staffView = (id, d) => ({ id, name: d.name, designation: d.designation || "", department: d.department, qualification: d.qualification || "", registrationBody: d.registrationBody || "", registrationNumber: d.registrationNumber || "", phone: d.phone || "", joinDay: d.joinDay || "", note: d.note || "", active: d.active !== false });
  router.post("/staff", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateStaff(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "hospital_staff")}/${id}`); if (!(await ref.get()).exists) throw fail(404, "Staff member not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true }); await audit(db, businessId, "staff_updated", req, role, { id }); return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "hospital_staff")).doc();
    await ref.set({ ...checked.value, createdBy: req.user.uid, createdAt: now, updatedAt: now });
    await audit(db, businessId, "staff_added", req, role, { id: ref.id }); res.status(201).json({ success: true, id: ref.id });
  }));
  router.get("/staff", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const snap = await req.ctx.db.collection(col(req.ctx.businessId, "hospital_staff")).limit(1000).get();
    res.json({ success: true, staff: snap.docs.map(d => staffView(d.id, d.data())).sort((a, b) => a.name.localeCompare(b.name)) });
  }));
  router.post("/staff/:id/active", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, ref = db.doc(`${col(businessId, "hospital_staff")}/${clean(req.params.id, 60)}`);
    if (!(await ref.get()).exists) throw fail(404, "Staff member not found.");
    await ref.update({ active: req.body?.active !== false, updatedAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, req.body?.active === false ? "staff_deactivated" : "staff_reactivated", req, role, { id: ref.id }); res.json({ success: true });
  }));
  router.post("/attendance", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateAttendance(req.body, todayIST());
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const { day, marks } = checked.value, staff = await db.collection(col(businessId, "hospital_staff")).get(), known = new Map(staff.docs.map(d => [d.id, d.data()]));
    for (const m of marks) if (!known.has(m.staffId)) throw fail(400, "One of the people is not on the staff list.");
    const now = FieldValue.serverTimestamp(), batch = db.batch();
    for (const m of marks) batch.set(db.doc(`${col(businessId, "hospital_attendance")}/${day}_${m.staffId}`), { day, staffId: m.staffId, staffName: known.get(m.staffId).name, status: m.status, note: m.note, markedBy: req.user.uid, updatedAt: now }, { merge: true });
    await batch.commit();
    await audit(db, businessId, "attendance_marked", req, role, { day, count: marks.length }); res.json({ success: true, saved: marks.length });
  }));
  router.get("/attendance", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const day = isDate(req.query.day) ? req.query.day : todayIST(), snap = await req.ctx.db.collection(col(req.ctx.businessId, "hospital_attendance")).where("day", "==", day).get();
    res.json({ success: true, day, marks: snap.docs.map(d => ({ staffId: d.data().staffId, status: d.data().status, note: d.data().note || "" })) });
  }));
  router.get("/attendance/month", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? req.query.month : todayIST().slice(0, 7);
    const snap = await req.ctx.db.collection(col(req.ctx.businessId, "hospital_attendance")).where("day", ">=", `${month}-01`).where("day", "<=", `${month}-31`).get(), per = new Map();
    for (const d of snap.docs) { const a = d.data(), r = per.get(a.staffId) || { staffId: a.staffId, staffName: a.staffName, present: 0, absent: 0, leave: 0, halfDay: 0 }; if (a.status === "half_day") r.halfDay++; else r[a.status]++; per.set(a.staffId, r); }
    res.json({ success: true, month, rows: [...per.values()].sort((a, b) => a.staffName.localeCompare(b.staffName)) });
  }));

  /* ---------- reports (slice 8) ---------- */
  const inRange = (db, businessId, name, field, from, to) => db.collection(col(businessId, name)).where(field, ">=", from).where(field, "<=", to).limit(5000).get().then(s => s.docs.map(d => ({ id: d.id, ...d.data() })));
  router.get("/reports/summary", limiter, verifyUser, guard("hospital.reports"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateReportRange(req.query);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const { from, to } = checked.value, r = (n, f) => inRange(db, businessId, n, f, from, to);
    const [visits, bills, payments, adm, dis, dispenses, investigations, emergency, ot] = await Promise.all([r("hospital_visits", "date"), r("hospital_bills", "date"), r("hospital_payments", "date"), r("hospital_admissions", "admittedDay"), r("hospital_admissions", "dischargedDay"), r("hospital_dispenses", "day"), r("hospital_investigations", "orderedDay"), r("hospital_emergency", "arrivedDay"), r("hospital_ot", "day")]);
    const admissions = [...new Map([...adm, ...dis].map(a => [a.id, a])).values()];
    const out = summariseReport({ visits, bills, payments, admissions, dispenses, investigations, emergency, ot }, from, to);
    const beds = await db.collection(col(businessId, "hospital_beds")).get(), live = beds.docs.map(d => d.data()).filter(b => b.active !== false);
    out.beds = { total: live.length, occupied: live.filter(b => b.status === "occupied").length };
    await audit(db, businessId, "report_run", req, role, { kind: "summary", from, to }); res.json({ success: true, ...out });
  }));
  router.get("/reports/admissions", limiter, verifyUser, guard("hospital.reports"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateReportRange(req.query);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const { from, to } = checked.value, [a, b] = await Promise.all([inRange(db, businessId, "hospital_admissions", "admittedDay", from, to), inRange(db, businessId, "hospital_admissions", "dischargedDay", from, to)]);
    const rows = [...new Map([...a, ...b].map(x => [x.id, x])).values()].map(x => ({ admissionNo: x.admissionNo, uhid: x.uhid, patientName: x.patientName, doctorName: x.doctorName, admittedDay: x.admittedDay, dischargedDay: x.dischargedDay || "", status: x.status, dischargeType: x.dischargeType || "" })).sort((p, q) => String(p.admittedDay).localeCompare(q.admittedDay) || String(p.admissionNo).localeCompare(q.admissionNo));
    await audit(db, businessId, "report_run", req, role, { kind: "admissions", from, to, count: rows.length }); res.json({ success: true, from, to, rows });
  }));

  /* ---------- hospital details and first-run setup (slice 10) ---------- */
  const profileRef = (db, businessId) => db.doc(`${col(businessId, "hospital_settings")}/profile`);
  const profileView = d => ({ establishmentType: d.establishmentType || "", registrationNumber: d.registrationNumber || "", registrationAuthority: d.registrationAuthority || "", gstin: d.gstin || "", declaredBeds: d.declaredBeds || 0, contactName: d.contactName || "", contactPhone: d.contactPhone || "", emergencyPhone: d.emergencyPhone || "", printFooter: d.printFooter || "" });
  // Documents are printed with the hospital's own details. Any signed-in member who can print needs them, so this is the one settings read
  // that is open to every hospital role; it carries no patient data.
  router.get("/profile", limiter, verifyUser, guard("hospital.view"), run(async (req, res) => {
    const snap = await profileRef(req.ctx.db, req.ctx.businessId).get();
    res.json({ success: true, profile: snap.exists ? profileView(snap.data()) : null });
  }));
  router.get("/setup", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId } = req.ctx, one = async (name, where) => { let ref = db.collection(col(businessId, name)); if (where) ref = ref.where(...where); return (await ref.limit(1).get()).docs.length; };
    const [snap, doctors, beds, tariffs, drugs, team] = await Promise.all([profileRef(db, businessId).get(),
      db.collection(col(businessId, "hospital_doctors")).limit(200).get(), one("hospital_beds", ["active", "==", true]), one("hospital_tariffs"), one("hospital_drugs"),
      db.collection("memberships").where("businessId", "==", businessId).limit(50).get()]);
    const counts = { profile: snap.exists && Boolean(snap.data().registrationNumber), doctors: doctors.docs.filter(d => d.data().active !== false && Number(d.data().fee) > 0).length, beds, tariffs, drugs, team: team.docs.filter(d => d.data().hospitalRole && d.data().status !== "removed").length };
    res.json({ success: true, profile: snap.exists ? profileView(snap.data()) : null, ...setupSteps(counts) });
  }));
  router.post("/setup/profile", limiter, verifyUser, guard("hospital.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, checked = validateHospitalProfile(req.body, { isGstin: hasValidGstinChecksum });
    if (!checked.ok) throw fail(400, checked.errors[0]);
    await profileRef(db, businessId).set({ ...checked.value, updatedBy: req.user.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, businessId, "hospital_profile_saved", req, role, { hasGstin: Boolean(checked.value.gstin) });
    res.json({ success: true });
  }));

  return router;
}
