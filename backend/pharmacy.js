/* =========================================================
   PHARMACY API  (/api/pharmacy/:businessId)

   Every write that has to keep stock honest goes through here, inside a
   Firestore transaction, with prices and totals recomputed from the
   database rather than taken from the browser:

     POST /medicines            create or update a catalogue entry
     POST /suppliers, /customers
     POST /purchases            receive stock: creates batches, adds to stock
     POST /sales                bill a sale: FEFO batch deduction, GST, invoice number
     POST /sales/:id/void       reverse a sale and put the stock back

   Reads happen in the browser straight from Firestore (staff-level rules).

   Guards on every route: a verified Firebase token; the caller's role
   re-derived from the database; the business must be a pharmacy; writes
   are refused while the subscription is locked.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, CASHIER_MAX_DISCOUNT_PERCENT, todayIST, financialYear, invoiceNumber,
  allocateFEFO, computeBill, validateMedicine, validatePurchaseLine, toRupees, toPaise
} from "../public/js/pharmacy-core.js";

const MAX_BILL_LINES = 60;
const MAX_PURCHASE_LINES = 100;
const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error) => Object.assign(new Error(error), { status });

export function createPharmacyRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({
        restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid,
        role, source: "pharmacy-api", details, createdAt: FieldValue.serverTimestamp()
      });
    } catch (error) { console.warn("pharmacy audit log failed:", error.message); }
  }

  /* Common guard: signed in -> member of this business -> it is a pharmacy ->
     has the permission -> subscription is not locked. */
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "pharmacy") {
        return res.status(404).json({ success: false, error: "Pharmacy not found." });
      }
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This pharmacy's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("pharmacy guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };

  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("pharmacy route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  /* ---------- catalogue ---------- */
  router.post("/medicines", limiter, verifyUser, guard("pharmacy.stock"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateMedicine(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const value = checked.value;
    const id = clean(req.body.id, 60);

    if (value.barcode) {
      const same = await db.collection(col(businessId, "pharmacy_medicines")).where("barcode", "==", value.barcode).get();
      if (same.docs.some(doc => doc.id !== id)) throw fail(409, "Another medicine already uses this barcode.");
    }
    const now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "pharmacy_medicines")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Medicine not found.");
      await ref.set({ ...value, updatedAt: now }, { merge: true });          // never touches totalStock
      await audit(db, businessId, "medicine_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "pharmacy_medicines")).doc();
    await ref.set({ ...value, totalStock: 0, createdAt: now, updatedAt: now, createdBy: req.user.uid });
    await audit(db, businessId, "medicine_created", req, role, { id: ref.id, name: value.name });
    res.status(201).json({ success: true, id: ref.id });
  }));

  const party = (kind, permission, fields) => router.post(`/${kind}`, limiter, verifyUser, guard(permission), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const name = clean(req.body?.name, 100);
    if (name.length < 2) throw fail(400, "Enter the name.");
    const phone = String(req.body?.phone || "").replace(/\D/g, "").slice(-10);
    if (phone && phone.length !== 10) throw fail(400, "Enter a valid 10-digit phone number.");
    const data = { name, phone };
    for (const [field, max] of Object.entries(fields)) data[field] = clean(req.body?.[field], max);
    const id = clean(req.body?.id, 60);
    const now = FieldValue.serverTimestamp();
    const path = col(businessId, `pharmacy_${kind}`);
    if (id) {
      const ref = db.doc(`${path}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Not found.");
      await ref.set({ ...data, updatedAt: now }, { merge: true });
      return res.json({ success: true, id });
    }
    const ref = db.collection(path).doc();
    await ref.set({ ...data, createdAt: now, updatedAt: now });
    await audit(db, businessId, `${kind.slice(0, -1)}_created`, req, role, { id: ref.id, name });
    res.status(201).json({ success: true, id: ref.id });
  }));
  party("suppliers", "pharmacy.stock", { gstin: 15, address: 200 });
  party("customers", "pharmacy.sell", { address: 200 });

  /* ---------- purchases: receive stock ---------- */
  router.post("/purchases", limiter, verifyUser, guard("pharmacy.stock"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST();
    const rawLines = Array.isArray(req.body?.lines) ? req.body.lines : [];
    if (!rawLines.length) throw fail(400, "Add at least one line.");
    if (rawLines.length > MAX_PURCHASE_LINES) throw fail(400, `A purchase can have at most ${MAX_PURCHASE_LINES} lines.`);
    const lines = rawLines.map((raw, i) => {
      const checked = validatePurchaseLine(raw, today);
      if (!checked.ok) throw fail(400, `Line ${i + 1}: ${checked.errors[0]}`);
      return checked.value;
    });
    const supplierId = clean(req.body?.supplierId, 60);
    let supplierName = "";
    if (supplierId) {
      const supplier = await db.doc(`${col(businessId, "pharmacy_suppliers")}/${supplierId}`).get();
      if (!supplier.exists) throw fail(400, "Supplier not found.");
      supplierName = supplier.data().name;
    }
    const invoiceNo = clean(req.body?.invoiceNo, 40);
    const purchaseRef = db.collection(col(businessId, "pharmacy_purchases")).doc();

    await db.runTransaction(async tx => {
      // All reads first.
      const medicines = new Map();
      for (const line of lines) {
        if (medicines.has(line.medicineId)) continue;
        const snap = await tx.get(db.doc(`${col(businessId, "pharmacy_medicines")}/${line.medicineId}`));
        if (!snap.exists || snap.data().active === false) throw fail(400, "A medicine on this purchase does not exist or is inactive.");
        medicines.set(line.medicineId, { ref: snap.ref, data: snap.data() });
      }
      const added = new Map();
      const now = FieldValue.serverTimestamp();
      let total = 0;
      for (const line of lines) {
        const batchRef = db.collection(col(businessId, "pharmacy_batches")).doc();
        tx.set(batchRef, { medicineId: line.medicineId, batchNo: line.batchNo, expiry: line.expiry, qty: line.qty, initialQty: line.qty,
          purchasePrice: line.purchasePrice, mrp: line.mrp, supplierId, purchaseId: purchaseRef.id, receivedAt: now });
        added.set(line.medicineId, (added.get(line.medicineId) || 0) + line.qty);
        total += toPaise(line.purchasePrice) * line.qty;
        // A newer MRP on the batch updates the catalogue price, so billing follows the stock on the shelf.
      }
      for (const [id, qty] of added) {
        const med = medicines.get(id);
        tx.update(med.ref, { totalStock: Number(med.data.totalStock || 0) + qty, updatedAt: now });
      }
      tx.set(purchaseRef, {
        supplierId, supplierName, invoiceNo, date: clean(req.body?.date, 10) || today,
        lines: lines.map(l => ({ ...l, medicineName: medicines.get(l.medicineId).data.name })),
        total: toRupees(total), createdBy: req.user.uid, createdAt: now
      });
    });
    await audit(db, businessId, "purchase_received", req, role, { id: purchaseRef.id, lines: lines.length });
    res.status(201).json({ success: true, id: purchaseRef.id });
  }));

  /* ---------- sales ---------- */
  router.post("/sales", limiter, verifyUser, guard("pharmacy.sell"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST();
    const body = req.body || {};

    // Merge repeated medicines into one line.
    const wanted = new Map();
    for (const raw of Array.isArray(body.lines) ? body.lines : []) {
      const id = clean(raw?.medicineId, 60);
      const qty = Number(raw?.qty);
      if (!id || !Number.isInteger(qty) || qty < 1 || qty > 10000) throw fail(400, "Every line needs a medicine and a whole quantity of at least 1.");
      const discountPercent = Number(raw?.discountPercent || 0);
      const prior = wanted.get(id);
      wanted.set(id, { medicineId: id, qty: (prior?.qty || 0) + qty, discountPercent: Math.max(prior?.discountPercent || 0, discountPercent) });
    }
    if (!wanted.size) throw fail(400, "Add at least one medicine to the bill.");
    if (wanted.size > MAX_BILL_LINES) throw fail(400, `A bill can have at most ${MAX_BILL_LINES} lines.`);

    const billDiscountPercent = Number(body.billDiscountPercent || 0);
    const allPercents = [billDiscountPercent, ...[...wanted.values()].map(l => l.discountPercent)];
    if (allPercents.some(p => !Number.isFinite(p) || p < 0 || p > 100)) throw fail(400, "Discount must be between 0 and 100%.");
    // Cashiers may give a small discount; more needs a manager or owner.
    if (role === "cashier" && allPercents.some(p => p > CASHIER_MAX_DISCOUNT_PERCENT)) {
      throw fail(403, `Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
    }

    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.includes(mode)) throw fail(400, "Choose a valid payment mode.");
    const customerPhone = String(body.customer?.phone || "").replace(/\D/g, "").slice(-10);
    const customer = { name: clean(body.customer?.name, 100), phone: customerPhone };
    if (customerPhone && customerPhone.length !== 10) throw fail(400, "Enter a valid 10-digit customer phone number.");
    if (mode === "credit" && !(customer.name && customerPhone)) throw fail(400, "A credit sale needs the customer's name and phone number.");
    const prescription = { patientName: clean(body.prescription?.patientName, 100), doctorName: clean(body.prescription?.doctorName, 100), registrationNo: clean(body.prescription?.registrationNo, 40) };

    const saleRef = db.collection(col(businessId, "pharmacy_sales")).doc();
    const fy = financialYear(today);
    const counterRef = db.doc(`${col(businessId, "counters")}/pharmacy-invoice-${fy}`);
    const prefix = (clean(business.pharmacyInvoicePrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "")) || "PH";
    let sale;

    await db.runTransaction(async tx => {
      const counterSnap = await tx.get(counterRef);
      const sequence = Number(counterSnap.exists ? counterSnap.data().next : 1) || 1;

      const priced = [], medicineWrites = [], batchWrites = [];
      let needsRx = false;
      for (const want of wanted.values()) {
        const medSnap = await tx.get(db.doc(`${col(businessId, "pharmacy_medicines")}/${want.medicineId}`));
        if (!medSnap.exists || medSnap.data().active === false) throw fail(400, "A medicine on this bill does not exist or is inactive.");
        const med = medSnap.data();
        const batchSnap = await tx.get(db.collection(col(businessId, "pharmacy_batches")).where("medicineId", "==", want.medicineId));
        const batches = batchSnap.docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));
        const { allocations, shortfall } = allocateFEFO(batches, want.qty, today);
        if (shortfall > 0) throw fail(409, `Not enough unexpired stock of ${med.name}. Available: ${want.qty - shortfall}.`);
        if (med.rxRequired) needsRx = true;
        for (const a of allocations) batchWrites.push({ ref: batches.find(b => b.id === a.batchId).ref, remaining: Number(batches.find(b => b.id === a.batchId).qty) - a.qty });
        medicineWrites.push({ ref: medSnap.ref, totalStock: Number(med.totalStock || 0) - want.qty });
        priced.push({ medicineId: want.medicineId, name: med.name, hsn: med.hsn || "", schedule: med.schedule || "OTC", mrp: Number(med.mrp), gstPercent: Number(med.gstPercent), qty: want.qty, discountPercent: want.discountPercent, allocations });
      }
      if (needsRx && !(prescription.patientName && prescription.doctorName)) {
        throw fail(400, "A prescription medicine is on this bill. Enter the patient's and doctor's names.");
      }

      const bill = computeBill(priced, { billDiscountPercent });
      const cost = priced.reduce((sum, line) => sum + line.allocations.reduce((s, a) => s + toPaise(a.purchasePrice) * a.qty, 0), 0);
      const now = FieldValue.serverTimestamp();
      for (const w of batchWrites) tx.update(w.ref, { qty: w.remaining, updatedAt: now });
      for (const w of medicineWrites) tx.update(w.ref, { totalStock: w.totalStock, updatedAt: now });
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      sale = {
        invoiceNo: invoiceNumber(prefix, fy, sequence), date: today, status: "paid",
        lines: bill.lines.map(l => ({ medicineId: l.medicineId, name: l.name, hsn: l.hsn, schedule: l.schedule, qty: l.qty, mrp: l.mrp, gstPercent: l.gstPercent, discountPercent: l.discountPercent, gross: l.gross, discount: l.discount, net: l.net, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst, batches: l.allocations })),
        totals: bill.totals, billDiscountPercent, costTotal: toRupees(cost),
        customer, prescription: needsRx ? prescription : null,
        payment: { mode, amount: bill.totals.total, status: mode === "credit" ? "due" : "received" },
        gstin: clean(business.gstNumber || business.gstin, 15), drugLicence: clean(business.drugLicenceNo, 60),
        pharmacyName: business.restaurantName || business.name || "", createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(saleRef, sale);
    });
    await audit(db, businessId, "sale_created", req, role, { id: saleRef.id, invoiceNo: sale.invoiceNo, total: sale.totals.total });
    res.status(201).json({ success: true, id: saleRef.id, sale: { ...sale, createdAt: undefined } });
  }));

  router.post("/sales/:saleId/void", limiter, verifyUser, guard("pharmacy.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for voiding this bill.");
    const saleRef = db.doc(`${col(businessId, "pharmacy_sales")}/${clean(req.params.saleId, 60)}`);
    await db.runTransaction(async tx => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists) throw fail(404, "Bill not found.");
      const sale = saleSnap.data();
      if (sale.status === "void") throw fail(409, "This bill is already void.");
      const restoreByBatch = new Map(), restoreByMedicine = new Map();
      for (const line of sale.lines || []) {
        restoreByMedicine.set(line.medicineId, (restoreByMedicine.get(line.medicineId) || 0) + line.qty);
        for (const b of line.batches || []) restoreByBatch.set(b.batchId, (restoreByBatch.get(b.batchId) || 0) + b.qty);
      }
      const batchDocs = [], medicineDocs = [];
      for (const [id, qty] of restoreByBatch) { const snap = await tx.get(db.doc(`${col(businessId, "pharmacy_batches")}/${id}`)); if (snap.exists) batchDocs.push({ ref: snap.ref, qty: Number(snap.data().qty || 0) + qty }); }
      for (const [id, qty] of restoreByMedicine) { const snap = await tx.get(db.doc(`${col(businessId, "pharmacy_medicines")}/${id}`)); if (snap.exists) medicineDocs.push({ ref: snap.ref, stock: Number(snap.data().totalStock || 0) + qty }); }
      const now = FieldValue.serverTimestamp();
      batchDocs.forEach(b => tx.update(b.ref, { qty: b.qty, updatedAt: now }));
      medicineDocs.forEach(m => tx.update(m.ref, { totalStock: m.stock, updatedAt: now }));
      tx.update(saleRef, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now });
    });
    await audit(db, businessId, "sale_voided", req, role, { id: req.params.saleId, reason });
    res.json({ success: true });
  }));

  return router;
}
