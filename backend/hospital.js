/* =========================================================
   HOSPITAL FRONT-OFFICE API  (/api/hospital/:businessId)

     POST /doctors                    consultation fee, daily limit (manager+)
     POST /patients                   register; UHID issued here
     POST /visits                     book an OPD visit; token issued here
     POST /visits/:id/status          in-consult, done, no-show, cancelled
     POST /visits/:id/payment         collect the consultation fee, numbered receipt
     POST /bills/:id/void             reverse a receipt (manager+)

   NO CLINICAL DATA is accepted or stored: only who, which doctor, which day,
   queue position and the fee. Audit entries carry record ids only, never a
   patient's name or phone.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, todayIST, financialYear, invoiceNumber, computeBill,
  validateDoctor, validatePatient, canMove, uhid, tokenDocId, isDate, daysBetween, BOOK_AHEAD_DAYS
} from "../public/js/hospital-core.js";

const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error) => Object.assign(new Error(error), { status });

export function createHospitalRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, source: "hospital-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("hospital audit log failed:", error.message); }
  }
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "hospital") return res.status(404).json({ success: false, error: "Hospital not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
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
    // Relatives share a phone number, but the same person must not be registered twice.
    const sameNumber = await db.collection(col(businessId, "hospital_patients")).where("phone", "==", v.phone).get();
    const twin = sameNumber.docs.find(d => d.id !== id && String(d.data().name).toLowerCase() === v.name.toLowerCase() && (d.data().dob || "") === v.dob && (d.data().age || "") === v.age);
    if (twin) throw fail(409, `This patient is already registered (UHID ${twin.data().uhid}).`);
    if (id) {
      const ref = db.doc(`${col(businessId, "hospital_patients")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Patient not found.");
      await ref.set({ ...v, updatedAt: now }, { merge: true });          // the UHID never changes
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
      tx.set(ref, { ...v, uhid: number, registeredOn: todayIST(), createdBy: req.user.uid, createdAt: now, updatedAt: now });
    });
    await audit(db, businessId, "patient_registered", req, role, { id: ref.id, uhid: number });
    res.status(201).json({ success: true, id: ref.id, uhid: number });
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

  router.post("/visits/:id/status", limiter, verifyUser, guard("hospital.register"), run(async (req, res) => {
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
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.filter(m => m !== "credit").includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const discountPercent = Number(body.discountPercent || 0);
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Concession must be between 0 and 100%.");
    if (discountPercent > 0) {
      if (!can(role, "hospital.manage")) throw fail(403, "Only a manager or the owner can give a concession.");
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
