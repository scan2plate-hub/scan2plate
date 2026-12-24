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

/* =========================================================
   LABORATORY ROLES (scoped to a laboratory business)

   A membership of a laboratory business may carry a `labRole`. It does not add any platform role: the stored
   platform role stays one of the roles above (LAB_BASE_ROLE), and the labRole only decides what the person can do
   in the laboratory screens. A person with no labRole keeps exactly the permissions their platform role has today.
   The owner and administrators always have every laboratory permission.
========================================================= */
export const LAB_ROLE_PERMISSIONS = {
  front_desk:  ["lab.register", "lab.bill", "lab.collect"],
  technician:  ["lab.register", "lab.collect", "lab.results", "lab.verify"],
  pathologist: ["lab.collect", "lab.results", "lab.verify", "lab.approve"],
  lab_manager: ["lab.register", "lab.collect", "lab.bill", "lab.manage", "lab.void", "lab.results", "lab.verify"]
};
export const LAB_ROLES = Object.keys(LAB_ROLE_PERMISSIONS);
export const LAB_ROLE_LABEL = { front_desk: "Front desk", technician: "Technician", pathologist: "Pathologist / approver", lab_manager: "Lab manager", admin: "Administrator", owner: "Owner" };
// The platform role stored alongside, so existing screens and Firestore rules keep recognising the person.
export const LAB_BASE_ROLE = { front_desk: "cashier", technician: "staff", pathologist: "staff", lab_manager: "manager" };
export const LAB_PERMISSIONS = ["lab.register", "lab.collect", "lab.bill", "lab.results", "lab.verify", "lab.approve", "lab.manage", "lab.void"];
export const LAB_PERMISSION_LABEL = {
  "lab.register": "Register patients and orders", "lab.collect": "Collect and receive samples, see the work list", "lab.bill": "Billing, payments and the collection report",
  "lab.results": "Enter results", "lab.verify": "Verify results", "lab.approve": "Approve results, amend, issue reports", "lab.manage": "Test catalogue, report design, concessions, patient export", "lab.void": "Cancel orders and record refunds"
};

/** Permission check for laboratory screens and routes: a valid labRole decides; otherwise the platform role does. */
export function labCan(role, labRole, permission) {
  const base = normalizeRole(role);
  if (base === "owner" || base === "admin") return can(base, permission);
  if (labRole && LAB_ROLE_PERMISSIONS[labRole]) return LAB_ROLE_PERMISSIONS[labRole].includes(permission);
  return can(base, permission);
}
export const labRoleName = (role, labRole) => LAB_ROLE_LABEL[labRole] || LAB_ROLE_LABEL[normalizeRole(role)] || normalizeRole(role);
