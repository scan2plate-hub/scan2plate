/* =========================================================
   SUPER ADMIN API  (/api/superadmin)   every route needs a super_admin grant

     GET  /overview                         counts across all businesses
     GET  /businesses                       the tenant list (filters: type, status, q)
     POST /businesses/:id/suspend           lock a business (reason required)
     POST /businesses/:id/reactivate
     GET  /company   POST /company          the operating company's legal details
     GET  /products                         catalogue with launch and staging state
     POST /products/:id/staging             allow super admins to create businesses of an
                                            unlaunched product, to run its staging checks
     GET  /audit                            audit log for one business (or the platform)
     GET  /labs   GET /labs/:id             laboratories with their subscription state; usage as COUNTS only
     GET  /categories                       every business category: launch state, counts, plans
     POST /businesses/add                   add a business for an existing owner account
     POST /demo                             a fictional demo business in any category, with a sign-in per role (shown once)
     POST /labs/:id/trial                   give a laboratory a free trial (once)

   plus the PUBLIC  GET /api/platform/company  (see companyPublicHandler).

   Suspending sets status:"suspended", which every existing gate and every
   industry API already treats as locked (402); nothing is deleted.
   Every change here is written to auditLogs under restaurantId "__platform__".
========================================================= */
import express from "express";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { clean, lower } from "./access.js";
import { PRODUCTS, getProduct, isLaunched } from "../public/js/products-catalog.js";
import { planAppliesTo, planPrice } from "../public/js/subscription-core.js";
import { isStagingEnabled } from "./access.js";
import { createBusinessRecord } from "./business-create.js";
import { createDemoBusiness, DEMO_DAYS } from "./demo.js";
import { validateCompany, companyChanges, COMPANY_FIELDS } from "../public/js/company-core.js";
import { labSubscription, planTrial, addDays, TRIAL_MAX_DAYS } from "../public/js/lab-subscription-core.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { mountMasterAdmin, invalidateMasterCache } from "./lab-master.js";
import { mountFormulaAdmin } from "./lab-formulas.js";
import { mountCultureAdmin } from "./lab-culture.js";
import { mountMasterDataAdmin } from "./lab-master-data.js";

const PLATFORM = "__platform__";
const SCAN_LIMIT = 2000;
const fail = (status, error) => Object.assign(new Error(error), { status });

const FALLBACK_COMPANY = { legalName: "SCAN2PLATE PRIVATE LIMITED", brand: "Scan2Plate", tagline: "", website: "https://scan2plate.com/", gstin: "", pan: "", cin: "", tan: "", address: "", email: "info@scan2plate.com", supportEmail: "", phone: "" };
function defaultCompany() {
  try { return { ...FALLBACK_COMPANY, ...JSON.parse(readFileSync(new URL("../content/company.json", import.meta.url), "utf8")) }; }
  catch { return { ...FALLBACK_COMPANY }; }
}
const pick = data => Object.fromEntries(COMPANY_FIELDS.map(key => [key, data?.[key] ?? ""]));
const iso = value => {
  if (!value) return "";
  const date = typeof value.toDate === "function" ? value.toDate() : value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
};

/** The saved company details, or the build-time defaults when none were ever saved. */
export async function loadCompany(db) {
  const snap = await db.doc("platformSettings/company").get();
  return snap.exists ? { ...pick(snap.data()), version: Number(snap.data().version) || 1, updatedAt: iso(snap.data().updatedAt) } : { ...pick(defaultCompany()), version: 0, updatedAt: "" };
}

/** GET /api/platform/company : public, cached for five minutes, only the fields shown on the website. */
export function companyPublicHandler({ getFirestore }) {
  return async (_req, res) => {
    try {
      const company = await loadCompany(getFirestore());
      res.set("Cache-Control", "public, max-age=300");
      res.json({ success: true, company });
    } catch (error) {
      console.error("company load failed:", error.message);
      res.status(503).json({ success: false, error: "Company details are unavailable." });
    }
  };
}

