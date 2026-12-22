/* =========================================================
   SCHOOL API  (/api/school/:businessId)

     POST /classes, /students            admissions office (manager+)
     POST /fees                          define a fee item (manager+)
     POST /fees/:id/assign               raise it as a charge for every student it applies to
     POST /charges/:id/waive             forgive what is still owed (manager+, reason)
     POST /payments                      collect fees: spread over open charges, numbered receipt
     POST /receipts/:id/void             reverse a receipt (manager+)
     POST /attendance                    one register per class per day

   Money is recomputed here from stored charges; the browser only says which
   student, how much, and how it was paid. A payment can never exceed what is
   owed. Receipts carry no GST (see school-core.js).
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, todayIST, financialYear, invoiceNumber, toPaise, toRupees,
  validateClass, validateStudent, validateFee, validateMarks, concessionedAmount, outstanding, chargeStatus, allocatePayment, admissionNo, isDate, daysBetween, BACKDATE_LIMIT_DAYS
} from "../public/js/school-core.js";

const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error) => Object.assign(new Error(error), { status });
const CHUNK = 400;

export function createSchoolRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, source: "school-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("school audit log failed:", error.message); }
  }
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "school") return res.status(404).json({ success: false, error: "School not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This school's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("school guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("school route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  /* ---------- classes ---------- */
  router.post("/classes", limiter, verifyUser, guard("school.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateClass(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    const same = await db.collection(col(businessId, "school_classes")).where("label", "==", checked.value.label).get();
    if (same.docs.some(d => d.id !== id)) throw fail(409, `${checked.value.label} already exists.`);
    if (id) {
      const ref = db.doc(`${col(businessId, "school_classes")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Class not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });
      await audit(db, businessId, "class_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "school_classes")).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, "class_created", req, role, { id: ref.id, label: checked.value.label });
    res.status(201).json({ success: true, id: ref.id });
  }));

  /* ---------- students ---------- */
  router.post("/students", limiter, verifyUser, guard("school.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateStudent(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const concessionPercent = req.body.concessionPercent === undefined || req.body.concessionPercent === "" ? 0 : Number(req.body.concessionPercent);
    if (!Number.isFinite(concessionPercent) || concessionPercent < 0 || concessionPercent > 100) throw fail(400, "Concession must be between 0 and 100%.");
    const classId = clean(req.body.classId, 60);
    const cls = await db.doc(`${col(businessId, "school_classes")}/${classId}`).get();
    if (!cls.exists || cls.data().active === false) throw fail(400, "Choose a class that is currently running.");
    const value = { ...checked.value, concessionPercent, classId, className: cls.data().label };
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "school_students")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Student not found.");
      await ref.set({ ...value, updatedAt: now }, { merge: true });      // admission number never changes; charges already raised keep their class and amount
      await audit(db, businessId, "student_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "school_students")).doc();
    const counterRef = db.doc(`${col(businessId, "counters")}/school-admission`);
    let no = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      no = admissionNo(sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.set(ref, { ...value, admissionNo: no, admittedOn: todayIST(), createdAt: now, updatedAt: now, createdBy: req.user.uid });
    });
    await audit(db, businessId, "student_admitted", req, role, { id: ref.id, admissionNo: no });
    res.status(201).json({ success: true, id: ref.id, admissionNo: no });
  }));

  /* ---------- fee items and charges ---------- */
  router.post("/fees", limiter, verifyUser, guard("school.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateFee(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    if (checked.value.classId && !(await db.doc(`${col(businessId, "school_classes")}/${checked.value.classId}`).get()).exists) throw fail(400, "Class not found.");
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "school_fees")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Fee not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });      // charges already raised are unchanged
      await audit(db, businessId, "fee_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "school_fees")).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, "fee_created", req, role, { id: ref.id, name: checked.value.name });
    res.status(201).json({ success: true, id: ref.id });
  }));

  router.post("/fees/:id/assign", limiter, verifyUser, guard("school.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const feeId = clean(req.params.id, 60);
    const feeSnap = await db.doc(`${col(businessId, "school_fees")}/${feeId}`).get();
    if (!feeSnap.exists) throw fail(404, "Fee not found.");
    const fee = feeSnap.data();
    if (fee.active === false) throw fail(409, "This fee is switched off.");
    let studentsQuery = db.collection(col(businessId, "school_students")).where("status", "==", "active");
    if (fee.classId) studentsQuery = studentsQuery.where("classId", "==", fee.classId);
    const students = (await studentsQuery.get()).docs.map(d => ({ id: d.id, ...d.data() }));
    const have = new Set((await db.collection(col(businessId, "school_charges")).where("feeId", "==", feeId).get()).docs.map(d => d.id));
    const missing = students.filter(s => !have.has(`${feeId}_${s.id}`));
    for (let i = 0; i < missing.length; i += CHUNK) {
      const batch = db.batch();
      for (const s of missing.slice(i, i + CHUNK)) {
        const pct = Number(s.concessionPercent || 0);
        batch.set(db.doc(`${col(businessId, "school_charges")}/${feeId}_${s.id}`), {
          feeId, name: fee.name, studentId: s.id, studentName: s.name, admissionNo: s.admissionNo, classId: s.classId, className: s.className,
          listAmount: fee.amount, concessionPercent: pct, amount: concessionedAmount(fee.amount, pct), dueDate: fee.dueDate, paid: 0, status: "due", createdAt: FieldValue.serverTimestamp()
        });
      }
      await batch.commit();
    }
    await audit(db, businessId, "fee_assigned", req, role, { feeId, created: missing.length, skipped: students.length - missing.length });
    res.json({ success: true, created: missing.length, skipped: students.length - missing.length });
  }));

  router.post("/charges/:id/waive", limiter, verifyUser, guard("school.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for waiving this fee.");
    const ref = db.doc(`${col(businessId, "school_charges")}/${clean(req.params.id, 60)}`);
    let forgiven = 0;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Charge not found.");
      const charge = snap.data();
      forgiven = outstanding(charge);
      if (forgiven <= 0) throw fail(409, "Nothing is owed on this fee.");
      tx.update(ref, { status: "waived", waivedAmount: forgiven, waiveReason: reason, waivedBy: req.user.uid, waivedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, "charge_waived", req, role, { id: req.params.id, amount: forgiven, reason });
    res.json({ success: true, waived: forgiven });
  }));

  /* ---------- collecting fees ---------- */
  router.post("/payments", limiter, verifyUser, guard("school.collect"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const studentId = clean(body.studentId, 60);
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) throw fail(400, "Enter a valid amount (up to two decimal places).");
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.filter(m => m !== "credit").includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const onlyIds = Array.isArray(body.chargeIds) && body.chargeIds.length ? body.chargeIds.map(x => clean(x, 80)) : null;

    const receiptRef = db.collection(col(businessId, "school_receipts")).doc();
    const fy = financialYear(today);
    const counterRef = db.doc(`${col(businessId, "counters")}/school-receipt-${fy}`);
    const prefix = clean(business.schoolReceiptPrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "REC";
    let receipt;
    await db.runTransaction(async tx => {
      const studentSnap = await tx.get(db.doc(`${col(businessId, "school_students")}/${studentId}`));
      if (!studentSnap.exists) throw fail(400, "Student not found.");
      const student = studentSnap.data();
      const chargeDocs = (await tx.get(db.collection(col(businessId, "school_charges")).where("studentId", "==", studentId))).docs;
      const charges = chargeDocs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));
      if (onlyIds && onlyIds.some(id => !charges.some(c => c.id === id))) throw fail(400, "A chosen fee does not belong to this student.");
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;

      const { allocations, remaining } = allocatePayment(charges, amount, onlyIds);
      if (!allocations.length) throw fail(409, "This student has no fees due.");
      if (remaining > 0) {
        const owed = toRupees(allocations.reduce((n, a) => n + toPaise(a.amount), 0));
        throw fail(409, `That is more than is owed. Outstanding: ₹${owed.toFixed(2)}.`);
      }
      const now = FieldValue.serverTimestamp();
      for (const a of allocations) {
        const c = charges.find(x => x.id === a.chargeId);
        const paid = toRupees(toPaise(c.paid || 0) + toPaise(a.amount));
        tx.update(c.ref, { paid, status: chargeStatus({ ...c, paid }), updatedAt: now });
      }
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      receipt = {
        receiptNo: invoiceNumber(prefix, fy, sequence), date: today, status: "paid",
        studentId, studentName: student.name, admissionNo: student.admissionNo, className: student.className, guardianName: student.guardianName,
        payerName: clean(body.payerName, 100) || student.guardianName, allocations, total: toRupees(toPaise(amount)),
        payment: { mode, reference: clean(body.payment?.reference, 60) }, note: clean(body.note, 200),
        schoolName: business.restaurantName || business.name || "", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(receiptRef, receipt);
    });
    await audit(db, businessId, "fee_collected", req, role, { id: receiptRef.id, receiptNo: receipt.receiptNo, studentId, total: receipt.total });
    res.status(201).json({ success: true, id: receiptRef.id, receipt: { ...receipt, createdAt: undefined } });
  }));

  router.post("/receipts/:id/void", limiter, verifyUser, guard("school.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for voiding this receipt.");
    const ref = db.doc(`${col(businessId, "school_receipts")}/${clean(req.params.id, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Receipt not found.");
      const receipt = snap.data();
      if (receipt.status === "void") throw fail(409, "This receipt is already void.");
      const charges = [];
      for (const a of receipt.allocations) { const c = await tx.get(db.doc(`${col(businessId, "school_charges")}/${a.chargeId}`)); if (c.exists) charges.push({ ref: c.ref, data: c.data(), amount: a.amount }); }
      const now = FieldValue.serverTimestamp();
      for (const c of charges) {
        const paid = Math.max(0, toRupees(toPaise(c.data.paid || 0) - toPaise(c.amount)));
        tx.update(c.ref, { paid, status: c.data.status === "waived" ? "waived" : chargeStatus({ ...c.data, paid }), updatedAt: now });
      }
      tx.update(ref, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now });
    });
    await audit(db, businessId, "receipt_voided", req, role, { id: req.params.id, reason });
    res.json({ success: true });
  }));

  /* ---------- attendance ---------- */
  router.post("/attendance", limiter, verifyUser, guard("school.attend"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST();
    const classId = clean(req.body?.classId, 60), date = clean(req.body?.date, 10) || today;
    if (!isDate(date)) throw fail(400, "Enter a valid date.");
    if (date > today) throw fail(400, "Attendance cannot be marked for a future date.");
    if (daysBetween(date, today) > BACKDATE_LIMIT_DAYS && !can(role, "school.manage")) throw fail(403, `Only a manager can change attendance older than ${BACKDATE_LIMIT_DAYS} days.`);
    const cls = await db.doc(`${col(businessId, "school_classes")}/${classId}`).get();
    if (!cls.exists) throw fail(400, "Class not found.");
    const students = (await db.collection(col(businessId, "school_students")).where("classId", "==", classId).get()).docs.filter(d => d.data().status !== "left");
    const checked = validateMarks(req.body?.marks, new Set(students.map(d => d.id)));
    if (!checked.ok) throw fail(400, checked.error);
    const ref = db.doc(`${col(businessId, "school_attendance")}/${classId}_${date}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const marks = { ...(snap.exists ? snap.data().marks : {}), ...checked.marks };     // a later correction changes only the students it names
      tx.set(ref, { classId, className: cls.data().label, date, marks, markedBy: req.user.uid, updatedAt: FieldValue.serverTimestamp(), ...(snap.exists ? {} : { createdAt: FieldValue.serverTimestamp() }) });
    });
    await audit(db, businessId, "attendance_marked", req, role, { classId, date, count: Object.keys(checked.marks).length });
    res.json({ success: true });
  }));

  return router;
}
