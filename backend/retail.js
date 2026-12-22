/* =========================================================
   RETAIL API  (/api/retail/:businessId)

     POST /products              create / update a product and its variants
     POST /suppliers
     POST /purchases             receive stock (raises variant stock)
     POST /adjustments           count correction, with a reason
     POST /sales                 bill a sale: server-side pricing, stock check, invoice number
     POST /sales/:id/void        reverse a sale (only if nothing was returned)
     POST /sales/:id/return      customer return / exchange credit: restock + credit note

   Same guards as the pharmacy API: signed in -> member -> business is a
   retail store -> permission -> subscription not locked. Reads happen in the
   browser straight from Firestore (staff-level rules).
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, CASHIER_MAX_DISCOUNT_PERCENT, todayIST, financialYear, invoiceNumber, computeBill, toPaise, toRupees,
  validateProduct, validatePurchaseLine, variantLabel, findVariant, refundForLine, returnableQty, withinReturnWindow, RETURN_WINDOW_DAYS
} from "../public/js/retail-core.js";

const MAX_BILL_LINES = 60;
const MAX_PURCHASE_LINES = 100;
const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error) => Object.assign(new Error(error), { status });

export function createRetailRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({
        restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid,
        role, source: "retail-api", details, createdAt: FieldValue.serverTimestamp()
      });
    } catch (error) { console.warn("retail audit log failed:", error.message); }
  }

  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "retail") {
        return res.status(404).json({ success: false, error: "Store not found." });
      }
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This store's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("retail guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("retail route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  /* Reads each product once inside a transaction. */
  const loader = (tx, db, businessId) => {
    const cache = new Map();
    const load = async id => {
      if (!cache.has(id)) {
        const snap = await tx.get(db.doc(`${col(businessId, "retail_products")}/${id}`));
        cache.set(id, snap.exists ? { ref: snap.ref, data: snap.data() } : null);
      }
      return cache.get(id);
    };
    load.flush = now => {
      for (const entry of cache.values()) {
        if (!entry?.dirty) continue;
        tx.update(entry.ref, { variants: entry.data.variants, totalStock: entry.data.variants.reduce((n, v) => n + Number(v.stock || 0), 0), updatedAt: now });
        entry.dirty = false;
      }
    };
    return load;
  };

  /* ---------- catalogue ---------- */
  router.post("/products", limiter, verifyUser, guard("retail.stock"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateProduct(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const value = checked.value;
    const id = clean(req.body.id, 60);
    const now = FieldValue.serverTimestamp();
    const products = db.collection(col(businessId, "retail_products"));

    // SKUs and barcodes are unique across the whole store.
    for (const v of value.variants) {
      for (const [field, key] of [["skus", v.sku], ["barcodes", v.barcode]]) {
        if (!key) continue;
        const same = await products.where(field, "array-contains", key).get();
        if (same.docs.some(doc => doc.id !== id)) throw fail(409, `${field === "skus" ? "SKU" : "Barcode"} ${key} is already used by another product.`);
      }
    }
    const index = { skus: value.variants.map(v => v.sku), barcodes: value.variants.map(v => v.barcode).filter(Boolean) };

    if (id) {
      const ref = db.doc(`${col(businessId, "retail_products")}/${id}`);
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw fail(404, "Product not found.");
        const stockBySku = new Map((snap.data().variants || []).map(v => [v.sku, Number(v.stock || 0)]));
        for (const [sku, stock] of stockBySku) {
          if (stock > 0 && !value.variants.some(v => v.sku === sku)) throw fail(409, `Variant ${sku} still has ${stock} in stock. Adjust it to zero before removing it.`);
        }
        const variants = value.variants.map(v => ({ ...v, stock: stockBySku.get(v.sku) || 0 }));   // stock is never taken from the request
        tx.update(ref, { ...value, ...index, variants, totalStock: variants.reduce((n, v) => n + v.stock, 0), updatedAt: now });
      });
      await audit(db, businessId, "product_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = products.doc();
    await ref.set({ ...value, ...index, variants: value.variants.map(v => ({ ...v, stock: 0 })), totalStock: 0, createdAt: now, updatedAt: now, createdBy: req.user.uid });
    await audit(db, businessId, "product_created", req, role, { id: ref.id, name: value.name });
    res.status(201).json({ success: true, id: ref.id });
  }));

  router.post("/suppliers", limiter, verifyUser, guard("retail.stock"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const name = clean(req.body?.name, 100);
    if (name.length < 2) throw fail(400, "Enter the supplier name.");
    const phone = String(req.body?.phone || "").replace(/\D/g, "").slice(-10);
    if (phone && phone.length !== 10) throw fail(400, "Enter a valid 10-digit phone number.");
    const ref = db.collection(col(businessId, "retail_suppliers")).doc();
    await ref.set({ name, phone, gstin: clean(req.body?.gstin, 15), createdAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "supplier_created", req, role, { id: ref.id, name });
    res.status(201).json({ success: true, id: ref.id });
  }));

  /* ---------- stock in ---------- */
  router.post("/purchases", limiter, verifyUser, guard("retail.stock"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const raw = Array.isArray(req.body?.lines) ? req.body.lines : [];
    if (!raw.length) throw fail(400, "Add at least one line.");
    if (raw.length > MAX_PURCHASE_LINES) throw fail(400, `A purchase can have at most ${MAX_PURCHASE_LINES} lines.`);
    const lines = raw.map((l, i) => { const c = validatePurchaseLine(l); if (!c.ok) throw fail(400, `Line ${i + 1}: ${c.errors[0]}`); return c.value; });
    const supplierId = clean(req.body?.supplierId, 60);
    let supplierName = "";
    if (supplierId) {
      const s = await db.doc(`${col(businessId, "retail_suppliers")}/${supplierId}`).get();
      if (!s.exists) throw fail(400, "Supplier not found.");
      supplierName = s.data().name;
    }
    const purchaseRef = db.collection(col(businessId, "retail_purchases")).doc();
    let total = 0;
    await db.runTransaction(async tx => {
      const load = loader(tx, db, businessId);
      const detailed = [];
      for (const line of lines) {
        const entry = await load(line.productId);
        const variant = entry && findVariant(entry.data, line.sku);
        if (!variant) throw fail(400, `Unknown product or variant (${line.sku}).`);
        detailed.push({ ...line, name: variantLabel(entry.data, variant), entry, variant });
      }
      const now = FieldValue.serverTimestamp();
      total = 0;
      for (const d of detailed) {
        d.variant.stock = Number(d.variant.stock || 0) + d.qty;
        if (d.cost > 0) d.variant.cost = d.cost;                     // latest cost
        d.entry.dirty = true;
        total += toPaise(d.cost) * d.qty;
      }
      load.flush(now);
      tx.set(purchaseRef, {
        supplierId, supplierName, invoiceNo: clean(req.body?.invoiceNo, 40), date: todayIST(),
        lines: detailed.map(d => ({ productId: d.productId, sku: d.sku, name: d.name, qty: d.qty, cost: d.cost })),
        total: toRupees(total), createdBy: req.user.uid, createdAt: now
      });
    });
    await audit(db, businessId, "purchase_received", req, role, { id: purchaseRef.id, lines: lines.length });
    res.status(201).json({ success: true, id: purchaseRef.id });
  }));

  router.post("/adjustments", limiter, verifyUser, guard("retail.stock"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const productId = clean(req.body?.productId, 60), sku = clean(req.body?.sku, 40).toUpperCase();
    const delta = Number(req.body?.delta);
    const reason = clean(req.body?.reason, 200);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100000) throw fail(400, "Enter a whole number to add or remove (not zero).");
    if (reason.length < 3) throw fail(400, "Enter the reason for this stock correction.");
    await db.runTransaction(async tx => {
      const load = loader(tx, db, businessId);
      const entry = await load(productId);
      const variant = entry && findVariant(entry.data, sku);
      if (!variant) throw fail(404, "Product or variant not found.");
      const next = Number(variant.stock || 0) + delta;
      if (next < 0) throw fail(409, `Only ${variant.stock} in stock; cannot remove ${-delta}.`);
      variant.stock = next; entry.dirty = true;
      load.flush(FieldValue.serverTimestamp());
    });
    await audit(db, businessId, "stock_adjusted", req, role, { productId, sku, delta, reason });
    res.json({ success: true });
  }));

  /* ---------- sales ---------- */
  router.post("/sales", limiter, verifyUser, guard("retail.sell"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST();
    const body = req.body || {};
    const wanted = new Map();
    for (const raw of Array.isArray(body.lines) ? body.lines : []) {
      const productId = clean(raw?.productId, 60), sku = clean(raw?.sku, 40).toUpperCase(), qty = Number(raw?.qty);
      if (!productId || !sku || !Number.isInteger(qty) || qty < 1 || qty > 10000) throw fail(400, "Every line needs a product, a size/colour and a whole quantity of at least 1.");
      const key = `${productId}|${sku}`;
      const prior = wanted.get(key);
      wanted.set(key, { productId, sku, qty: (prior?.qty || 0) + qty, discountPercent: Math.max(prior?.discountPercent || 0, Number(raw?.discountPercent || 0)) });
    }
    if (!wanted.size) throw fail(400, "Add at least one item to the bill.");
    if (wanted.size > MAX_BILL_LINES) throw fail(400, `A bill can have at most ${MAX_BILL_LINES} lines.`);
    const billDiscountPercent = Number(body.billDiscountPercent || 0);
    const percents = [billDiscountPercent, ...[...wanted.values()].map(l => l.discountPercent)];
    if (percents.some(p => !Number.isFinite(p) || p < 0 || p > 100)) throw fail(400, "Discount must be between 0 and 100%.");
    if (role === "cashier" && percents.some(p => p > CASHIER_MAX_DISCOUNT_PERCENT)) throw fail(403, `Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);

    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.includes(mode)) throw fail(400, "Choose a valid payment mode.");
    const phone = String(body.customer?.phone || "").replace(/\D/g, "").slice(-10);
    if (phone && phone.length !== 10) throw fail(400, "Enter a valid 10-digit customer phone number.");
    const customer = { name: clean(body.customer?.name, 100), phone };
    if (mode === "credit" && !(customer.name && phone)) throw fail(400, "A credit sale needs the customer's name and phone number.");

    const saleRef = db.collection(col(businessId, "retail_sales")).doc();
    const fy = financialYear(today);
    const counterRef = db.doc(`${col(businessId, "counters")}/retail-invoice-${fy}`);
    const prefix = clean(business.retailInvoicePrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "RT";
    let sale;
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      const load = loader(tx, db, businessId);
      const priced = [];
      for (const want of wanted.values()) {
        const entry = await load(want.productId);
        if (!entry || entry.data.active === false) throw fail(400, "An item on this bill does not exist or is inactive.");
        const variant = findVariant(entry.data, want.sku);
        if (!variant) throw fail(400, `Unknown size/colour ${want.sku}.`);
        if (Number(variant.stock || 0) < want.qty) throw fail(409, `Not enough stock of ${variantLabel(entry.data, variant)}. Available: ${Number(variant.stock || 0)}.`);
        variant.stock = Number(variant.stock) - want.qty; entry.dirty = true;
        priced.push({ productId: want.productId, sku: want.sku, name: variantLabel(entry.data, variant), hsn: entry.data.hsn || "", mrp: Number(variant.price), gstPercent: Number(entry.data.gstPercent), qty: want.qty, discountPercent: want.discountPercent, cost: Number(variant.cost || 0) });
      }
      const bill = computeBill(priced, { billDiscountPercent });
      const now = FieldValue.serverTimestamp();
      load.flush(now);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      const costTotal = priced.reduce((n, l) => n + toPaise(l.cost) * l.qty, 0);
      sale = {
        invoiceNo: invoiceNumber(prefix, fy, sequence), date: today, status: "paid",
        lines: bill.lines.map(l => ({ productId: l.productId, sku: l.sku, name: l.name, hsn: l.hsn, qty: l.qty, price: l.mrp, gstPercent: l.gstPercent, discountPercent: l.discountPercent, gross: l.gross, discount: l.discount, net: l.net, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst, cost: l.cost, returnedQty: 0 })),
        totals: bill.totals, billDiscountPercent, costTotal: toRupees(costTotal), returnedTotal: 0, customer,
        payment: { mode, amount: bill.totals.total, status: mode === "credit" ? "due" : "received" },
        gstin: clean(business.gstNumber || business.gstin, 15), storeName: business.restaurantName || business.name || "",
        createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(saleRef, sale);
    });
    await audit(db, businessId, "sale_created", req, role, { id: saleRef.id, invoiceNo: sale.invoiceNo, total: sale.totals.total });
    res.status(201).json({ success: true, id: saleRef.id, sale: { ...sale, createdAt: undefined } });
  }));

  router.post("/sales/:saleId/void", limiter, verifyUser, guard("retail.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for voiding this bill.");
    const saleRef = db.doc(`${col(businessId, "retail_sales")}/${clean(req.params.saleId, 60)}`);
    await db.runTransaction(async tx => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists) throw fail(404, "Bill not found.");
      const sale = saleSnap.data();
      if (sale.status === "void") throw fail(409, "This bill is already void.");
      if ((sale.lines || []).some(l => Number(l.returnedQty || 0) > 0)) throw fail(409, "Items on this bill were already returned, so it cannot be voided.");
      const load = loader(tx, db, businessId);
      for (const line of sale.lines || []) {
        const entry = await load(line.productId);
        const variant = entry && findVariant(entry.data, line.sku);
        if (variant) { variant.stock = Number(variant.stock || 0) + line.qty; entry.dirty = true; }
      }
      const now = FieldValue.serverTimestamp();
      load.flush(now);
      tx.update(saleRef, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now });
    });
    await audit(db, businessId, "sale_voided", req, role, { id: req.params.saleId, reason });
    res.json({ success: true });
  }));

  /* ---------- returns ---------- */
  router.post("/sales/:saleId/return", limiter, verifyUser, guard("retail.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST();
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for the return.");
    const asked = new Map();
    for (const raw of Array.isArray(req.body?.lines) ? req.body.lines : []) {
      const sku = clean(raw?.sku, 40).toUpperCase(), qty = Number(raw?.qty);
      if (!sku || !Number.isInteger(qty) || qty < 1) throw fail(400, "Every returned item needs a size/colour and a whole quantity of at least 1.");
      asked.set(sku, (asked.get(sku) || 0) + qty);
    }
    if (!asked.size) throw fail(400, "Choose the items being returned.");
    const restock = req.body?.restock !== false;                     // damaged goods can be returned without going back on the shelf
    const saleRef = db.doc(`${col(businessId, "retail_sales")}/${clean(req.params.saleId, 60)}`);
    const returnRef = db.collection(col(businessId, "retail_returns")).doc();
    const fy = financialYear(today);
    const counterRef = db.doc(`${col(businessId, "counters")}/retail-credit-note-${fy}`);
    let record;
    await db.runTransaction(async tx => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists) throw fail(404, "Bill not found.");
      const sale = saleSnap.data();
      if (sale.status === "void") throw fail(409, "This bill is void.");
      if (!withinReturnWindow(sale.date, today)) throw fail(409, `Returns are accepted within ${RETURN_WINDOW_DAYS} days of the sale.`);
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      const load = loader(tx, db, businessId);
      const lines = sale.lines.map(l => ({ ...l }));
      const returned = [];
      let refund = 0;
      for (const [sku, qty] of asked) {
        const line = lines.find(l => l.sku === sku);
        if (!line) throw fail(400, `${sku} is not on this bill.`);
        if (qty > returnableQty(line)) throw fail(409, `Only ${returnableQty(line)} of ${line.name} can still be returned.`);
        const amount = refundForLine(line, qty);
        line.returnedQty = Number(line.returnedQty || 0) + qty;
        refund += toPaise(amount);
        returned.push({ productId: line.productId, sku, name: line.name, qty, amount });
        if (restock) { const entry = await load(line.productId); const variant = entry && findVariant(entry.data, sku); if (variant) { variant.stock = Number(variant.stock || 0) + qty; entry.dirty = true; } }
      }
      const now = FieldValue.serverTimestamp();
      load.flush(now);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.update(saleRef, { lines, returnedTotal: toRupees(toPaise(sale.returnedTotal || 0) + refund) });
      record = { creditNoteNo: invoiceNumber("CN", fy, sequence), saleId: saleRef.id, invoiceNo: sale.invoiceNo, date: today, lines: returned, refund: toRupees(refund), restocked: restock, reason, createdBy: req.user.uid, createdAt: now };
      tx.set(returnRef, record);
    });
    await audit(db, businessId, "sale_returned", req, role, { id: req.params.saleId, creditNoteNo: record.creditNoteNo, refund: record.refund });
    res.status(201).json({ success: true, id: returnRef.id, creditNote: { ...record, createdAt: undefined } });
  }));

  return router;
}
