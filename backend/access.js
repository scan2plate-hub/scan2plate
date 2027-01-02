/* Who is this person in this business?  Shared by the platform API and every
   industry application's API, so the answer is derived in exactly one place.

   The caller's role is always re-derived from the database; a businessId sent
   by the browser is never trusted on its own. Sources, strongest first:
     1. the business's adminUid / ownerUid            -> owner
     2. an active memberships/{uid}_{businessId}      -> its role (an inactive
        membership denies, and wins over any legacy record)
     3. a legacy restaurants/{id}/users record whose uid matches
*/
import { normalizeRole } from "../public/js/rbac.js";

export const INACTIVE_MEMBER = new Set(["disabled", "suspended", "inactive", "removed"]);
export const clean = (value, max = 120) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
export const lower = value => String(value || "").trim().toLowerCase();
export const membershipId = (uid, businessId) => `${uid}_${businessId}`;

export async function resolveAccess(db, user, businessId) {
  const id = clean(businessId, 100);
  if (!id || id.includes("/")) return null;
  const businessSnap = await db.doc(`restaurants/${id}`).get();
  if (!businessSnap.exists) return null;
  const business = businessSnap.data() || {};
  if (user.uid && [business.adminUid, business.ownerUid].includes(user.uid)) {
    return { business, businessId: id, role: "owner", branchIds: [] };
  }
  const membership = await db.doc(`memberships/${membershipId(user.uid, id)}`).get();
  if (membership.exists) {
    const data = membership.data();
    if (data.uid === user.uid && data.businessId === id && !INACTIVE_MEMBER.has(lower(data.status || "active"))) {
      return { business, businessId: id, role: normalizeRole(data.role), labRole: clean(data.labRole, 20), hospitalRole: clean(data.hospitalRole, 20), branchIds: Array.isArray(data.branchIds) ? data.branchIds : [] };
    }
    return null;
  }
  const legacy = await db.collection(`restaurants/${id}/users`).where("uid", "==", user.uid).limit(1).get();
  const record = legacy.docs[0]?.data();
  if (record && !INACTIVE_MEMBER.has(lower(record.status || "active"))) {
    return { business, businessId: id, role: normalizeRole(record.role), branchIds: [] };
  }
  return null;
}

export async function isSuperAdminUser(db, uid) {
  if (!uid) return false;
  for (const name of ["superAdmins", "super_admins"]) {
    const snap = await db.collection(name).doc(uid).get();
    if (snap.exists && !["disabled", "suspended", "inactive"].includes(lower(snap.data()?.status || "active"))) return true;
  }
  const direct = await db.collection("users").doc(uid).get();
  return direct.exists && lower(direct.data()?.role) === "super_admin" && !["disabled", "suspended", "inactive"].includes(lower(direct.data()?.status || "active"));
}

/** Has a super admin switched this product on for staging, ahead of its public launch? */
export async function isStagingEnabled(db, productId) {
  const snap = await db.doc("platformSettings/products").get();
  return snap.exists && snap.data()?.staging?.[productId] === true;
}