export function createSuperAdminRouter({ getFirestore, getAuth, FieldValue }) {
  const router = express.Router();

  async function audit(db, action, req, details = {}, businessId = PLATFORM) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role: "super_admin", source: "superadmin-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("superadmin audit log failed:", error.message); }
  }
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("superadmin route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  const summarise = (id, b) => ({
    id, name: b.restaurantName || b.name || id, businessType: b.businessType || "", productId: b.productId || "", city: b.city || "",
    status: b.status || "active", subscriptionStatus: b.subscriptionStatus || "", billingState: b.billingState || "", planExpiryDate: iso(b.planExpiryDate || b.expiryDate),
    ownerUid: b.adminUid || b.ownerUid || "", staging: b.staging === true, demo: b.demo === true, suspendedReason: b.suspendedReason || "", createdAt: iso(b.createdAt)
  });
  const scan = async db => (await db.collection("restaurants").limit(SCAN_LIMIT).get()).docs.map(d => summarise(d.id, d.data()));

  /* ---------- overview and tenants ---------- */
  router.get("/overview", run(async (_req, res) => {
    const db = getFirestore(), rows = await scan(db), now = Date.now();
    const byType = {};
    for (const r of rows) byType[r.businessType || "unknown"] = (byType[r.businessType || "unknown"] || 0) + 1;
    const expiry = r => (r.planExpiryDate ? new Date(r.planExpiryDate).getTime() : null);
    res.json({
      success: true, truncated: rows.length >= SCAN_LIMIT,
      counts: {
        total: rows.length, byType,
        suspended: rows.filter(r => lower(r.status) === "suspended").length,
        staging: rows.filter(r => r.staging).length,
        awaitingFirstPayment: rows.filter(r => r.billingState === "awaiting_first_payment").length,
        active: rows.filter(r => lower(r.status) !== "suspended" && lower(r.subscriptionStatus) !== "expired" && (expiry(r) === null || expiry(r) >= now - 86_400_000)).length,
        expiringIn7Days: rows.filter(r => expiry(r) !== null && expiry(r) >= now && expiry(r) <= now + 7 * 86_400_000).length,
        createdLast30Days: rows.filter(r => r.createdAt && new Date(r.createdAt).getTime() >= now - 30 * 86_400_000).length
      }
    });
  }));

  router.get("/businesses", run(async (req, res) => {
    const db = getFirestore();
    const type = lower(req.query.type), status = lower(req.query.status), q = lower(req.query.q);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    let rows = await scan(db);
    if (type) rows = rows.filter(r => lower(r.businessType) === type);
    if (status === "suspended") rows = rows.filter(r => lower(r.status) === "suspended");
    else if (status === "staging") rows = rows.filter(r => r.staging);
    else if (status === "expired") rows = rows.filter(r => lower(r.subscriptionStatus) === "expired");
    else if (status === "active") rows = rows.filter(r => lower(r.status) !== "suspended" && lower(r.subscriptionStatus) !== "expired");
    if (q) rows = rows.filter(r => `${r.name} ${r.id} ${r.city}`.toLowerCase().includes(q));
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ success: true, total: rows.length, businesses: rows.slice(0, limit) });
  }));

  router.post("/businesses/:id/suspend", run(async (req, res) => {
    const db = getFirestore(), id = clean(req.params.id, 100), reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for suspending this business.");
    const ref = db.doc(`restaurants/${id}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!id || id.includes("/") || !snap.exists) throw fail(404, "Business not found.");
      const b = snap.data();
      if (lower(b.status) === "suspended") throw fail(409, "This business is already suspended.");
      if ([b.adminUid, b.ownerUid].includes(req.user.uid)) throw fail(409, "You cannot suspend a business you own from the Super Admin console.");
      tx.update(ref, { status: "suspended", previousStatus: b.status || "active", suspendedReason: reason, suspendedBy: req.user.uid, suspendedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, "business_suspended", req, { reason }, id);
    res.json({ success: true });
  }));

  router.post("/businesses/:id/reactivate", run(async (req, res) => {
    const db = getFirestore(), id = clean(req.params.id, 100);
    const ref = db.doc(`restaurants/${id}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!id || id.includes("/") || !snap.exists) throw fail(404, "Business not found.");
      const b = snap.data();
      if (lower(b.status) !== "suspended") throw fail(409, "This business is not suspended.");
      const back = lower(b.previousStatus) && lower(b.previousStatus) !== "suspended" ? b.previousStatus : "active";
      tx.update(ref, { status: back, suspendedReason: "", previousStatus: "", reactivatedBy: req.user.uid, reactivatedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, "business_reactivated", req, {}, id);
    res.json({ success: true });
  }));

  /* ---------- laboratories ----------
     Super Admin runs the laboratory product (who is subscribed, who is suspended) but never sees a laboratory's
     patients, orders, results or reports. Patient records are under labData/, which no browser can read and which
     no route here opens; usage is reported as aggregate counts and nothing else. */
  const isLab = b => normalizeBusinessType(b.businessType) === "laboratory";
  const labRow = (id, b) => {
    const sub = labSubscription(b);
    return { id, name: b.restaurantName || b.name || id, city: b.city || "", status: b.status || "active", suspendedReason: b.suspendedReason || "", staging: b.staging === true, demo: b.demo === true, createdAt: iso(b.createdAt),
      subscription: { state: sub.state, locked: sub.locked, readOnly: sub.readOnly, expiresOn: sub.expiresOn, daysLeft: sub.daysLeft, graceEndsOn: sub.graceEndsOn, trialEndsOn: sub.trialEndsOn, billingState: b.billingState || "", planName: b.subscriptionPlanName || "" } };
  };
  const countOf = async query => (await query.count().get()).data().count;

  router.get("/labs", run(async (req, res) => {
    const db = getFirestore(), q = lower(req.query.q), state = lower(req.query.state);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const docs = (await db.collection("restaurants").limit(SCAN_LIMIT).get()).docs.filter(d => isLab(d.data()));
    let rows = docs.map(d => labRow(d.id, d.data()));
    const summary = {};
    for (const r of rows) summary[r.subscription.state] = (summary[r.subscription.state] || 0) + 1;
    if (state) rows = rows.filter(r => r.subscription.state === state);
    if (q) rows = rows.filter(r => `${r.name} ${r.id} ${r.city}`.toLowerCase().includes(q));
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ success: true, total: rows.length, summary, labs: rows.slice(0, limit) });
  }));


  /* ---------- usage and billing across laboratories (counts only: nothing from a patient, order, result or report) ---------- */
  const USAGE_CAP = 100;
  router.get("/lab-usage", run(async (req, res) => {
    const db = getFirestore(), q = lower(req.query.q), state = lower(req.query.state);
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), since = addDays(today, -30);
    let labs = (await db.collection("restaurants").limit(SCAN_LIMIT).get()).docs.filter(d => isLab(d.data())).map(d => labRow(d.id, d.data()));
    const byState = {}; for (const l of labs) byState[l.subscription.state] = (byState[l.subscription.state] || 0) + 1;
    const summary = { labs: labs.length, demo: labs.filter(l => l.demo).length, locked: labs.filter(l => l.subscription.locked).length, suspended: labs.filter(l => l.status === "suspended").length, byState };
    if (state) labs = labs.filter(l => l.subscription.state === state);
    if (q) labs = labs.filter(l => `${l.name} ${l.id} ${l.city}`.toLowerCase().includes(q));
    labs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const shown = labs.slice(0, USAGE_CAP);
    const rows = await Promise.all(shown.map(async l => {
      const base = `labData/${l.id}`;
      const [orders30, reports, adopted] = await Promise.all([
        countOf(db.collection(`${base}/lab_orders`).where("date", ">=", since)), countOf(db.collection(`${base}/lab_reports`)),
        countOf(db.collection(`restaurants/${l.id}/lab_tests`))
      ]);
      return { id: l.id, name: l.name, city: l.city, demo: l.demo, status: l.status, state: l.subscription.state, expiresOn: l.subscription.expiresOn || l.subscription.trialEndsOn || "", locked: l.subscription.locked, plan: l.subscription.planName || "", ordersLast30Days: orders30, reportsIssued: reports, tests: adopted };
    }));
    await audit(db, "lab_usage_listed", req, { labs: rows.length });
    res.json({ success: true, summary, total: labs.length, shown: rows.length, capped: labs.length > USAGE_CAP, labs: rows });
  }));

  router.get("/labs/:id", run(async (req, res) => {
    const db = getFirestore(), id = clean(req.params.id, 100);
    const snap = !id || id.includes("/") ? null : await db.doc(`restaurants/${id}`).get();
    if (!snap || !snap.exists || !isLab(snap.data())) throw fail(404, "Laboratory not found.");
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), base = `labData/${id}`;
    const [patients, orders, recentOrders, reports, staff] = await Promise.all([
      countOf(db.collection(`${base}/lab_patients`)), countOf(db.collection(`${base}/lab_orders`)),
      countOf(db.collection(`${base}/lab_orders`).where("date", ">=", addDays(today, -30))),
      countOf(db.collection(`${base}/lab_reports`)),
      countOf(db.collection("memberships").where("businessId", "==", id).where("status", "==", "active"))
    ]);
    await audit(db, "lab_usage_viewed", req, {}, id);
    // Counts only. Nothing in this response comes from a patient, order, result or report document.
    res.json({ success: true, lab: labRow(id, snap.data()), usage: { patients, orders, ordersLast30Days: recentOrders, reportsIssued: reports, staff } });
  }));

  // any write to the master or the formula registry drops the shared read-only copy of the master when it finishes
  router.use(["/lab-master", "/lab-formulas"], (req, res, next) => { if (req.method !== "GET") { invalidateMasterCache(); res.on("finish", invalidateMasterCache); } next(); });
  mountMasterDataAdmin({ router, getFirestore, FieldValue, run, audit, isLab });

  /* ---------- categories, add business, demo ---------- */
  // Existing food-service types (cafe, bakery, dhaba, ...) belong to the restaurant category; every other type is its own.
  const categoryOf = r => { const type = normalizeBusinessType(r.businessType), hit = PRODUCTS.find(p => p.businessType === type); return hit ? hit.id : "restaurant"; };
  router.get("/categories", run(async (_req, res) => {
    const db = getFirestore();
    const [rows, plansSnap, settingsSnap] = await Promise.all([scan(db), db.collection("subscriptionPlans").limit(200).get(), db.doc("platformSettings/products").get()]);
    const staging = (settingsSnap.exists && settingsSnap.data()?.staging) || {};
    const plans = plansSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const now = Date.now(), expiry = r => (r.planExpiryDate ? new Date(r.planExpiryDate).getTime() : null);
    const categories = PRODUCTS.map(product => {
      const mine = rows.filter(r => categoryOf(r) === product.id);
      const applicable = plans.filter(plan => planAppliesTo(plan, product.businessType)).map(plan => ({ id: plan.id, name: plan.name || plan.id, monthly: planPrice(plan, "monthly") || null, yearly: planPrice(plan, "yearly") || null, trialDays: Number(plan.trialDays || 0) }));
      return { id: product.id, name: product.name, businessType: product.businessType, icon: product.icon, launched: isLaunched(product.id), stagingEnabled: staging[product.id] === true, monthlyPricePaise: product.monthlyPricePaise,
        counts: { total: mine.length, active: mine.filter(r => lower(r.status) !== "suspended" && lower(r.subscriptionStatus) !== "expired" && (expiry(r) === null || expiry(r) >= now - 86_400_000)).length, suspended: mine.filter(r => lower(r.status) === "suspended").length, demo: mine.filter(r => r.demo).length },
        plans: applicable };
    });
    res.json({ success: true, categories, plansCollectionRead: plans.length });
  }));

  /* Add a business for an existing account. The owner must already have a SCAN2PLATE sign-in: this never creates a login for
     a real person or sets anyone's password. A category that is not launched can be added only while staging is on for it. */
  router.post("/businesses/add", run(async (req, res) => {
    const db = getFirestore(), body = req.body || {};
    const product = getProduct(clean(body.productId, 40));
    if (!product) throw fail(400, "Choose a business category.");
    if (!isLaunched(product.id) && !(await isStagingEnabled(db, product.id))) throw fail(409, `${product.name} is not launched. Switch staging on for it in the Products tab first.`);
    const name = clean(body.name, 100), email = lower(body.ownerEmail), phone = String(body.phone || "").replace(/\D/g, "").slice(-10);
    if (name.length < 2) throw fail(400, "Enter the business name.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail(400, "Enter the owner's email.");
    if (phone.length !== 10) throw fail(400, "Enter a valid 10-digit phone number.");
    let owner;
    try { owner = await getAuth().getUserByEmail(email); } catch (error) { if (error.code === "auth/user-not-found") throw fail(404, "No account exists for that email. Ask the owner to sign up first, then add the business."); throw error; }
    if ((await db.collection("restaurants").where("adminUid", "==", owner.uid).limit(26).get()).size >= 25) throw fail(409, "That owner has reached the limit of businesses for one account.");
    const days = body.trialDays === undefined || body.trialDays === "" ? 0 : Number(body.trialDays);
    if (!Number.isInteger(days) || days < 0 || days > TRIAL_MAX_DAYS) throw fail(400, `A trial is 1 to ${TRIAL_MAX_DAYS} days, or leave it empty.`);
    const trialEndsOn = days ? addDays(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), days) : "";
    const made = await createBusinessRecord({ db, FieldValue, product, businessName: name, city: body.city, address: body.address, phone, owner: { uid: owner.uid, email, name: owner.displayName || "" }, mode: days ? "trial" : "unpaid", trialEndsOn, source: "super-admin" });
    await audit(db, "business_added", req, { productId: product.id, trialDays: days, ownerUid: owner.uid }, made.businessId);
    res.status(201).json({ success: true, business: { id: made.businessId, name, productId: product.id, businessType: made.businessType, trialEndsOn, state: days ? "trial" : "awaiting_first_payment" } });
  }));

  /* A demo business for trying a category: fictional name, sign-ins on the reserved example.com domain (they cannot receive
     mail), a trial that ends by itself, and no real data. Passwords are generated here, returned once in this response (never
     stored, never logged) and the response is not cacheable. */
  const MAX_LIVE_DEMOS = 10;
  async function makeDemo(req, res, productId) {
    const db = getFirestore(), product = getProduct(productId), today = new Date().toISOString().slice(0, 10);
    if (!product) throw fail(400, "Choose a business category.");
    if (!isLaunched(product.id) && !(await isStagingEnabled(db, product.id))) throw fail(409, `${product.name} is not launched. Switch staging on for it in the Products tab first.`);
    const live = (await db.collection("restaurants").where("demo", "==", true).limit(50).get()).docs.filter(d => String(d.data().trialEndsOn || "") >= today);
    if (live.length >= MAX_LIVE_DEMOS) throw fail(409, `There are already ${MAX_LIVE_DEMOS} demo businesses running. Wait for one to end or suspend it first.`);
    const makePassword = () => randomBytes(15).toString("base64url") + "9aA";
    const done = await createDemoBusiness({ db, auth: getAuth(), FieldValue, product, makePassword, suffix: randomBytes(4).toString("hex") });
    await audit(db, "demo_business_created", req, { productId: product.id, days: DEMO_DAYS, accounts: done.accounts.length }, done.id);
    res.set("Cache-Control", "no-store");
    res.status(201).json({ success: true, lab: { id: done.id, name: done.name }, business: { id: done.id, name: done.name, productId: product.id }, days: DEMO_DAYS, accounts: done.accounts });
  }
  router.post("/demo", run((req, res) => makeDemo(req, res, clean(req.body?.productId, 40))));
  router.post("/labs/demo", run((req, res) => makeDemo(req, res, "laboratory")));

  router.post("/labs/:id/trial", run(async (req, res) => {
    const db = getFirestore(), id = clean(req.params.id, 100), ref = db.doc(`restaurants/${id}`);
    const days = Number(req.body?.days);
    if (!Number.isInteger(days) || days < 1 || days > TRIAL_MAX_DAYS) throw fail(400, `Choose a trial of 1 to ${TRIAL_MAX_DAYS} days.`);
    let trialEndsOn = "";
    await db.runTransaction(async tx => {
      const snap = !id || id.includes("/") ? null : await tx.get(ref);
      if (!snap || !snap.exists || !isLab(snap.data())) throw fail(404, "Laboratory not found.");
      const plan = planTrial(snap.data(), days);
      if (!plan.ok) throw fail(409, plan.error);
      trialEndsOn = plan.trialEndsOn;
      tx.update(ref, { trialEndsOn, trialGrantedAt: FieldValue.serverTimestamp(), trialGrantedBy: req.user.uid, planExpiryDate: trialEndsOn, expiryDate: trialEndsOn, subscriptionStatus: "active", billingState: "trial", status: "active", updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, "lab_trial_granted", req, { days, trialEndsOn }, id);
    res.json({ success: true, trialEndsOn });
  }));

  /* ---------- company details ---------- */
  router.get("/company", run(async (_req, res) => res.json({ success: true, company: await loadCompany(getFirestore()) })));

  router.post("/company", run(async (req, res) => {
    const db = getFirestore();
    const checked = validateCompany(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const ref = db.doc("platformSettings/company");
    let changed = [], version = 0;
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const before = snap.exists ? pick(snap.data()) : pick(defaultCompany());
      changed = companyChanges(before, checked.value);
      if (!changed.length) throw fail(409, "Nothing was changed.");
      version = (snap.exists ? Number(snap.data().version) || 1 : 0) + 1;
      const now = FieldValue.serverTimestamp();
      tx.set(db.doc(`platformSettings/company/history/${String(version).padStart(6, "0")}`), { before, after: checked.value, changed, by: req.user.uid, byEmail: req.user.email || "", at: now });
      tx.set(ref, { ...checked.value, version, updatedAt: now, updatedBy: req.user.uid });
    });
    await audit(db, "company_updated", req, { fields: changed, version });
    res.json({ success: true, version, changed });
  }));

  /* ---------- products and staging ---------- */
  router.get("/products", run(async (_req, res) => {
    const snap = await getFirestore().doc("platformSettings/products").get();
    const staging = snap.exists ? snap.data()?.staging || {} : {};
    res.json({ success: true, products: PRODUCTS.map(p => ({ id: p.id, name: p.name, businessType: p.businessType || "", launched: p.launched === true, staging: staging[p.id] === true, buildable: Boolean(p.businessType) })) });
  }));

  router.post("/products/:id/staging", run(async (req, res) => {
    const db = getFirestore(), id = clean(req.params.id, 40), enabled = req.body?.enabled === true;
    const product = PRODUCTS.find(p => p.id === id);
    if (!product) throw fail(404, "Product not found.");
    if (product.launched) throw fail(409, `${product.name} is already launched; staging does not apply.`);
    if (!product.businessType) throw fail(409, `${product.name} has no application built yet, so there is nothing to stage.`);
    await db.doc("platformSettings/products").set({ staging: { [id]: enabled }, updatedAt: FieldValue.serverTimestamp(), updatedBy: req.user.uid }, { merge: true });
    await audit(db, enabled ? "staging_enabled" : "staging_disabled", req, { productId: id });
    res.json({ success: true, staging: enabled });
  }));

  /* ---------- audit viewer ---------- */
  router.get("/audit", run(async (req, res) => {
    const db = getFirestore(), id = clean(req.query.businessId, 100) || PLATFORM;
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const docs = (await db.collection("auditLogs").where("restaurantId", "==", id).limit(1000).get()).docs;
    const rows = docs.map(d => ({ id: d.id, ...d.data(), createdAt: iso(d.data().createdAt) }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit)
      .map(r => ({ id: r.id, action: r.action, by: r.performedBy, role: r.role, source: r.source, details: r.details || {}, at: r.createdAt }));
    res.json({ success: true, businessId: id, entries: rows });
  }));

  mountMasterAdmin({ router, getFirestore, FieldValue, run, audit });
  mountFormulaAdmin({ router, getFirestore, FieldValue, run, audit });
  mountCultureAdmin({ router, getFirestore, FieldValue, run, audit });
  return router;
}
