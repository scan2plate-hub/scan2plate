/* =========================================================
   GST TAX INVOICES for subscription payments

   Every payment a customer makes for Scan2Plate (a recurring charge, or the
   website signup checkout) is first written to `invoiceQueue/{paymentId}`.
   An invoice is then issued from that entry, exactly once per payment (the
   invoice id IS the payment id), with a gap-free number per financial year.

   NO INVOICE IS ISSUED until a super admin has saved the invoice settings
   (SAC code, GST rate, prefix). The rate and SAC are tax decisions, and an
   issued invoice cannot be quietly corrected, so until they are confirmed
   payments simply wait in the queue and nothing is lost. "Issue pending"
   clears the queue afterwards.

   Collections (all closed to browsers; this module and the Admin SDK only):
     platformSettings/invoice         confirmed settings
     invoiceQueue/{paymentId}         every paid amount, pending or issued
     subscriptionInvoices/{id}        the issued invoices
     invoiceCounters/{financialYear}  the running number
========================================================= */
import express from "express";
import { resolveAccess, clean, lower } from "./access.js";
import { can } from "../public/js/rbac.js";
import { loadCompany } from "./superadmin.js";
import {
  computeInvoice, placeOfSupply, rupeesInWords, validateBillingDetails, validateInvoiceSettings,
  financialYear, invoiceNumber, todayIST
} from "../public/js/invoice-core.js";

const fail = (status, error) => Object.assign(new Error(error), { status });
export const docId = value => String(value || "").replace(/[^\w.-]/g, "_").slice(0, 80);
const SETTINGS = "platformSettings/invoice";

export async function loadInvoiceSettings(db) {
  const snap = await db.doc(SETTINGS).get();
  const d = snap.exists ? snap.data() : {};
  return { sac: d.sac || "", rate: d.rate ?? "", prefix: d.prefix || "", confirmed: d.confirmed === true, version: Number(d.version) || 0 };
}

/** Record a paid amount, then try to issue its invoice. Never throws because of issuing; throws only if the QUEUE write fails. */
export async function queuePayment(db, FieldValue, payment) {
  const id = docId(payment.paymentId), amountPaise = Number(payment.amountPaise);
  if (!id || !Number.isInteger(amountPaise) || amountPaise <= 0) return { queued: false };
  const ref = db.doc(`invoiceQueue/${id}`);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) return;
    tx.set(ref, {
      paymentId: String(payment.paymentId), source: String(payment.source || "subscription"), amountPaise, businessId: String(payment.businessId || ""),
      subscriptionId: String(payment.subscriptionId || ""), billingCycle: String(payment.billingCycle || ""), periodStart: payment.periodStart || "", periodEnd: payment.periodEnd || "",
      paymentDate: payment.paymentDate || todayIST(), recipient: payment.recipient || {}, status: "pending", createdAt: FieldValue.serverTimestamp()
    });
  });
  try { return { queued: true, ...(await issueFromQueue(db, FieldValue, id)) }; }
  catch (error) { console.warn("invoice issue deferred:", error.message); return { queued: true, pending: "error" }; }
}

async function recipientFor(db, q) {
  if (q.businessId) {
    const snap = await db.doc(`restaurants/${q.businessId}`).get();
    if (snap.exists) {
      const b = snap.data(), bd = b.billingDetails || {};
      return {
        name: bd.legalName || b.restaurantName || b.name || q.recipient?.name || "Customer", gstin: bd.gstin || "", state: bd.state || "",
        address: bd.address || [b.address, b.city].filter(Boolean).join(", "), email: lower(bd.email || b.ownerEmail || b.email || q.recipient?.email),
        phone: b.phone || q.recipient?.phone || "", ownerUid: b.adminUid || "", businessName: b.restaurantName || b.name || ""
      };
    }
  }
  const r = q.recipient || {};
  return { name: r.name || "Customer", gstin: "", state: "", address: r.city || "", email: lower(r.email), phone: r.phone || "", ownerUid: "", businessName: r.name || "" };
}

