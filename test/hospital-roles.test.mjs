import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { hospitalCan, HOSPITAL_ROLES, HOSPITAL_BASE_ROLE, HOSPITAL_PERMISSIONS, HOSPITAL_ROLE_PERMISSIONS, ASSIGNABLE_ROLES, can } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 400);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));
const admin = await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }
const call = (method, path, body, token) => fetch(`${BASE}${path}`, {
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

const A = "RST_HOSP_AAAA", B = "RST_HOSP_BBBB", LAB = "RST_LAB_CCCC";
const USERS = { owner: "t-owner", doctor: "t-doctor", nurse: "t-nurse", recep: "t-recep", acct: "t-acct", pharm: "t-pharm", mgr: "t-mgr", plain: "t-plain", otherDoc: "t-otherdoc" };
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

function reset() {
  admin.resetStore();
  for (const [name, t] of Object.entries(USERS)) admin.authUsers.set(t, { uid: `u-${name}`, email: `${name}@example.com` });
  for (const [id, type] of [[A, "hospital"], [B, "hospital"], [LAB, "laboratory"]]) {
    admin.seed(`restaurants/${id}`, { restaurantName: id, businessType: type, productId: type, adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200) });
  }
  const member = (uid, biz, role, hospitalRole) => admin.seed(`memberships/${uid}_${biz}`, { uid, businessId: biz, role, status: "active", ...(hospitalRole ? { hospitalRole } : {}) });
  member("u-doctor", A, HOSPITAL_BASE_ROLE.doctor, "doctor");
  member("u-nurse", A, HOSPITAL_BASE_ROLE.nurse, "nurse");
  member("u-recep", A, HOSPITAL_BASE_ROLE.receptionist, "receptionist");
  member("u-acct", A, HOSPITAL_BASE_ROLE.accountant, "accountant");
  member("u-pharm", A, HOSPITAL_BASE_ROLE.pharmacist, "pharmacist");
  member("u-mgr", A, HOSPITAL_BASE_ROLE.hospital_manager, "hospital_manager");
  member("u-plain", A, "staff");                 // an existing front-desk person, no hospital role
  member("u-otherdoc", B, HOSPITAL_BASE_ROLE.doctor, "doctor");
}
const api = (method, path, body, who) => call(method, `/api/hospital/${A}${path}`, body, USERS[who]);

test("the hospital role matrix: each role holds only what the brief gives it", () => {
  const holds = role => HOSPITAL_PERMISSIONS.filter(p => hospitalCan("staff", role, p));
  assert.deepEqual(holds("doctor"), ["hospital.view", "hospital.clinical", "hospital.consult", "hospital.admit"]);
  assert.deepEqual(holds("nurse"), ["hospital.view", "hospital.clinical", "hospital.nursing", "hospital.admit"]);
  assert.deepEqual(holds("receptionist"), ["hospital.view", "hospital.register", "hospital.bill", "hospital.admit"]);
  assert.deepEqual(holds("accountant"), ["hospital.view", "hospital.bill", "hospital.reports"]);
  assert.deepEqual(holds("pharmacist"), ["hospital.view", "hospital.pharmacy"]);
  assert.deepEqual(holds("lab_technician"), ["hospital.view", "hospital.investigate"]);
  assert.deepEqual(["receptionist", "doctor", "nurse", "accountant", "pharmacist", "hospital_manager"].map(r => hospitalCan("staff", r, "hospital.investigate")), [false, false, false, false, false, false], "only the technician records results");
  assert.equal(hospitalCan("staff", "accountant", "hospital.admit"), false, "accounts do not admit patients");
  assert.equal(hospitalCan("staff", "pharmacist", "hospital.beds"), false);
  assert.deepEqual(["receptionist", "doctor", "nurse"].map(r => hospitalCan("staff", r, "hospital.beds")), [false, false, false], "only the manager builds wards");
  assert.equal(hospitalCan("staff", "hospital_manager", "hospital.beds"), true);
  assert.equal(hospitalCan("staff", "hospital_manager", "hospital.clinical"), false, "running the hospital is not reading clinical records");
  for (const p of ["hospital.manage", "hospital.void", "hospital.reports", "hospital.register"]) assert.equal(hospitalCan("manager", "hospital_manager", p), true, p);
  for (const role of HOSPITAL_ROLES) assert.equal(hospitalCan("staff", role, "hospital.manage"), role === "hospital_manager", `${role} manage`);
});

test("owner and admin keep every hospital permission; a person with no hospital role keeps exactly what they had", () => {
  for (const base of ["owner", "admin"]) for (const p of HOSPITAL_PERMISSIONS) assert.equal(hospitalCan(base, "doctor", p), true, `${base} ${p}`);
  assert.deepEqual(["hospital.register", "hospital.view"].map(p => hospitalCan("staff", "", p)), [true, true]);
  for (const p of ["hospital.bill", "hospital.manage", "hospital.void", "hospital.clinical", "hospital.consult"]) assert.equal(hospitalCan("staff", "", p), false, `plain staff ${p}`);
  assert.equal(hospitalCan("cashier", "", "hospital.bill"), true);
  assert.equal(hospitalCan("cashier", "", "hospital.clinical"), false);
  assert.equal(hospitalCan("waiter", "", "hospital.view"), false);
  assert.equal(hospitalCan("staff", "not-a-role", "hospital.clinical"), false, "an unknown hospital role grants nothing extra");
});

test("every hospital role maps to a real, assignable platform role, and no role can reach owner", () => {
  for (const role of HOSPITAL_ROLES) { assert.ok(ASSIGNABLE_ROLES.includes(HOSPITAL_BASE_ROLE[role]), role); assert.notEqual(HOSPITAL_BASE_ROLE[role], "owner"); assert.notEqual(HOSPITAL_BASE_ROLE[role], "admin"); }
  assert.deepEqual(Object.keys(HOSPITAL_ROLE_PERMISSIONS).sort(), Object.keys(HOSPITAL_BASE_ROLE).sort());
  assert.equal(can("staff", "hospital.clinical"), false);
});

test("the API enforces the roles on the server", async () => {
  reset();
  const PAT = { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34, consent: true };
  // a doctor can look but not register, book, bill or manage
  assert.equal((await api("GET", "/patients?q=si", null, "doctor")).status, 200);
  assert.equal((await api("POST", "/patients", PAT, "doctor")).status, 403);
  assert.equal((await api("POST", "/doctors", { name: "X", fee: 1 }, "doctor")).status, 403);
  assert.equal((await api("GET", "/bills", null, "doctor")).status, 403);
  // a nurse cannot bill; a pharmacist cannot register or see receipts
  assert.equal((await api("GET", "/bills", null, "nurse")).status, 403);
  assert.equal((await api("POST", "/patients", PAT, "pharm")).status, 403);
  assert.equal((await api("GET", "/bills", null, "pharm")).status, 403);
  // a receptionist registers and sees receipts, but cannot void or manage
  const made = await api("POST", "/patients", PAT, "recep"); assert.equal(made.status, 201);
  assert.equal((await api("GET", "/bills", null, "recep")).status, 200);
  assert.equal((await api("POST", "/bills/x/void", { reason: "test" }, "recep")).status, 403);
  assert.equal((await api("POST", "/doctors", { name: "X", fee: 1 }, "recep")).status, 403);
  // an accountant sees receipts but cannot register
  assert.equal((await api("GET", "/bills", null, "acct")).status, 200);
  assert.equal((await api("POST", "/patients", PAT, "acct")).status, 403);
  // the hospital manager runs the hospital
  assert.equal((await api("POST", "/doctors", { name: "Rao", speciality: "ENT", fee: 500 }, "mgr")).status, 201);
  // a person with only a platform role behaves exactly as before
  assert.equal((await api("GET", "/patients?q=si", null, "plain")).status, 200);
  assert.equal((await api("POST", "/doctors", { name: "Y", fee: 1 }, "plain")).status, 403);
});

test("a doctor may move a visit through the queue but may not book one", async () => {
  reset();
  const dr = (await api("POST", "/doctors", { name: "Rao", speciality: "ENT", fee: 500, userUid: "u-doctor" }, "mgr")).body.id;
  const pid = (await api("POST", "/patients", { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34, consent: true }, "recep")).body.id;
  const visit = (await api("POST", "/visits", { patientId: pid, doctorId: dr }, "recep")).body;
  assert.equal((await api("POST", "/visits", { patientId: pid, doctorId: dr }, "doctor")).status, 403);
  assert.equal((await api("POST", `/visits/${visit.id}/status`, { status: "in-consult" }, "doctor")).status, 200);
  assert.equal((await api("POST", `/visits/${visit.id}/status`, { status: "done" }, "nurse")).status, 403);
});

test("a role in one hospital gives nothing in another, or in a laboratory", async () => {
  reset();
  const other = (method, path, who) => call(method, `/api/hospital/${B}${path}`, null, USERS[who]);
  assert.equal((await other("GET", "/patients?q=si", "doctor")).status, 404, "doctor of A has no access to B");
  assert.equal((await call("GET", `/api/hospital/${A}/patients?q=si`, null, USERS.otherDoc)).status, 404, "doctor of B has no access to A");
  assert.equal((await call("GET", `/api/hospital/${LAB}/patients?q=si`, null, USERS.doctor)).status, 404, "a hospital route does not open a laboratory");
});

test("the audit log records the hospital role", async () => {
  reset();
  await api("POST", "/patients", { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34, consent: true }, "recep");
  const logs = [...admin.store.entries()].filter(([k]) => k.startsWith("auditLogs/")).map(([, v]) => v);
  assert.ok(logs.some(l => l.action === "patient_registered" && l.hospitalRole === "receptionist"));
  assert.ok(!JSON.stringify(logs).includes("Sita"), "no patient name in the log");
});

test("adding a member: a hospital role is stored beside a platform role, and only for a hospital", async () => {
  reset();
  admin.knownAuthEmails.set("newdoc@example.com", "u-newdoc");
  const url = id => `/api/platform/businesses/${id}/members`;
  const add = await call("POST", url(A), { email: "newdoc@example.com", hospitalRole: "doctor" }, USERS.owner);
  assert.equal(add.status, 201); assert.equal(add.body.member.role, "staff"); assert.equal(add.body.member.hospitalRole, "doctor");
  const stored = admin.store.get(`memberships/u-newdoc_${A}`);
  assert.equal(stored.role, "staff"); assert.equal(stored.hospitalRole, "doctor");
  assert.equal((await call("POST", url(A), { email: "newdoc@example.com", hospitalRole: "surgeon" }, USERS.owner)).status, 400);
  assert.equal((await call("POST", url(LAB), { email: "newdoc@example.com", hospitalRole: "doctor" }, USERS.owner)).status, 400, "not for a laboratory");
  assert.equal((await call("POST", url(A), { email: "newdoc@example.com", hospitalRole: "doctor" }, USERS.doctor)).status, 403, "a doctor cannot add people");
  const list = await call("GET", url(A), null, USERS.owner);
  assert.equal(list.body.members.find(m => m.uid === "u-newdoc").hospitalRole, "doctor");
  const mine = await call("GET", "/api/platform/me/businesses", null, USERS.doctor);
  assert.equal(mine.body.businesses.find(b => b.id === A).hospitalRole, "doctor");
});
