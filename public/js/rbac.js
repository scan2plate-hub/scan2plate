/* =========================================================
   ROLES AND PERMISSIONS (platform level)

   Generic, product-independent roles. A membership (memberships/{uid}_{businessId})
   carries one role and optionally a list of branchIds; an empty list means
   every branch. These permissions guard the PLATFORM actions (managing the
   business, branches, members, subscription). What a role may do inside a
   product's own screens is still decided by that product (see the permission
   map in common.js for the restaurant app).

   Legacy roles stored on restaurants/{id}/users/{doc} map onto these:
   admin -> admin, manager -> manager, cashier -> cashier, and so on. A
   business's adminUid is always `owner`.
========================================================= */

export const ROLES = ["owner", "admin", "manager", "cashier", "kitchen", "waiter", "staff"];

export const ASSIGNABLE_ROLES = ROLES.filter(role => role !== "owner");

const PERMISSIONS = {
  owner:   ["business.view", "business.manage", "branches.manage", "members.manage", "subscription.manage", "billing.view", "pharmacy.sell", "pharmacy.stock", "pharmacy.void", "retail.sell", "retail.stock", "retail.void", "salon.book", "salon.sell", "salon.manage", "salon.void", "gym.checkin", "gym.sell", "gym.manage", "gym.void", "school.attend", "school.collect", "school.manage", "school.void", "photo.book", "photo.collect", "photo.manage", "hospital.register", "hospital.bill", "hospital.manage", "hospital.void", "bridge.manage", "bridge.print", "lab.register", "lab.bill", "lab.collect", "lab.results", "lab.verify", "lab.approve", "lab.manage", "lab.void"],
  admin:   ["business.view", "business.manage", "branches.manage", "members.manage", "billing.view", "pharmacy.sell", "pharmacy.stock", "pharmacy.void", "retail.sell", "retail.stock", "retail.void", "salon.book", "salon.sell", "salon.manage", "salon.void", "gym.checkin", "gym.sell", "gym.manage", "gym.void", "school.attend", "school.collect", "school.manage", "school.void", "photo.book", "photo.collect", "photo.manage", "hospital.register", "hospital.bill", "hospital.manage", "hospital.void", "bridge.manage", "bridge.print", "lab.register", "lab.bill", "lab.collect", "lab.results", "lab.verify", "lab.approve", "lab.manage", "lab.void"],
  manager: ["business.view", "billing.view", "pharmacy.sell", "pharmacy.stock", "pharmacy.void", "retail.sell", "retail.stock", "retail.void", "salon.book", "salon.sell", "salon.manage", "salon.void", "gym.checkin", "gym.sell", "gym.manage", "gym.void", "school.attend", "school.collect", "school.manage", "school.void", "photo.book", "photo.collect", "photo.manage", "hospital.register", "hospital.bill", "hospital.manage", "hospital.void", "bridge.manage", "bridge.print", "lab.register", "lab.bill", "lab.collect", "lab.results", "lab.verify", "lab.approve", "lab.manage", "lab.void"],
  cashier: ["business.view", "pharmacy.sell", "retail.sell", "salon.book", "salon.sell", "gym.checkin", "gym.sell", "school.attend", "school.collect", "photo.book", "photo.collect", "hospital.register", "hospital.bill", "bridge.print", "lab.register", "lab.bill", "lab.collect"],
  kitchen: ["business.view"],
  waiter:  ["business.view"],
  staff:   ["business.view", "school.attend", "hospital.register", "lab.register", "lab.collect", "lab.results", "lab.verify"]
};

export function normalizeRole(value) {
  const role = String(value || "").trim().toLowerCase();
  if (role === "administrator") return "admin";
  return ROLES.includes(role) ? role : "staff";
}

export function can(role, permission) {
  return (PERMISSIONS[normalizeRole(role)] || []).includes(permission);
}