/** Issue the invoice for one queued payment. Idempotent. Returns { invoiceId } or { pending }. */
export async function issueFromQueue(db, FieldValue, id) {
  const queueRef = db.doc(`invoiceQueue/${id}`);
  const queued = await queueRef.get();
  if (!queued.exists) return { pending: "missing" };
  if (queued.data().status === "issued") return { invoiceId: queued.data().invoiceId };
  // A recurring charge we cannot tie to a business has no customer to bill. It stays queued for a person to look at; it never gets a number.
  if (queued.data().source === "subscription" && !queued.data().businessId) return { pending: "unmatched" };
  const settings = await loadInvoiceSettings(db);
  if (!settings.confirmed) return { pending: "settings" };
  const company = await loadCompany(db), q = queued.data(), recipient = await recipientFor(db, q);
  const supplierState = String(company.gstin || "").slice(0, 2);
  const pos = placeOfSupply({ recipientGstin: recipient.gstin, recipientState: recipient.state, supplierGstin: company.gstin });
  const intra = Boolean(pos.code) && pos.code === supplierState;
  const amounts = computeInvoice({ totalPaise: q.amountPaise, rate: settings.rate, intraState: intra });
  const date = todayIST(), fy = financialYear(date), counterRef = db.doc(`invoiceCounters/${fy}`), invoiceRef = db.doc(`subscriptionInvoices/${id}`);
  let invoice;
  await db.runTransaction(async tx => {
    const [queueSnap, existing, counter] = [await tx.get(queueRef), await tx.get(invoiceRef), await tx.get(counterRef)];
    if (queueSnap.data()?.status === "issued" || existing.exists) { invoice = existing.data(); return; }
    const sequence = Number(counter.exists ? counter.data().next : 1) || 1, now = FieldValue.serverTimestamp();
    tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
    invoice = {
      number: invoiceNumber(settings.prefix, fy, sequence), date, financialYear: fy, paymentDate: q.paymentDate, paymentId: q.paymentId, source: q.source, status: "issued",
      businessId: q.businessId, subscriptionId: q.subscriptionId, ownerUid: recipient.ownerUid, ownerEmail: recipient.email,
      supplier: { legalName: company.legalName, gstin: company.gstin, pan: company.pan, cin: company.cin, address: company.address, email: company.email, stateCode: supplierState },
      recipient: { name: recipient.name, gstin: recipient.gstin, address: recipient.address, state: recipient.state, email: recipient.email, phone: recipient.phone },
      placeOfSupply: pos, intraState: intra, sac: settings.sac, ratePercent: settings.rate,
      description: `Scan2Plate software subscription${q.billingCycle ? ` (${q.billingCycle})` : ""}${recipient.businessName ? ` for ${recipient.businessName}` : ""}${q.periodStart && q.periodEnd ? `, ${q.periodStart} to ${q.periodEnd}` : ""}`,
      taxablePaise: amounts.taxable, cgstPaise: amounts.cgst, sgstPaise: amounts.sgst, igstPaise: amounts.igst, taxPaise: amounts.tax, totalPaise: amounts.total,
      totalInWords: rupeesInWords(amounts.total), settingsVersion: settings.version, createdAt: now
    };
    tx.set(invoiceRef, invoice);
    tx.update(queueRef, { status: "issued", invoiceId: id, invoiceNumber: invoice.number, issuedAt: now });
  });
  return { invoiceId: id, number: invoice.number };
}

export async function issuePending(db, FieldValue, max = 100) {
  const pending = await db.collection("invoiceQueue").where("status", "==", "pending").limit(max).get();
  const out = { issued: 0, stillPending: 0, errors: 0 };
  for (const d of pending.docs) {
    try { const r = await issueFromQueue(db, FieldValue, d.id); r.invoiceId ? out.issued++ : out.stillPending++; }
    catch (error) { out.errors++; console.warn("invoice issue failed:", d.id, error.message); }
  }
  return out;
}

