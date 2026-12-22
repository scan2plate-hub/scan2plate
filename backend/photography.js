/* =========================================================
   PHOTOGRAPHY API  (/api/photography/:businessId)

     POST /packages, /team                    price list and photographers (manager+)
     POST /bookings                           create / edit a booking (price from the package)
     POST /bookings/:id/confirm               reserve the photographers for the date
     POST /bookings/:id/reschedule            move the date, re-checking every photographer
     POST /bookings/:id/payments              take an advance / instalment / final payment
     POST /bookings/:id/status                shot, delivered
     POST /bookings/:id/cancel                release the date (manager+)
     POST /bookings/:id/invoice               issue the GST invoice, once

   Confirming a booking writes one lock document per photographer and day
   (`<photographerId>_<date>`) inside the same transaction that checks for a
   clash, so two bookings cannot both claim a person for the same day.
   Prices, GST and balances are computed here, never taken from the browser.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, CASHIER_MAX_DISCOUNT_PERCENT, todayIST, financialYear, invoiceNumber, computeBill, toPaise, toRupees,
  validatePackage, validatePhotographer, validateBooking, canMove, lockId, balanceOf, isDate
} from "../public/js/photo-core.js";

const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error) => Object.assign(new Error(error), { status });

export function createPhotographyRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, source: "photography-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("photography audit log failed:", error.message); }
  }
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "photography") return res.status(404).json({ success: false, error: "Studio not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This studio's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("photography guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("photography route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };
  const bookingRef = (db, businessId, id) => db.doc(`${col(businessId, "photo_bookings")}/${clean(id, 60)}`);
  const lockRef = (db, businessId, photographerId, date) => db.doc(`${col(businessId, "photo_locks")}/${lockId(photographerId, date)}`);

  /* ---------- packages and team ---------- */
  const upsert = (collectionName, validate, noun, auditPrefix) => run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validate(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, collectionName)}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, `${noun} not found.`);
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });      // bookings already made keep the price they were quoted
      await audit(db, businessId, `${auditPrefix}_updated`, req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, collectionName)).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, `${auditPrefix}_created`, req, role, { id: ref.id, name: checked.value.name });
    res.status(201).json({ success: true, id: ref.id });
  });
  router.post("/packages", limiter, verifyUser, guard("photo.manage"), upsert("photo_packages", validatePackage, "Package", "package"));
  router.post("/team", limiter, verifyUser, guard("photo.manage"), upsert("photo_team", validatePhotographer, "Photographer", "photographer"));

  /* ---------- create / edit booking ---------- */
  router.post("/bookings", limiter, verifyUser, guard("photo.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const checked = validateBooking(body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(body.id, 60);
    const discountPercent = Number(body.discountPercent || 0);
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Discount must be between 0 and 100%.");
    if (role === "cashier" && discountPercent > CASHIER_MAX_DISCOUNT_PERCENT) throw fail(403, `Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
    const photographerIds = [...new Set((Array.isArray(body.photographerIds) ? body.photographerIds : []).map(x => clean(x, 60)).filter(Boolean))].slice(0, 10);
    const team = [];
    for (const pid of photographerIds) {
      const snap = await db.doc(`${col(businessId, "photo_team")}/${pid}`).get();
      if (!snap.exists || snap.data().active === false) throw fail(400, "Choose photographers who are currently active.");
      team.push(snap.data().name);
    }
    const packageId = clean(body.packageId, 60);
    const pkgSnap = await db.doc(`${col(businessId, "photo_packages")}/${packageId}`).get();
    const now = FieldValue.serverTimestamp();

    if (id) {
      const ref = bookingRef(db, businessId, id);
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw fail(404, "Booking not found.");
        const b = snap.data();
        if (!["enquiry", "confirmed"].includes(b.status)) throw fail(409, `A ${b.status} booking can no longer be edited.`);
        const edit = { ...checked.value };
        if (b.status === "confirmed") {                                  // what the reservation and the price rest on is fixed
          edit.eventDate = b.eventDate;
          if (packageId !== b.packageId || discountPercent !== b.discountPercent || photographerIds.join() !== (b.photographerIds || []).join()) throw fail(409, "Package, discount and photographers cannot change after confirmation. Reschedule or cancel instead.");
          if (checked.value.eventDate !== b.eventDate) throw fail(409, "Use Reschedule to move a confirmed booking.");
        } else {
          if (checked.value.eventDate < today) throw fail(400, "The event date cannot be in the past.");
          if (!pkgSnap.exists || pkgSnap.data().active === false) throw fail(400, "Choose a package that is currently offered.");
          const pkg = pkgSnap.data();
          const bill = computeBill([{ mrp: Number(pkg.price), qty: 1, gstPercent: Number(pkg.gstPercent), discountPercent }], { billDiscountPercent: 0 });
          if (toPaise(b.paid || 0) > toPaise(bill.totals.total)) throw fail(409, "This would make the total less than what the client has already paid.");
          Object.assign(edit, { packageId, packageName: pkg.name, listPrice: pkg.price, gstPercent: pkg.gstPercent, discountPercent, hsn: pkg.hsn || "", totals: bill.totals, total: bill.totals.total, photographerIds, photographerNames: team });
        }
        tx.update(ref, { ...edit, updatedAt: now });
      });
      await audit(db, businessId, "booking_updated", req, role, { id });
      return res.json({ success: true, id });
    }

    if (checked.value.eventDate < today) throw fail(400, "The event date cannot be in the past.");
    if (!pkgSnap.exists || pkgSnap.data().active === false) throw fail(400, "Choose a package that is currently offered.");
    const pkg = pkgSnap.data();
    const bill = computeBill([{ mrp: Number(pkg.price), qty: 1, gstPercent: Number(pkg.gstPercent), discountPercent }], { billDiscountPercent: 0 });
    const ref = db.collection(col(businessId, "photo_bookings")).doc();
    await ref.set({
      ...checked.value, packageId, packageName: pkg.name, listPrice: pkg.price, gstPercent: pkg.gstPercent, discountPercent, hsn: pkg.hsn || "",
      totals: bill.totals, total: bill.totals.total, paid: 0, status: "enquiry", photographerIds, photographerNames: team, invoiceNo: "",
      createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now, updatedAt: now
    });
    await audit(db, businessId, "booking_created", req, role, { id: ref.id, eventDate: checked.value.eventDate, total: bill.totals.total });
    res.status(201).json({ success: true, id: ref.id, total: bill.totals.total });
  }));

  /* ---------- confirm ---------- */
  router.post("/bookings/:id/confirm", limiter, verifyUser, guard("photo.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST(), ref = bookingRef(db, businessId, req.params.id);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Booking not found.");
      const b = snap.data();
      if (!canMove(b.status, "confirmed")) throw fail(409, `A ${b.status} booking cannot be confirmed.`);
      if (b.eventDate < today) throw fail(409, "The event date has passed. Edit the date first.");
      if (!b.photographerIds?.length) throw fail(409, "Assign at least one photographer before confirming.");
      if (!(Number(b.paid) > 0) && !can(role, "photo.manage")) throw fail(409, "Take an advance payment first. A manager can confirm without one.");
      const locks = [];
      for (const pid of b.photographerIds) locks.push({ pid, ref: lockRef(db, businessId, pid, b.eventDate), snap: await tx.get(lockRef(db, businessId, pid, b.eventDate)) });
      for (const l of locks) if (l.snap.exists && l.snap.data().bookingId !== ref.id) throw fail(409, `${b.photographerNames[b.photographerIds.indexOf(l.pid)] || "A photographer"} is already booked on ${b.eventDate}.`);
      const now = FieldValue.serverTimestamp();
      for (const l of locks) tx.set(l.ref, { bookingId: ref.id, photographerId: l.pid, date: b.eventDate, createdAt: now });
      tx.update(ref, { status: "confirmed", confirmedAt: now, updatedAt: now });
    });
    await audit(db, businessId, "booking_confirmed", req, role, { id: req.params.id });
    res.json({ success: true });
  }));

  /* ---------- reschedule ---------- */
  router.post("/bookings/:id/reschedule", limiter, verifyUser, guard("photo.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST(), date = clean(req.body?.eventDate, 10);
    if (!isDate(date)) throw fail(400, "Enter the new date as YYYY-MM-DD.");
    if (date < today) throw fail(400, "The new date cannot be in the past.");
    const ref = bookingRef(db, businessId, req.params.id);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Booking not found.");
      const b = snap.data();
      if (!["enquiry", "confirmed"].includes(b.status)) throw fail(409, `A ${b.status} booking cannot be rescheduled.`);
      if (date === b.eventDate) throw fail(409, "That is already the booking date.");
      const now = FieldValue.serverTimestamp();
      if (b.status === "enquiry") return void tx.update(ref, { eventDate: date, updatedAt: now });
      const fresh = [];
      for (const pid of b.photographerIds) fresh.push({ pid, ref: lockRef(db, businessId, pid, date), snap: await tx.get(lockRef(db, businessId, pid, date)) });
      for (const l of fresh) if (l.snap.exists && l.snap.data().bookingId !== ref.id) throw fail(409, `${b.photographerNames[b.photographerIds.indexOf(l.pid)] || "A photographer"} is already booked on ${date}.`);
      for (const pid of b.photographerIds) tx.delete(lockRef(db, businessId, pid, b.eventDate));
      for (const l of fresh) tx.set(l.ref, { bookingId: ref.id, photographerId: l.pid, date, createdAt: now });
      tx.update(ref, { eventDate: date, rescheduledFrom: b.eventDate, updatedAt: now });
    });
    await audit(db, businessId, "booking_rescheduled", req, role, { id: req.params.id, date });
    res.json({ success: true });
  }));

  /* ---------- payments ---------- */
  router.post("/bookings/:id/payments", limiter, verifyUser, guard("photo.collect"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) throw fail(400, "Enter a valid amount (up to two decimal places).");
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.filter(m => m !== "credit").includes(mode)) throw fail(400, "Choose cash, UPI or card.");
    const ref = bookingRef(db, businessId, req.params.id), payRef = db.collection(col(businessId, "photo_payments")).doc();
    const fy = financialYear(today), counterRef = db.doc(`${col(businessId, "counters")}/photo-receipt-${fy}`);
    const prefix = clean(business.photoReceiptPrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "PR";
    let receipt;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), counter = await tx.get(counterRef);
      if (!snap.exists) throw fail(404, "Booking not found.");
      const b = snap.data();
      if (b.status === "cancelled") throw fail(409, "This booking is cancelled.");
      const due = balanceOf(b);
      if (due <= 0) throw fail(409, "This booking is fully paid.");
      if (toPaise(amount) > toPaise(due)) throw fail(409, `That is more than the balance of ₹${due.toFixed(2)}.`);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
      const paid = toRupees(toPaise(b.paid || 0) + toPaise(amount));
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.update(ref, { paid, updatedAt: now });
      receipt = {
        receiptNo: invoiceNumber(prefix, fy, sequence), date: today, bookingId: ref.id, clientName: b.clientName, phone: b.phone, eventType: b.eventType, eventDate: b.eventDate, packageName: b.packageName,
        amount: toRupees(toPaise(amount)), balanceAfter: balanceOf({ total: b.total, paid }), payment: { mode, reference: clean(body.payment?.reference, 60) }, note: clean(body.note, 200),
        studioName: business.restaurantName || business.name || "", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(payRef, receipt);
    });
    await audit(db, businessId, "booking_payment", req, role, { id: req.params.id, receiptNo: receipt.receiptNo, amount: receipt.amount });
    res.status(201).json({ success: true, id: payRef.id, receipt: { ...receipt, createdAt: undefined } });
  }));

  /* ---------- progress ---------- */
  router.post("/bookings/:id/status", limiter, verifyUser, guard("photo.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST(), to = String(req.body?.status || ""), reason = clean(req.body?.reason, 200);
    if (!["shot", "delivered"].includes(to)) throw fail(400, "Status must be shot or delivered.");
    const ref = bookingRef(db, businessId, req.params.id);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Booking not found.");
      const b = snap.data();
      if (!canMove(b.status, to)) throw fail(409, `A ${b.status} booking cannot be marked ${to}.`);
      if (to === "shot" && b.eventDate > today) throw fail(409, "The event has not happened yet.");
      if (to === "delivered" && balanceOf(b) > 0) {
        if (!can(role, "photo.manage")) throw fail(409, `Collect the balance of ₹${balanceOf(b).toFixed(2)} before delivery. A manager can override.`);
        if (reason.length < 3) throw fail(400, "Enter the reason for delivering with a balance due.");
      }
      tx.update(ref, { status: to, [`${to}At`]: FieldValue.serverTimestamp(), ...(to === "delivered" && balanceOf(b) > 0 ? { deliveredWithBalance: balanceOf(b), deliveryOverrideReason: reason } : {}), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, `booking_${to}`, req, role, { id: req.params.id, ...(reason ? { reason } : {}) });
    res.json({ success: true });
  }));

  router.post("/bookings/:id/cancel", limiter, verifyUser, guard("photo.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for cancelling.");
    const ref = bookingRef(db, businessId, req.params.id);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Booking not found.");
      const b = snap.data();
      if (!canMove(b.status, "cancelled")) throw fail(409, `A ${b.status} booking cannot be cancelled.`);
      if (b.invoiceNo) throw fail(409, "A GST invoice has been issued for this booking, so it cannot be cancelled here. Raise a credit note with your accountant.");
      const now = FieldValue.serverTimestamp();
      if (b.status === "confirmed") for (const pid of b.photographerIds) tx.delete(lockRef(db, businessId, pid, b.eventDate));
      tx.update(ref, { status: "cancelled", cancelReason: reason, cancelledBy: req.user.uid, cancelledAt: now, refundDue: Number(b.paid || 0), updatedAt: now });
    });
    await audit(db, businessId, "booking_cancelled", req, role, { id: req.params.id, reason });
    res.json({ success: true });
  }));

  /* ---------- GST invoice (once) ---------- */
  router.post("/bookings/:id/invoice", limiter, verifyUser, guard("photo.collect"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST(), ref = bookingRef(db, businessId, req.params.id);
    const fy = financialYear(today), counterRef = db.doc(`${col(businessId, "counters")}/photo-invoice-${fy}`);
    const prefix = clean(business.photoInvoicePrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "PH";
    let invoiceNo = "";
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), counter = await tx.get(counterRef);
      if (!snap.exists) throw fail(404, "Booking not found.");
      const b = snap.data();
      if (b.invoiceNo) { invoiceNo = b.invoiceNo; return; }                 // asking twice returns the same invoice
      if (!["confirmed", "shot", "delivered"].includes(b.status)) throw fail(409, "Invoice a booking once it is confirmed.");
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
      invoiceNo = invoiceNumber(prefix, fy, sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.update(ref, { invoiceNo, invoiceDate: today, invoiceGstin: clean(business.gstNumber || business.gstin, 15), updatedAt: now });
    });
    await audit(db, businessId, "booking_invoiced", req, role, { id: req.params.id, invoiceNo });
    res.json({ success: true, invoiceNo });
  }));

  return router;
}
