import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 850);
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

const A = "RST_HOSP_AAAA", B = "RST_HOSP_BBBB";
const USERS = { sup: "t-sup", newowner: "t-newowner", acct: "t-acct", pharm: "t-pharm", owner: "t-owner", doctor: "t-doctor", doctor2: "t-doctor2", stranger: "t-stranger", nurse: "t-nurse", recep: "t-recep", mgr: "t-mgr", bdoc: "t-bdoc" };
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const DX = "Acute pharyngitis SECRETDIAGNOSIS", MED = "Paracetamol SECRETMEDICINE";
let x;

async function reset(over = {}) {
  admin.resetStore();
  for (const [name, t] of Object.entries(USERS)) admin.authUsers.set(t, { uid: `u-${name}`, email: `${name}@example.com` });
  for (const id of [A, B]) admin.seed(`restaurants/${id}`, { restaurantName: id, businessType: "hospital", productId: "hospital", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), ...(id === A ? over : {}) });
  const member = (uid, biz, hospitalRole) => admin.seed(`memberships/${uid}_${biz}`, { uid, businessId: biz, role: HOSPITAL_BASE_ROLE[hospitalRole], hospitalRole, status: "active" });
  member("u-doctor", A, "doctor"); member("u-acct", A, "accountant"); member("u-doctor2", A, "doctor"); member("u-nurse", A, "nurse"); member("u-recep", A, "receptionist"); member("u-mgr", A, "hospital_manager"); member("u-bdoc", B, "doctor");
  const api = (m, p, b, w) => call(m, `/api/hospital/${A}${p}`, b, USERS[w]);
  // Dr Rao is linked to doctor 1's login, Dr Iyer to nobody.
  const rao = (await api("POST", "/doctors", { name: "Rao", speciality: "ENT", fee: 500, registrationNumber: "BMC 12345", userUid: "u-doctor" }, "mgr")).body.id;
  const iyer = (await api("POST", "/doctors", { name: "Iyer", speciality: "Ortho", fee: 800 }, "mgr")).body.id;
  const pid = (await api("POST", "/patients", { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34, consent: true }, "recep")).body.id;
  const pid2 = (await api("POST", "/patients", { name: "Ramesh Kumar", phone: "9876500000", gender: "male", age: 60, consent: true }, "recep")).body.id;
  const v1 = (await api("POST", "/visits", { patientId: pid, doctorId: rao }, "recep")).body.id;
  const v2 = (await api("POST", "/visits", { patientId: pid2, doctorId: iyer }, "recep")).body.id;
  x = { api, rao, iyer, pid, pid2, v1, v2 };
  return x;
}


import { gstinCheckChar } from "../public/js/company-core.js";
const api = (m, p, b, w) => x.api(m, p, b, w);
const gstinWith = first14 => first14 + gstinCheckChar(first14);
const PROFILE = { establishmentType: "nursing_home", registrationNumber: "CEA/BR/2026/0042", registrationAuthority: "District Health Society", declaredBeds: 30, contactName: "Dr Rao", contactPhone: "9876543210" };

test("first-run setup shows what is done and what is still needed; the profile completes the required steps", async () => {
  await reset();
  let s = (await api("GET", "/setup", null, "mgr")).body;
  const by = Object.fromEntries(s.steps.map(t => [t.key, t]));
  assert.equal(by.profile.done, false); assert.equal(by.doctors.done, true, "Dr Rao has a fee"); assert.equal(by.beds.done, false); assert.equal(by.team.done, true, "staff already hold hospital roles");
  assert.equal(s.ready, false); assert.equal(by.beds.required, false); assert.equal(by.profile.required, true);
  assert.equal((await api("POST", "/setup/profile", PROFILE, "mgr")).status, 200);
  s = (await api("GET", "/setup", null, "owner")).body; assert.equal(s.ready, true); assert.equal(s.profile.registrationNumber, "CEA/BR/2026/0042"); assert.equal(s.profile.declaredBeds, 30);
  await api("POST", "/wards", { name: "General" }, "mgr"); const w = admin.readAll(`hospitalData/${A}/hospital_wards`)[0]?.id;
  await api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr");
  assert.equal((await api("GET", "/setup", null, "mgr")).body.steps.find(t => t.key === "beds").done, true);
});

test("the profile is validated: type, registration number, GSTIN check character, beds, phone", async () => {
  await reset();
  const bad = async (patch, why) => assert.equal((await api("POST", "/setup/profile", { ...PROFILE, ...patch }, "mgr")).status, 400, why);
  await bad({ establishmentType: "spa" }, "type"); await bad({ registrationNumber: "" }, "registration number"); await bad({ registrationNumber: "12" }, "too short");
  await bad({ gstin: "10ABVCS4198Q1Z0" }, "wrong check character"); await bad({ gstin: "NOTAGSTIN" }, "shape"); await bad({ declaredBeds: -1 }, "beds"); await bad({ declaredBeds: 2.5 }, "beds"); await bad({ contactPhone: "12345" }, "phone");
  const good = gstinWith("10ABVCS4198Q1Z");
  assert.equal((await api("POST", "/setup/profile", { ...PROFILE, gstin: good }, "mgr")).status, 200);
  assert.equal((await api("GET", "/profile", null, "recep")).body.profile.gstin, good, "receptionists can read the printing details");
  assert.equal((await api("POST", "/setup/profile", { ...PROFILE, gstin: "" }, "mgr")).status, 200, "a GSTIN is optional and can be cleared");
  assert.equal((await api("GET", "/profile", null, "recep")).body.profile.gstin, "");
});