const csvCell = value => { const s = String(value ?? ""); return /[",\n\r]/.test(s) || /^[=+\-@\t]/.test(s) ? `"${(/^[=+\-@\t]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s; };
export function invoicesCsv(list) {
  const head = ["Invoice no", "Date", "Payment date", "Recipient", "Recipient GSTIN", "Place of supply", "SAC", "Rate %", "Taxable value", "CGST", "SGST", "IGST", "Total", "Payment id"];
  const rs = p => (p / 100).toFixed(2);
  return [head, ...list.map(i => [i.number, i.date, i.paymentDate, i.recipient?.name, i.recipient?.gstin, i.placeOfSupply?.name, i.sac, i.ratePercent, rs(i.taxablePaise), rs(i.cgstPaise), rs(i.sgstPaise), rs(i.igstPaise), rs(i.totalPaise), i.paymentId])]
    .map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const publicInvoice = (id, i) => ({ id, ...i, createdAt: undefined });

/* ---------- the customer's own invoices ---------- */
export function createInvoiceRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router();
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("invoice route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };
  // An e-mail match only counts when Firebase says the address is verified; otherwise anyone could sign up with someone else's address.
  const mayRead = (user, invoice) => Boolean(invoice) && ((invoice.ownerUid && invoice.ownerUid === user.uid) || (user.email_verified === true && invoice.ownerEmail && invoice.ownerEmail === lower(user.email)));

  router.get("/mine", limiter, verifyUser, run(async (req, res) => {
    const db = getFirestore(), seen = new Map();
    const add = snap => snap.docs.forEach(d => seen.set(d.id, publicInvoice(d.id, d.data())));
    add(await db.collection("subscriptionInvoices").where("ownerUid", "==", req.user.uid).limit(100).get());
    if (req.user.email && req.user.email_verified === true) add(await db.collection("subscriptionInvoices").where("ownerEmail", "==", lower(req.user.email)).limit(100).get());
    res.json({ success: true, invoices: [...seen.values()].sort((a, b) => String(b.number).localeCompare(String(a.number))) });
  }));

  router.get("/business/:businessId/billing-details", limiter, verifyUser, run(async (req, res) => {
    const db = getFirestore(), access = await resolveAccess(db, req.user, req.params.businessId);
    if (!access) throw fail(404, "Business not found.");
    if (!can(access.role, "subscription.manage")) throw fail(403, "Only the owner can see or change billing details.");
    res.json({ success: true, billingDetails: access.business.billingDetails || {} });
  }));

  router.post("/business/:businessId/billing-details", limiter, verifyUser, run(async (req, res) => {
    const db = getFirestore(), access = await resolveAccess(db, req.user, req.params.businessId);
    if (!access) throw fail(404, "Business not found.");
    if (!can(access.role, "subscription.manage")) throw fail(403, "Only the owner can see or change billing details.");
    const checked = validateBillingDetails(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    await db.doc(`restaurants/${access.businessId}`).set({ billingDetails: { ...checked.value, updatedAt: FieldValue.serverTimestamp() } }, { merge: true });
    await db.collection("auditLogs").add({ restaurantId: access.businessId, action: "billing_details_updated", performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role: access.role, source: "invoice-api", details: { gstinGiven: Boolean(checked.value.gstin) }, createdAt: FieldValue.serverTimestamp() });
    res.json({ success: true, billingDetails: checked.value });
  }));

  router.get("/:invoiceId", limiter, verifyUser, run(async (req, res) => {
    const db = getFirestore(), snap = await db.doc(`subscriptionInvoices/${docId(req.params.invoiceId)}`).get();
    if (!snap.exists || !mayRead(req.user, snap.data())) throw fail(404, "Invoice not found.");   // 404, not 403: do not reveal that it exists
    res.json({ success: true, invoice: publicInvoice(snap.id, snap.data()) });
  }));

  return router;
}

/* ---------- super admin: settings, the book of invoices, the queue ---------- */
export function createInvoiceAdminRouter({ getFirestore, FieldValue }) {
  const router = express.Router();
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("invoice admin route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };
  const audit = (db, req, action, details) => db.collection("auditLogs").add({ restaurantId: "__platform__", action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role: "super_admin", source: "superadmin-api", details, createdAt: FieldValue.serverTimestamp() }).catch(() => {});

  router.get("/settings", run(async (_req, res) => {
    const db = getFirestore(), settings = await loadInvoiceSettings(db);
    const pending = await db.collection("invoiceQueue").where("status", "==", "pending").limit(500).get();
    res.json({ success: true, settings, pendingCount: pending.size });
  }));

  router.post("/settings", run(async (req, res) => {
    const db = getFirestore(), checked = validateInvoiceSettings(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    if (req.body?.confirm !== true) throw fail(400, "Tick the box to confirm the SAC code and GST rate have been checked with your accountant.");
    const before = await loadInvoiceSettings(db);
    const issued = await db.collection("subscriptionInvoices").limit(1).get();
    if (!issued.empty && before.confirmed && (before.prefix !== checked.value.prefix)) throw fail(409, "The invoice prefix cannot be changed after invoices have been issued, because it would break the numbering.");
    await db.doc(SETTINGS).set({ ...checked.value, confirmed: true, confirmedBy: req.user.email || req.user.uid, version: before.version + 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, req, "invoice_settings_saved", { sac: checked.value.sac, rate: checked.value.rate, prefix: checked.value.prefix, version: before.version + 1 });
    res.json({ success: true, settings: { ...checked.value, confirmed: true, version: before.version + 1 } });
  }));

  router.post("/issue-pending", run(async (req, res) => {
    const db = getFirestore(), settings = await loadInvoiceSettings(db);
    if (!settings.confirmed) throw fail(409, "Save and confirm the invoice settings first.");
    const result = await issuePending(db, FieldValue);
    await audit(db, req, "invoices_issued_from_queue", result);
    res.json({ success: true, ...result });
  }));

  router.get("/", run(async (req, res) => {
    const db = getFirestore(), from = clean(req.query.from, 10), to = clean(req.query.to, 10);
    if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) throw fail(400, "Dates must be YYYY-MM-DD.");
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
    let list = (await db.collection("subscriptionInvoices").limit(limit).get()).docs.map(d => publicInvoice(d.id, d.data()));
    list = list.filter(i => (!from || i.date >= from) && (!to || i.date <= to)).sort((a, b) => String(a.number).localeCompare(String(b.number)));
    if (req.query.format === "csv") {
      res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="invoices-${from || "all"}-${to || "all"}.csv"` });
      return res.send(invoicesCsv(list));
    }
    res.json({ success: true, invoices: list });
  }));

  return router;
}
