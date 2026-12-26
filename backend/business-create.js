/* Creating a business record (restaurants/{id} plus its settings, branch, owner membership and tables). Shared by the owner
   portal (/api/platform/businesses) and Super Admin (add a business for an owner, demo businesses) so a business made by
   either behaves identically. This module only writes; callers decide who may create what, and write the audit entry. */
import { clean, lower, membershipId } from "./access.js";

const emailKey = email => lower(email).replaceAll("@", "_").replaceAll(".", "_");

// Same type -> ordering/panel mapping add-restaurant.js uses for super-admin
// created businesses, so a business made here behaves identically.
const TOKEN_TYPES = new Set(["cafe", "street_vendor", "food_court", "bakery", "sweet_shop", "dhaba", "fast_food", "juice_shop", "tea_stall", "salon"]);
const PANEL_TYPES = { cafe: "CafeToken", street_vendor: "VendorMobile", hotel: "HotelRoom", cloud_kitchen: "CloudKitchen", food_court: "FoodCourtToken", bakery: "CafeToken", sweet_shop: "CafeToken", dhaba: "CafeToken", fast_food: "CafeToken", juice_shop: "CafeToken", tea_stall: "CafeToken" };
export function orderingFor(businessType) {
  const orderMode = TOKEN_TYPES.has(businessType) ? "token" : ["hotel", "hostel"].includes(businessType) ? "room" : businessType === "cloud_kitchen" ? "delivery" : "table";
  return {
    orderMode,
    qrMode: orderMode === "table" ? "table" : orderMode === "room" ? "room" : "single",
    panelType: PANEL_TYPES[businessType] || "RestaurantAdmin",
    tokenEnabled: ["token", "room"].includes(orderMode),
    roomServiceEnabled: orderMode === "room"
  };
}


/* mode: "unpaid"  - subscription expired until the first payment (a normal new business)
         "staging" - a super admin's staging business: 30 days without payment, clearly marked
         "trial"   - a free trial ending `trialEndsOn` (YYYY-MM-DD), marked demo when `demo` is true */
export async function createBusinessRecord({ db, FieldValue, product, businessName, city = "", address = "", phone = "", owner, mode = "unpaid", trialEndsOn = "", demo = false, source = "owner-portal", maxOwned = 0 }) {
  const businessType = product.businessType;
  const slug = businessName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 16) || "BUSINESS";
  let businessId = "";
  for (let attempt = 0; attempt < 5 && !businessId; attempt++) {
    const candidate = `${demo ? "DEMO" : "RST"}_${slug}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    if (!(await db.doc(`restaurants/${candidate}`).get()).exists) businessId = candidate;
  }
  if (!businessId) throw Object.assign(new Error("Could not allocate a business id. Please try again."), { status: 500 });

  const ordering = orderingFor(businessType);
  const now = FieldValue.serverTimestamp();
  const email = lower(owner.email);
  const subscription = mode === "staging"
    ? { subscriptionStatus: "active", billingState: "staging", staging: true, planExpiryDate: new Date(Date.now() + 30 * 86_400_000) }
    : mode === "trial"
      ? { subscriptionStatus: "active", billingState: "trial", staging: true, demo, trialEndsOn, trialGrantedAt: now, planExpiryDate: new Date(`${trialEndsOn}T00:00:00Z`), expiryDate: trialEndsOn }
      : { subscriptionStatus: "expired", billingState: "awaiting_first_payment" };
  // Public document: world-readable by the ordering site, so no contact details.
  await db.doc(`restaurants/${businessId}`).set({
    name: businessName, restaurantName: businessName, restaurantId: businessId,
    slug: businessName.toLowerCase().replace(/\s+/g, "-"),
    businessType, productId: product.id, ...ordering,
    city: clean(city, 60), address: clean(address, 200),
    adminUid: owner.uid, ownerUid: owner.uid,
    status: "active",
    // "unpaid" reads as "expired" to every existing gate (login.js, admin.js, subscription-core.js), which routes the owner
    // to renew.html to buy this business's subscription. Access opens when payment is verified.
    ...subscription,
    createdVia: source, createdAt: now, updatedAt: now
  });
  await db.doc(`restaurants/${businessId}/private/profile`).set({ adminEmail: email, ownerName: clean(owner.name || "", 100), phone, updatedAt: now }, { merge: true });
  await db.doc(`restaurants/${businessId}/settings/general`).set({ restaurantName: businessName, businessType, phone, address: clean(address, 200), ...ordering }, { merge: true });
  await db.doc(`restaurants/${businessId}/branches/main`).set({ name: "Main", main: true, status: "active", createdAt: now });
  if (email) {
    await db.doc(`restaurants/${businessId}/users/${emailKey(email)}`).set({ uid: owner.uid, name: "Owner", email, role: "admin", restaurantId: businessId, status: "active", createdAt: now, updatedAt: now }, { merge: true });
  }
  await db.doc(`memberships/${membershipId(owner.uid, businessId)}`).set({
    uid: owner.uid, email, businessId, role: "owner", branchIds: [], status: "active", source, createdAt: now, updatedAt: now
  });
  if (ordering.orderMode === "table") {
    for (let index = 1; index <= 10; index++) {
      const tableNo = String(index).padStart(2, "0");
      await db.doc(`restaurants/${businessId}/tables/${tableNo}`).set({ tableNo, active: true, updatedAt: now }, { merge: true });
    }
  }
  return { businessId, businessType, ordering, subscription };
}