test("who can set up: manager and owner; everyone can read the printing details; other hospitals cannot see it", async () => {
  await reset();
  for (const who of ["recep", "doctor", "nurse", "acct"]) { assert.equal((await api("POST", "/setup/profile", PROFILE, who)).status, 403, who); assert.equal((await api("GET", "/setup", null, who)).status, 403, who); }
  assert.equal((await api("GET", "/profile", null, "nurse")).status, 200); assert.equal((await api("GET", "/profile", null, "nurse")).body.profile, null, "none saved yet");
  assert.equal((await call("GET", `/api/hospital/${B}/setup`, null, USERS.mgr)).status, 404);
  assert.equal((await call("GET", `/api/hospital/${A}/profile`, null, USERS.bdoc)).status, 404);
  await api("POST", "/setup/profile", PROFILE, "mgr");
  assert.ok(!JSON.stringify(admin.readAll("auditLogs").map(l => l.data)).includes("CEA/BR"), "the audit log holds no registration number");
  assert.ok(![...admin.store.keys()].some(k => /^restaurants\/[^/]+\/hospital_settings/.test(k)), "closed path only");
});

test("subscription lifecycle: unpaid blocks everything, payment opens it, expiry blocks again, and no data is lost", async () => {
  await reset();
  await api("POST", "/setup/profile", PROFILE, "mgr");
  const unpaid = { subscriptionStatus: "expired", billingState: "awaiting_first_payment" };
  admin.seed(`restaurants/${A}`, { ...admin.store.get(`restaurants/${A}`), ...unpaid, planExpiryDate: undefined });
  for (const [m, p, w] of [["GET", "/setup", "mgr"], ["GET", "/profile", "recep"], ["GET", "/staff", "mgr"], ["GET", "/emergency", "recep"]]) assert.equal((await api(m, p, null, w)).status, 402, `${p} while unpaid`);
  // what the verified payment does to the business (the same fields the Razorpay webhook writes)
  admin.seed(`restaurants/${A}`, { ...admin.store.get(`restaurants/${A}`), subscriptionStatus: "active", billingState: "active", planExpiryDate: new Date(Date.now() + 30 * 86_400_000) });
  assert.equal((await api("GET", "/setup", null, "mgr")).status, 200, "paid");
  assert.equal((await api("POST", "/patients", { name: "New Patient", phone: "9000000001", gender: "male", age: 40, consent: true }, "recep")).status, 201);
  admin.seed(`restaurants/${A}`, { ...admin.store.get(`restaurants/${A}`), subscriptionStatus: "expired", planExpiryDate: new Date(Date.now() - 2 * 86_400_000) });
  assert.equal((await api("POST", "/patients", { name: "Another", phone: "9000000002", gender: "male", age: 40, consent: true }, "recep")).status, 402, "no new paid work after expiry");
  assert.ok(admin.readAll(`hospitalData/${A}/hospital_patients`).some(p => p.data.name === "New Patient"), "the data is still there");
  admin.seed(`restaurants/${A}`, { ...admin.store.get(`restaurants/${A}`), subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 30 * 86_400_000) });
  assert.equal((await api("GET", "/profile", null, "recep")).body.profile.registrationNumber, "CEA/BR/2026/0042", "renewing brings everything back");
});

test("an owner can create a hospital through the platform only while it is staged, and it starts usable; an ordinary owner cannot yet", async () => {
  await reset();
  admin.seed("superAdmins/u-sup", { uid: "u-sup", active: true });
  admin.authUsers.set(USERS.sup, { uid: "u-sup", email: "boss@example.com" }); admin.authUsers.set(USERS.newowner, { uid: "u-newowner", email: "new@example.com" });
  const create = (who, name) => call("POST", "/api/platform/businesses", { name, productId: "hospital", phone: "9876543210", city: "Darbhanga" }, USERS[who]);
  assert.equal((await create("newowner", "City Care Hospital")).status, 409, "not on sale: ordinary owners are refused");
  assert.equal((await create("sup", "City Care Hospital")).status, 409, "and a super admin too until staging is ticked");
  admin.seed("platformSettings/products", { staging: { hospital: true } });
  assert.equal((await create("newowner", "City Care Hospital")).status, 409, "staging is for super admins only");
  const made = await create("sup", "City Care Hospital"); assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.business.id, mine = (m, p, b) => call(m, `/api/hospital/${id}${p}`, b, USERS.sup);
  assert.equal((await mine("GET", "/setup")).status, 200); assert.equal((await mine("GET", "/setup")).body.ready, false);
  assert.equal((await mine("POST", "/setup/profile", PROFILE)).status, 200);
  assert.equal((await call("GET", `/api/hospital/${id}/setup`, null, USERS.newowner)).status, 404, "another account sees nothing of it");
});
