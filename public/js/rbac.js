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


/* =========================================================
   HOSPITAL ROLES (scoped to a hospital business)

   Same design as the laboratory roles above: a membership of a hospital business may carry a `hospitalRole`. It adds no
   platform role; the stored platform role stays one of HOSPITAL_BASE_ROLE, and the hospitalRole decides what the person
   may do in the hospital screens and routes. A person with no hospitalRole keeps exactly what their platform role gives.
   The owner and administrators always have the hospital permissions their platform role has.

   Clinical permissions are deliberately NOT given to the hospital manager role: running the hospital and reading patients'
   clinical records are different jobs. Owner and admin hold them (they are answerable for the data) and every read is audited.
========================================================= */
export const HOSPITAL_PERMISSIONS = ["hospital.view", "hospital.register", "hospital.bill", "hospital.manage", "hospital.void", "hospital.clinical", "hospital.consult", "hospital.nursing", "hospital.pharmacy", "hospital.reports", "hospital.admit", "hospital.beds", "hospital.investigate"];
export const HOSPITAL_PERMISSION_LABEL = {
  "hospital.view": "Search patients and see the queue", "hospital.register": "Register patients and book visits", "hospital.bill": "Collect fees and see receipts",
  "hospital.manage": "Doctors, fees, team, patient export and erase", "hospital.void": "Void receipts", "hospital.clinical": "Read clinical records",
  "hospital.consult": "Record consultations and prescriptions, move the queue", "hospital.nursing": "Record nursing care", "hospital.pharmacy": "Dispense and manage medicines",
  "hospital.reports": "Hospital-wide reports", "hospital.admit": "Admit, transfer and discharge inpatients, set bed status", "hospital.beds": "Set up wards, rooms and beds", "hospital.investigate": "Carry out laboratory and imaging orders and record their results"
};
export const HOSPITAL_ROLE_PERMISSIONS = {
  receptionist:     ["hospital.view", "hospital.register", "hospital.bill", "hospital.admit"],
  doctor:           ["hospital.view", "hospital.clinical", "hospital.consult", "hospital.admit"],
  nurse:            ["hospital.view", "hospital.clinical", "hospital.nursing", "hospital.admit"],
  accountant:       ["hospital.view", "hospital.bill", "hospital.reports"],
  pharmacist:       ["hospital.view", "hospital.pharmacy"],
  lab_technician:   ["hospital.view", "hospital.investigate"],
  hospital_manager: ["hospital.view", "hospital.register", "hospital.bill", "hospital.manage", "hospital.void", "hospital.reports", "hospital.admit", "hospital.beds"]
};
export const HOSPITAL_ROLES = Object.keys(HOSPITAL_ROLE_PERMISSIONS);
export const HOSPITAL_ROLE_LABEL = {
  receptionist: "Receptionist", doctor: "Doctor", nurse: "Nurse", accountant: "Accountant", pharmacist: "Pharmacist",
  lab_technician: "Laboratory technician", hospital_manager: "Hospital manager", admin: "Administrator", owner: "Owner"
};
// The platform role stored alongside, so existing screens and rules keep recognising the person.
export const HOSPITAL_BASE_ROLE = { receptionist: "cashier", accountant: "cashier", hospital_manager: "manager", doctor: "staff", nurse: "staff", pharmacist: "staff", lab_technician: "staff" };

// The platform roles that already work in a hospital gain the new read permission, and the ones that run it gain the rest.
for (const role of ["cashier", "staff"]) PERMISSIONS[role].push("hospital.view");
for (const role of ["owner", "admin"]) PERMISSIONS[role].push("hospital.view", "hospital.clinical", "hospital.consult", "hospital.nursing", "hospital.pharmacy", "hospital.reports", "hospital.admit", "hospital.beds", "hospital.investigate");
PERMISSIONS.manager.push("hospital.view", "hospital.reports", "hospital.admit", "hospital.beds");

/** Permission check for hospital screens and routes: a valid hospitalRole decides; otherwise the platform role does. */
export function hospitalCan(role, hospitalRole, permission) {
  const base = normalizeRole(role);
  if (base === "owner" || base === "admin") return can(base, permission);
  if (hospitalRole && HOSPITAL_ROLE_PERMISSIONS[hospitalRole]) return HOSPITAL_ROLE_PERMISSIONS[hospitalRole].includes(permission);
  return can(base, permission);
}
export const hospitalRoleName = (role, hospitalRole) => HOSPITAL_ROLE_LABEL[hospitalRole] || HOSPITAL_ROLE_LABEL[normalizeRole(role)] || normalizeRole(role);
