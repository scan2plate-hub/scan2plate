/* =========================================================
   PLATFORM API  (/api/platform)

   The multi-business layer on top of the existing restaurants/{id} tenant
   documents. Nothing here migrates or rewrites existing data:

     - A "business" IS the existing restaurants/{id} document, so every
       existing page, rule and subscription keeps working unchanged. Its
       businessId is that document id.
     - What is new is WHO belongs to it: memberships/{uid}_{businessId}
       (uid, role, branchIds, status), and branches under
       restaurants/{id}/branches.
     - A person's businesses are found from memberships first, and from the
       legacy records (adminUid, restaurants/{id}/users) as a fallback, so an
       owner who existed before this layer sees their business immediately,
       without a migration having run.

   Every route verifies the Firebase ID token, then re-derives the caller's
   role from the database. A businessId in a URL or body is never trusted on
   its own.
========================================================= */
import express from "express";
import { can, normalizeRole, ASSIGNABLE_ROLES, LAB_ROLES, LAB_BASE_ROLE, HOSPITAL_ROLES, HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";
import { resolveAccess, isSuperAdminUser, isStagingEnabled, INACTIVE_MEMBER, clean, lower, membershipId } from "./access.js";
import { getProduct, isLaunched, productForBusinessType } from "../public/js/products-catalog.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { createBusinessRecord } from "./business-create.js";

const MAX_BUSINESSES_PER_OWNER = 25;
const emailKey = email => lower(email).replaceAll("@", "_").replaceAll(".", "_");

function isoDate(value) {
  if (!value) return null;
  const date = typeof value.toDate === "function" ? value.toDate()
    : typeof value.seconds === "number" ? new Date(value.seconds * 1000)
    : typeof value._seconds === "number" ? new Date(value._seconds * 1000)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function createPlatformRouter({ getFirestore, getAuth, FieldValue, verifyUser, verifySuperAdmin, limiter }) {
  const router = express.Router();

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({
        restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid,
        role, source: "platform-api", details, createdAt: FieldValue.serverTimestamp()
      });
    } catch (error) { console.warn("platform audit log failed:", error.message); }
  }

  async function requireAccess(req, res, permission) {
    const db = getFirestore();
    const access = await resolveAccess(db, req.user, req.params.businessId);
    // 404 for both "no such business" and "not yours": a caller must not be
    // able to learn which business ids exist.
    if (!access) { res.status(404).json({ success: false, error: "Business not found." }); return null; }
    if (permission && !can(access.role, permission)) { res.status(403).json({ success: false, error: "You do not have permission to do this." }); return null; }
    return { db, ...access };
  }

  /* ---- the businesses this person can open ---- */
  async function businessIdsFor(db, uid) {
    const ids = new Set();
    for (const doc of (await db.collection("memberships").where("uid", "==", uid).get()).docs) {
      const data = doc.data();
      if (data.businessId && !INACTIVE_MEMBER.has(lower(data.status || "active"))) ids.add(data.businessId);
    }
    for (const doc of (await db.collection("restaurants").where("adminUid", "==", uid).get()).docs) ids.add(doc.id);
    // Legacy staff records live at restaurants/{id}/users/{emailKey}.
    // This query needs a collection-group index on users.uid (firestore.indexes.json, fieldOverrides). If that index has not been
    // deployed yet, Firestore refuses it; the person's memberships and owned businesses above are still correct, so one missing
    // index must not make the whole list fail. Deploy the index (see docs/RELEASE.md) to also find old staff-only records.
    try {
      for (const doc of (await db.collectionGroup("users").where("uid", "==", uid).get()).docs) {
        const parts = String(doc.ref.path).split("/");
        if (parts[0] === "restaurants" && parts.length === 4 && !INACTIVE_MEMBER.has(lower(doc.data().status || "active"))) ids.add(parts[1]);
      }
    } catch (error) { console.warn(`platform legacy staff lookup skipped: ${error?.code || "no-code"} ${String(error?.message || "").slice(0, 160)}`); }
    return [...ids];
  }

  router.get("/me/businesses", limiter, verifyUser, async (req, res) => {
    try {
      const db = getFirestore();
      const businesses = [];
      for (const id of await businessIdsFor(db, req.user.uid)) {
        const access = await resolveAccess(db, req.user, id);
        if (!access) continue;
        const b = access.business;
        const branches = await db.collection(`restaurants/${id}/branches`).get();
        businesses.push({
          id,
          name: b.restaurantName || b.name || id,
          businessType: normalizeBusinessType(b.businessType),
          productId: b.productId || productForBusinessType(b.businessType),
          createdAsProduct: Boolean(b.productId),            // false for businesses that existed before the platform
          role: access.role,
          labRole: access.labRole || "",
          hospitalRole: access.hospitalRole || "",
          status: b.status || "active",
          subscriptionStatus: b.subscriptionStatus || "",
          billingState: b.billingState || "",
          planExpiryDate: isoDate(b.planExpiryDate || b.expiryDate),
          trialEndsOn: isoDate(b.trialEndsOn),
          branchCount: Math.max(1, branches.size ?? branches.docs.length),
          city: b.city || ""
        });
      }
      businesses.sort((a, c) => a.name.localeCompare(c.name));
      res.json({ success: true, businesses });
    } catch (error) {
      console.error("platform me/businesses failed:", error.message);
      res.status(500).json({ success: false, error: "Could not load your businesses." });
    }
  });

  /* ---- create a business (one product instance, its own subscription) ---- */
  router.post("/businesses", limiter, verifyUser, async (req, res) => {
    try {
      const db = getFirestore();
      const { name, productId, city, phone, address } = req.body || {};
      const businessName = clean(name, 100);
      if (businessName.length < 2) return res.status(400).json({ success: false, error: "Enter the business name." });
      const product = getProduct(productId);
      if (!product) return res.status(400).json({ success: false, error: "Choose a business application." });
      // Not launched: only a super admin may create one, and only while staging is switched on for it,
      // so the staging checklist can run on real Firebase without the product going on sale.
      let staging = false;
      if (!isLaunched(product.id)) {
        staging = Boolean(product.businessType) && await isStagingEnabled(db, product.id) && await isSuperAdminUser(db, req.user.uid);
        if (!staging) return res.status(409).json({ success: false, error: `${product.name} is not available yet.` });
      }
      const cleanPhone = String(phone || "").replace(/\D/g, "").slice(-10);
      if (cleanPhone.length !== 10) return res.status(400).json({ success: false, error: "Enter a valid 10-digit phone number." });

      const owned = await db.collection("restaurants").where("adminUid", "==", req.user.uid).get();
      if (owned.docs.length >= MAX_BUSINESSES_PER_OWNER) return res.status(409).json({ success: false, error: "You have reached the limit of businesses for one account. Contact support." });

      const email = lower(req.user.email);
      const created = await createBusinessRecord({ db, FieldValue, product, businessName, city, address: address, phone: cleanPhone, owner: { uid: req.user.uid, email, name: req.user.name }, mode: staging ? "staging" : "unpaid" });
      const { businessId, businessType } = created;
      await audit(db, businessId, "business_created", req, "owner", { productId: product.id });
      res.status(201).json({ success: true, business: { id: businessId, name: businessName, productId: product.id, businessType, subscriptionStatus: staging ? "active" : "expired", billingState: staging ? "staging" : "awaiting_first_payment" } });
    } catch (error) {
      console.error("platform create business failed:", error.message);
      res.status(500).json({ success: false, error: "Could not create the business. Please try again." });
    }
  });

  /* ---- branches ---- */
  router.get("/businesses/:businessId/branches", limiter, verifyUser, async (req, res) => {
    try {
      const ctx = await requireAccess(req, res, "business.view");
      if (!ctx) return;
      const snap = await ctx.db.collection(`restaurants/${ctx.businessId}/branches`).get();
      let branches = snap.docs.map(doc => ({ id: doc.id, name: doc.data().name || doc.id, main: doc.data().main === true, status: doc.data().status || "active" }));
      // Branch-level permission: a member limited to some branches sees only those.
      if (ctx.branchIds.length) branches = branches.filter(branch => ctx.branchIds.includes(branch.id));
      res.json({ success: true, branches });
    } catch (error) {
      console.error("platform list branches failed:", error.message);
      res.status(500).json({ success: false, error: "Could not load branches." });
    }
  });

  router.post("/businesses/:businessId/branches", limiter, verifyUser, async (req, res) => {
    try {
      const ctx = await requireAccess(req, res, "branches.manage");
      if (!ctx) return;
      const name = clean(req.body?.name, 80);
      if (name.length < 2) return res.status(400).json({ success: false, error: "Enter the branch name." });
      const ref = ctx.db.collection(`restaurants/${ctx.businessId}/branches`).doc();
      await ref.set({ name, main: false, status: "active", address: clean(req.body?.address, 200), createdBy: req.user.uid, createdAt: FieldValue.serverTimestamp() });
      await audit(ctx.db, ctx.businessId, "branch_created", req, ctx.role, { branchId: ref.id, name });
      res.status(201).json({ success: true, branch: { id: ref.id, name } });
    } catch (error) {
      console.error("platform create branch failed:", error.message);
      res.status(500).json({ success: false, error: "Could not create the branch." });
    }
  });

  /* ---- members (people with a role in this business) ---- */
  router.get("/businesses/:businessId/members", limiter, verifyUser, async (req, res) => {
    try {
      const ctx = await requireAccess(req, res, "members.manage");
      if (!ctx) return;
      const snap = await ctx.db.collection("memberships").where("businessId", "==", ctx.businessId).get();
      res.json({ success: true, members: snap.docs.map(doc => { const d = doc.data(); return { uid: d.uid, email: d.email || "", role: d.role, labRole: d.labRole || "", hospitalRole: d.hospitalRole || "", branchIds: d.branchIds || [], status: d.status || "active" }; }) });
    } catch (error) {
      console.error("platform list members failed:", error.message);
      res.status(500).json({ success: false, error: "Could not load members." });
    }
  });

  router.post("/businesses/:businessId/members", limiter, verifyUser, async (req, res) => {
    try {
      const ctx = await requireAccess(req, res, "members.manage");
      if (!ctx) return;
      const email = lower(req.body?.email);
      const role = normalizeRole(req.body?.role);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ success: false, error: "Enter a valid e-mail address." });
      const isLab = normalizeBusinessType(ctx.business.businessType) === "laboratory";
      const labRoleInput = lower(req.body?.labRole);
      // A laboratory person is given a laboratory role. It is stored beside a platform role (LAB_BASE_ROLE) that existing screens still recognise.
      let labRole = "";
      if (labRoleInput) {
        if (!isLab) return res.status(400).json({ success: false, error: "Laboratory roles are only for laboratory businesses." });
        if (!LAB_ROLES.includes(labRoleInput)) return res.status(400).json({ success: false, error: "Choose a valid laboratory role." });
        labRole = labRoleInput;
      }
      if (isLab && !labRole && !["admin", "manager", "cashier", "staff"].includes(role)) return res.status(400).json({ success: false, error: "Choose a laboratory role for this person." });
      // A hospital person may be given a hospital role (doctor, nurse, ...), stored beside a platform role the same way.
      const isHospital = normalizeBusinessType(ctx.business.businessType) === "hospital";
      const hospitalRoleInput = lower(req.body?.hospitalRole);
      let hospitalRole = "";
      if (hospitalRoleInput) {
        if (!isHospital) return res.status(400).json({ success: false, error: "Hospital roles are only for hospital businesses." });
        if (!HOSPITAL_ROLES.includes(hospitalRoleInput)) return res.status(400).json({ success: false, error: "Choose a valid hospital role." });
        hospitalRole = hospitalRoleInput;
      }
      const platformRole = labRole ? LAB_BASE_ROLE[labRole] : hospitalRole ? HOSPITAL_BASE_ROLE[hospitalRole] : role;
      if (!ASSIGNABLE_ROLES.includes(platformRole) || lower(req.body?.role) === "owner") return res.status(400).json({ success: false, error: "Choose a valid role." });
      // Only an owner may hand out the admin role.
      if (platformRole === "admin" && ctx.role !== "owner") return res.status(403).json({ success: false, error: "Only the owner can add an administrator." });

      let branchIds = Array.isArray(req.body?.branchIds) ? [...new Set(req.body.branchIds.map(id => clean(id, 60)).filter(Boolean))] : [];
      if (branchIds.length) {
        const known = new Set((await ctx.db.collection(`restaurants/${ctx.businessId}/branches`).get()).docs.map(doc => doc.id));
        if (branchIds.some(id => !known.has(id))) return res.status(400).json({ success: false, error: "One of the branches does not exist." });
      }

      let target;
      try { target = await getAuth().getUserByEmail(email); }
      catch { return res.status(404).json({ success: false, error: "No SCAN2PLATE account exists for that e-mail. Ask them to sign up first, then add them." }); }
      if ([ctx.business.adminUid, ctx.business.ownerUid].includes(target.uid)) return res.status(409).json({ success: false, error: "That account is the owner of this business." });

      const now = FieldValue.serverTimestamp();
      const legacyRef = ctx.db.doc(`restaurants/${ctx.businessId}/users/${emailKey(email)}`);
      const existing = await legacyRef.get();
      if (existing.exists && existing.data().uid && existing.data().uid !== target.uid) return res.status(409).json({ success: false, error: "That e-mail is already used by a different staff record." });
      await ctx.db.doc(`memberships/${membershipId(target.uid, ctx.businessId)}`).set({ uid: target.uid, email, businessId: ctx.businessId, role: platformRole, ...(labRole ? { labRole } : {}), ...(hospitalRole ? { hospitalRole } : {}), branchIds, status: "active", source: "owner-portal", addedBy: req.user.uid, createdAt: now, updatedAt: now });
      // The existing dashboards and Firestore rules recognise staff by this record.
      await legacyRef.set({ uid: target.uid, name: clean(req.body?.name, 80) || email.split("@")[0], email, role: platformRole, restaurantId: ctx.businessId, status: "active", updatedAt: now }, { merge: true });
      await audit(ctx.db, ctx.businessId, "member_added", req, ctx.role, { email, role: platformRole, ...(labRole ? { labRole } : {}), ...(hospitalRole ? { hospitalRole } : {}), branchIds });
      res.status(201).json({ success: true, member: { uid: target.uid, email, role: platformRole, labRole, hospitalRole, branchIds } });
    } catch (error) {
      console.error("platform add member failed:", error.message);
      res.status(500).json({ success: false, error: "Could not add the member." });
    }
  });

  router.delete("/businesses/:businessId/members/:uid", limiter, verifyUser, async (req, res) => {
    try {
      const ctx = await requireAccess(req, res, "members.manage");
      if (!ctx) return;
      const targetUid = clean(req.params.uid, 128);
      if ([ctx.business.adminUid, ctx.business.ownerUid].includes(targetUid)) return res.status(409).json({ success: false, error: "The owner cannot be removed." });
      const ref = ctx.db.doc(`memberships/${membershipId(targetUid, ctx.businessId)}`);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ success: false, error: "Member not found." });
      if (snap.data().role === "admin" && ctx.role !== "owner") return res.status(403).json({ success: false, error: "Only the owner can remove an administrator." });
      const now = FieldValue.serverTimestamp();
      await ref.set({ status: "removed", updatedAt: now }, { merge: true });
      const legacyRef = ctx.db.doc(`restaurants/${ctx.businessId}/users/${emailKey(snap.data().email)}`);
      if ((await legacyRef.get()).exists) await legacyRef.set({ status: "removed", updatedAt: now }, { merge: true });
      await audit(ctx.db, ctx.businessId, "member_removed", req, ctx.role, { uid: targetUid });
      res.json({ success: true });
    } catch (error) {
      console.error("platform remove member failed:", error.message);
      res.status(500).json({ success: false, error: "Could not remove the member." });
    }
  });

  /* ---- one-off, additive: create memberships for existing businesses ---- */
  router.post("/admin/backfill-memberships", verifySuperAdmin, async (req, res) => {
    try {
      const db = getFirestore();
      const dryRun = req.body?.dryRun !== false;           // dry run unless explicitly false
      const planned = [];
      const businesses = await db.collection("restaurants").get();
      for (const doc of businesses.docs) {
        const data = doc.data() || {};
        const people = new Map();
        if (data.adminUid) people.set(data.adminUid, { role: "owner", email: "" });
        for (const user of (await db.collection(`restaurants/${doc.id}/users`).get()).docs) {
          const u = user.data();
          if (u.uid && !people.has(u.uid) && !INACTIVE_MEMBER.has(lower(u.status || "active"))) people.set(u.uid, { role: normalizeRole(u.role), email: lower(u.email) });
        }
        for (const [uid, info] of people) {
          const ref = db.doc(`memberships/${membershipId(uid, doc.id)}`);
          if ((await ref.get()).exists) continue;               // never overwrite
          planned.push({ ref, uid, businessId: doc.id, role: info.role, email: info.email });
        }
      }
      if (!dryRun) {
        const now = FieldValue.serverTimestamp();
        for (const item of planned) await item.ref.set({ uid: item.uid, email: item.email, businessId: item.businessId, role: item.role, branchIds: [], status: "active", source: "backfill", createdAt: now, updatedAt: now });
        await db.collection("auditLogs").add({ action: "memberships_backfilled", performedBy: req.user.email || req.user.uid, role: "super_admin", source: "platform-api", details: { created: planned.length }, createdAt: now });
      }
      res.json({ success: true, dryRun, businesses: businesses.docs.length, wouldCreate: planned.length, sample: planned.slice(0, 10).map(({ uid, businessId, role }) => ({ uid, businessId, role })) });
    } catch (error) {
      console.error("platform backfill failed:", error.message);
      res.status(500).json({ success: false, error: "Backfill failed." });
    }
  });

  return router;
}
