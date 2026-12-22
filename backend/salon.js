/* =========================================================
   SALON API  (/api/salon/:businessId)

     POST /services, /stylists, /settings      catalogue and opening hours (manager+)
     POST /appointments                        book (conflict-checked per stylist)
     POST /appointments/:id/reschedule
     POST /appointments/:id/cancel | /no-show
     POST /checkout                            bill an appointment or a walk-in
     POST /sales/:id/void

   Double booking is prevented in a transaction that also reads and writes a
   per-stylist-per-day lock document, so two receptionists booking the same
   slot at the same moment cannot both succeed. Prices, GST, commission and
   totals are computed here from the database, never taken from the browser.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, CASHIER_MAX_DISCOUNT_PERCENT, todayIST, financialYear, invoiceNumber, computeBill, toRupees, toPaise,
  validateService, validateStylist, validateHours, validateCustomer, parseTime, formatTime, isDate, nowMinutesIST, findConflict,
  bookingSpan, commissionFor, DEFAULT_OPEN, DEFAULT_CLOSE
} from "../public/js/salon-core.js";

const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error) => Object.assign(new Error(error), { status });
const MAX_CHECKOUT_LINES = 30;

export function createSalonRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, source: "salon-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("salon audit log failed:", error.message); }
  }
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "salon") return res.status(404).json({ success: false, error: "Salon not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This salon's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("salon guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("salon route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  async function hoursFor(db, businessId) {
    const snap = await db.doc(`${col(businessId, "salon_config")}/main`).get();
    const d = snap.exists ? snap.data() : {};
    return { open: d.open || DEFAULT_OPEN, close: d.close || DEFAULT_CLOSE };
  }

  /* ---------- catalogue ---------- */
  const catalogue = (kind, validate, collectionName) => router.post(`/${kind}`, limiter, verifyUser, guard("salon.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validate(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60);
    const now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, collectionName)}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });
      await audit(db, businessId, `${kind.slice(0, -1)}_updated`, req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, collectionName)).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, `${kind.slice(0, -1)}_created`, req, role, { id: ref.id, name: checked.value.name });
    res.status(201).json({ success: true, id: ref.id });
  }));
  catalogue("services", validateService, "salon_services");
  catalogue("stylists", validateStylist, "salon_stylists");

  router.post("/settings", limiter, verifyUser, guard("salon.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateHours(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    await db.doc(`${col(businessId, "salon_config")}/main`).set({ ...checked.value, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, businessId, "hours_updated", req, role, checked.value);
    res.json({ success: true });
  }));

  /* ---------- appointments ---------- */
  const lockRef = (db, businessId, stylistId, date) => db.doc(`${col(businessId, "salon_locks")}/${stylistId}_${date}`);

  /* Shared by book and reschedule. Reads everything first, writes last. */
  async function placeAppointment({ req, tx, db, businessId, appointmentId, stylistId, date, start, services, hours }) {
    const startMin = parseTime(start);
    if (startMin === null) throw fail(400, "Enter the start time as HH:MM.");
    if (!isDate(date)) throw fail(400, "Enter a valid date.");
    const today = todayIST();
    if (date < today) throw fail(400, "That date has already passed.");
    const { duration, endMin } = bookingSpan(startMin, services);
    if (startMin < parseTime(hours.open) || endMin > parseTime(hours.close)) throw fail(409, `The salon is open ${hours.open}-${hours.close}; this booking would run ${start}-${formatTime(endMin)}.`);
    if (date === today && endMin <= nowMinutesIST()) throw fail(409, "That time has already passed today.");

    const stylistSnap = await tx.get(db.doc(`${col(businessId, "salon_stylists")}/${stylistId}`));
    if (!stylistSnap.exists || stylistSnap.data().active === false) throw fail(400, "Choose an available stylist.");
    const lock = lockRef(db, businessId, stylistId, date);
    const lockSnap = await tx.get(lock);
    const daySnap = await tx.get(db.collection(col(businessId, "salon_appointments")).where("stylistId", "==", stylistId).where("date", "==", date));
    const existing = daySnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const clash = findConflict(existing, startMin, endMin, appointmentId);
    if (clash) throw fail(409, `${stylistSnap.data().name} is already booked ${clash.start}-${clash.end}.`);
    return { stylist: stylistSnap.data(), lock, lockCount: Number(lockSnap.exists ? lockSnap.data().n : 0) + 1, startMin, endMin, duration };
  }

  async function loadServices(tx, db, businessId, ids) {
    const unique = [...new Set(ids)];
    if (!unique.length) throw fail(400, "Choose at least one service.");
    if (unique.length > 10) throw fail(400, "A booking can have at most 10 services.");
    const out = [];
    for (const id of unique) {
      const snap = await tx.get(db.doc(`${col(businessId, "salon_services")}/${id}`));
      if (!snap.exists || snap.data().active === false) throw fail(400, "A chosen service does not exist or is switched off.");
      out.push({ id, ...snap.data() });
    }
    return out;
  }

  router.post("/appointments", limiter, verifyUser, guard("salon.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const customer = validateCustomer(req.body?.customer, { requirePhone: true });
    if (!customer.ok) throw fail(400, customer.errors[0]);
    const hours = await hoursFor(db, businessId);
    const ref = db.collection(col(businessId, "salon_appointments")).doc();
    const stylistId = clean(req.body?.stylistId, 60), date = clean(req.body?.date, 10), start = clean(req.body?.start, 5);
    await db.runTransaction(async tx => {
      const services = await loadServices(tx, db, businessId, (Array.isArray(req.body?.serviceIds) ? req.body.serviceIds : []).map(x => clean(x, 60)));
      const placed = await placeAppointment({ req, tx, db, businessId, appointmentId: "", stylistId, date, start, services, hours });
      const now = FieldValue.serverTimestamp();
      tx.set(placed.lock, { n: placed.lockCount, updatedAt: now });
      tx.set(ref, {
        customer: customer.value, stylistId, stylistName: placed.stylist.name, date, start, end: formatTime(placed.endMin), startMin: placed.startMin, endMin: placed.endMin,
        durationMin: placed.duration, serviceIds: services.map(s => s.id), services: services.map(s => ({ id: s.id, name: s.name, durationMin: s.durationMin, price: s.price })),
        notes: clean(req.body?.notes, 300), status: "booked", createdBy: req.user.uid, createdAt: now
      });
    });
    await audit(db, businessId, "appointment_booked", req, role, { id: ref.id, stylistId, date, start });
    res.status(201).json({ success: true, id: ref.id });
  }));

  router.post("/appointments/:id/reschedule", limiter, verifyUser, guard("salon.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const ref = db.doc(`${col(businessId, "salon_appointments")}/${clean(req.params.id, 60)}`);
    const hours = await hoursFor(db, businessId);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Appointment not found.");
      const appt = snap.data();
      if (appt.status !== "booked") throw fail(409, `A ${appt.status} appointment cannot be moved.`);
      const stylistId = clean(req.body?.stylistId, 60) || appt.stylistId, date = clean(req.body?.date, 10) || appt.date, start = clean(req.body?.start, 5) || appt.start;
      const services = await loadServices(tx, db, businessId, appt.serviceIds);
      const placed = await placeAppointment({ req, tx, db, businessId, appointmentId: ref.id, stylistId, date, start, services, hours });
      const now = FieldValue.serverTimestamp();
      tx.set(placed.lock, { n: placed.lockCount, updatedAt: now });
      tx.update(ref, { stylistId, stylistName: placed.stylist.name, date, start, end: formatTime(placed.endMin), startMin: placed.startMin, endMin: placed.endMin, durationMin: placed.duration, rescheduledAt: now });
    });
    await audit(db, businessId, "appointment_rescheduled", req, role, { id: ref.id });
    res.json({ success: true });
  }));

  const closeOut = (action, status) => router.post(`/appointments/:id/${action}`, limiter, verifyUser, guard("salon.book"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const ref = db.doc(`${col(businessId, "salon_appointments")}/${clean(req.params.id, 60)}`);
    const reason = clean(req.body?.reason, 200);
    if (status === "cancelled" && reason.length < 3) throw fail(400, "Enter the reason for cancelling.");
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Appointment not found.");
      if (snap.data().status !== "booked") throw fail(409, `This appointment is already ${snap.data().status}.`);
      tx.update(ref, { status, closeReason: reason, closedBy: req.user.uid, closedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, `appointment_${status}`, req, role, { id: ref.id, reason });
    res.json({ success: true });
  }));
  closeOut("cancel", "cancelled");
  closeOut("no-show", "no_show");

  /* ---------- checkout ---------- */
  router.post("/checkout", limiter, verifyUser, guard("salon.sell"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const appointmentId = clean(body.appointmentId, 60);
    const billDiscountPercent = Number(body.billDiscountPercent || 0);
    if (!Number.isFinite(billDiscountPercent) || billDiscountPercent < 0 || billDiscountPercent > 100) throw fail(400, "Discount must be between 0 and 100%.");
    if (role === "cashier" && billDiscountPercent > CASHIER_MAX_DISCOUNT_PERCENT) throw fail(403, `Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.includes(mode)) throw fail(400, "Choose a valid payment mode.");
    const customerCheck = validateCustomer(body.customer, { requirePhone: mode === "credit" });
    if (!customerCheck.ok) throw fail(400, customerCheck.errors[0]);

    const saleRef = db.collection(col(businessId, "salon_sales")).doc();
    const fy = financialYear(today);
    const counterRef = db.doc(`${col(businessId, "counters")}/salon-invoice-${fy}`);
    const prefix = clean(business.salonInvoicePrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "SL";
    let sale;
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      let appt = null, apptRef = null;
      if (appointmentId) {
        apptRef = db.doc(`${col(businessId, "salon_appointments")}/${appointmentId}`);
        const snap = await tx.get(apptRef);
        if (!snap.exists) throw fail(404, "Appointment not found.");
        appt = snap.data();
        if (appt.status !== "booked") throw fail(409, `This appointment is already ${appt.status}.`);
      }
      // Lines: from the request, or by default the appointment's own services.
      let wanted = Array.isArray(body.lines) ? body.lines : [];
      if (!wanted.length && appt) wanted = appt.serviceIds.map(serviceId => ({ serviceId, stylistId: appt.stylistId }));
      if (!wanted.length) throw fail(400, "Add at least one service to the bill.");
      if (wanted.length > MAX_CHECKOUT_LINES) throw fail(400, `A bill can have at most ${MAX_CHECKOUT_LINES} lines.`);

      const services = new Map(), stylists = new Map();
      const priced = [];
      for (const raw of wanted) {
        const serviceId = clean(raw?.serviceId, 60), stylistId = clean(raw?.stylistId, 60) || appt?.stylistId || "";
        const qty = raw?.qty === undefined ? 1 : Number(raw.qty);
        const discountPercent = Number(raw?.discountPercent || 0);
        if (!Number.isInteger(qty) || qty < 1 || qty > 10) throw fail(400, "Quantity must be a whole number from 1 to 10.");
        if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Discount must be between 0 and 100%.");
        if (role === "cashier" && discountPercent > CASHIER_MAX_DISCOUNT_PERCENT) throw fail(403, `Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
        if (!stylistId) throw fail(400, "Choose the stylist for each service.");
        if (!services.has(serviceId)) { const s = await tx.get(db.doc(`${col(businessId, "salon_services")}/${serviceId}`)); services.set(serviceId, s.exists ? s.data() : null); }
        if (!stylists.has(stylistId)) { const s = await tx.get(db.doc(`${col(businessId, "salon_stylists")}/${stylistId}`)); stylists.set(stylistId, s.exists ? s.data() : null); }
        const service = services.get(serviceId), stylist = stylists.get(stylistId);
        if (!service || service.active === false) throw fail(400, "A service on this bill does not exist or is switched off.");
        if (!stylist) throw fail(400, "A stylist on this bill does not exist.");
        priced.push({ serviceId, name: service.name, hsn: service.hsn || "", stylistId, stylistName: stylist.name, commissionPercent: Number(stylist.commissionPercent || 0), mrp: Number(service.price), gstPercent: Number(service.gstPercent), qty, discountPercent });
      }
      const bill = computeBill(priced, { billDiscountPercent });
      const now = FieldValue.serverTimestamp();
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      const lines = bill.lines.map(l => ({ serviceId: l.serviceId, name: l.name, hsn: l.hsn, stylistId: l.stylistId, stylistName: l.stylistName, qty: l.qty, price: l.mrp, gstPercent: l.gstPercent, discountPercent: l.discountPercent, gross: l.gross, discount: l.discount, net: l.net, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst, commissionPercent: l.commissionPercent, commission: commissionFor(l.taxable, l.commissionPercent) }));
      sale = {
        invoiceNo: invoiceNumber(prefix, fy, sequence), date: today, status: "paid", appointmentId, lines, totals: bill.totals, billDiscountPercent,
        commissionTotal: toRupees(lines.reduce((n, l) => n + toPaise(l.commission), 0)),
        customer: customerCheck.value.name || customerCheck.value.phone ? customerCheck.value : (appt?.customer || customerCheck.value),
        payment: { mode, amount: bill.totals.total, status: mode === "credit" ? "due" : "received" },
        gstin: clean(business.gstNumber || business.gstin, 15), salonName: business.restaurantName || business.name || "",
        createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(saleRef, sale);
      if (apptRef) tx.update(apptRef, { status: "completed", saleId: saleRef.id, completedAt: now });
    });
    await audit(db, businessId, "sale_created", req, role, { id: saleRef.id, invoiceNo: sale.invoiceNo, total: sale.totals.total });
    res.status(201).json({ success: true, id: saleRef.id, sale: { ...sale, createdAt: undefined } });
  }));

  router.post("/sales/:saleId/void", limiter, verifyUser, guard("salon.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for voiding this bill.");
    const saleRef = db.doc(`${col(businessId, "salon_sales")}/${clean(req.params.saleId, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(saleRef);
      if (!snap.exists) throw fail(404, "Bill not found.");
      const sale = snap.data();
      if (sale.status === "void") throw fail(409, "This bill is already void.");
      let apptRef = null;
      if (sale.appointmentId) { apptRef = db.doc(`${col(businessId, "salon_appointments")}/${sale.appointmentId}`); if (!(await tx.get(apptRef)).exists) apptRef = null; }
      const now = FieldValue.serverTimestamp();
      tx.update(saleRef, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now });
      if (apptRef) tx.update(apptRef, { status: "booked", saleId: "" });         // the visit is billable again
    });
    await audit(db, businessId, "sale_voided", req, role, { id: req.params.saleId, reason });
    res.json({ success: true });
  }));

  return router;
}
