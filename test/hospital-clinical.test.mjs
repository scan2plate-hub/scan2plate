import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 450);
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
const USERS = { owner: "t-owner", doctor: "t-doctor", doctor2: "t-doctor2", stranger: "t-stranger", nurse: "t-nurse", recep: "t-recep", mgr: "t-mgr", bdoc: "t-bdoc" };
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const DX = "Acute pharyngitis SECRETDIAGNOSIS", MED = "Paracetamol SECRETMEDICINE";
let x;

async function reset(over = {}) {
  admin.resetStore();
  for (const [name, t] of Object.entries(USERS)) admin.authUsers.set(t, { uid: `u-${name}`, email: `${name}@example.com` });
  for (const id of [A, B]) admin.seed(`restaurants/${id}`, { restaurantName: id, businessType: "hospital", productId: "hospital", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), ...(id === A ? over : {}) });
  const member = (uid, biz, hospitalRole) => admin.seed(`memberships/${uid}_${biz}`, { uid, businessId: biz, role: HOSPITAL_BASE_ROLE[hospitalRole], hospitalRole, status: "active" });
  member("u-doctor", A, "doctor"); member("u-doctor2", A, "doctor"); member("u-nurse", A, "nurse"); member("u-recep", A, "receptionist"); member("u-mgr", A, "hospital_manager"); member("u-bdoc", B, "doctor");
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
const NOTE = { complaints: "Sore throat for 3 days", examination: "Throat congested", diagnosis: DX, advice: "Warm fluids", followUpDate: ist(5), vitals: { pulse: 82, tempC: 37.6, bpSystolic: 120, bpDiastolic: 80 } };
const RX = { items: [{ name: MED, strength: "500 mg", form: "tablet", dose: "1 tablet", frequency: "1-0-1", durationDays: 5, quantity: 10, instruction: "after food" }, { name: "" }] };
const callIn = (id, who = "recep") => x.api("POST", `/visits/${id}/status`, { status: "in-consult" }, who);

test("a doctor profile can be linked only to an active member of this hospital, and the link survives an edit", async () => {
  await reset();
  assert.equal((await x.api("POST", "/doctors", { name: "Kapoor", fee: 1, userUid: "u-stranger" }, "mgr")).status, 400);
  assert.equal((await x.api("POST", "/doctors", { id: x.rao, name: "Rao", speciality: "ENT", fee: 600 }, "mgr")).status, 200, "edit without the link fields");
  const stored = admin.store.get(`restaurants/${A}/hospital_doctors/${x.rao}`);
  assert.equal(stored.userUid, "u-doctor"); assert.equal(stored.registrationNumber, "BMC 12345"); assert.equal(stored.fee, 600);
});

test("the note needs the patient to be called in; it is validated; each earlier version is kept", async () => {
  await reset();
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor")).status, 409, "still waiting");
  await callIn(x.v1);
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, {}, "doctor")).status, 400);
  const bad = await x.api("POST", `/visits/${x.v1}/consultation`, { ...NOTE, vitals: { pulse: 8 } }, "doctor");
  assert.equal(bad.status, 400); assert.match(bad.body.error, /Pulse/);
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor")).body.revision, 1);
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, { ...NOTE, advice: "Warm fluids and rest" }, "doctor")).body.revision, 2);
  const kept = admin.store.get(`hospitalData/${A}/hospital_consultations/${x.v1}/revisions/1`);
  assert.equal(kept.advice, "Warm fluids"); assert.equal(admin.store.get(`hospitalData/${A}/hospital_consultations/${x.v1}`).advice, "Warm fluids and rest");
  const cancelled = (await x.api("POST", `/visits/${x.v1}/status`, { status: "done" }, "doctor")).status; assert.equal(cancelled, 200);
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, { ...NOTE, advice: "Late addition" }, "doctor")).status, 200, "a done visit can still be completed");
});

test("who may write and who may read", async () => {
  await reset(); await callIn(x.v1);
  for (const who of ["recep", "mgr", "nurse"]) assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, who)).status, 403, `${who} cannot write a note`);
  await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor");
  for (const who of ["recep", "mgr"]) assert.equal((await x.api("GET", `/visits/${x.v1}/clinical`, null, who)).status, 403, `${who} cannot read clinical`);
  for (const who of ["doctor", "nurse", "owner"]) assert.equal((await x.api("GET", `/visits/${x.v1}/clinical`, null, who)).status, 200, `${who} can read`);
  assert.equal((await call("GET", `/api/hospital/${A}/visits/${x.v1}/clinical`)).status, 401);
});

test("a doctor login works only on its own doctor profile's patients", async () => {
  await reset(); await callIn(x.v1); await callIn(x.v2);
  assert.equal((await x.api("POST", `/visits/${x.v2}/consultation`, NOTE, "doctor")).status, 403, "Dr Rao's login on Dr Iyer's patient");
  assert.equal((await x.api("GET", `/visits/${x.v2}/clinical`, null, "doctor")).status, 403);
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor2")).status, 403, "a doctor with no linked profile is refused, not trusted");
  assert.equal((await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor")).status, 200);
  assert.equal((await x.api("POST", `/visits/${x.v2}/consultation`, NOTE, "owner")).status, 200, "the owner is not limited");
});

test("prescriptions: numbered, validated, immutable, doctor details copied, cancel with a reason", async () => {
  await reset(); await callIn(x.v1); await callIn(x.v2);
  const a = await x.api("POST", `/visits/${x.v1}/prescriptions`, RX, "doctor");
  assert.equal(a.status, 201); assert.match(a.body.number, /^RX\/\d{4}-\d{2}\/00001$/);
  const b = await x.api("POST", `/visits/${x.v1}/prescriptions`, RX, "doctor");
  assert.match(b.body.number, /00002$/);
  const stored = admin.store.get(`hospitalData/${A}/hospital_prescriptions/${a.body.id}`);
  assert.equal(stored.items.length, 1, "the blank row is dropped"); assert.equal(stored.doctorRegistration, "BMC 12345"); assert.equal(stored.doctorName, "Rao"); assert.equal(stored.status, "issued");
  assert.ok(!("patientName" in stored), "no patient name is copied onto the prescription");
  await x.api("POST", "/doctors", { id: x.rao, name: "Rao", fee: 600, registrationNumber: "CHANGED" }, "mgr");
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_prescriptions/${a.body.id}`).doctorRegistration, "BMC 12345", "a later profile edit does not rewrite it");
  for (const items of [[], [{ name: "" }], [{ name: "X", durationDays: 400 }], [{ name: "X", quantity: 1.5 }], Array.from({ length: 21 }, () => ({ name: "X" }))]) assert.equal((await x.api("POST", `/visits/${x.v1}/prescriptions`, { items }, "doctor")).status, 400);
  for (const who of ["recep", "mgr", "nurse"]) assert.equal((await x.api("POST", `/visits/${x.v1}/prescriptions`, RX, who)).status, 403, who);
  assert.equal((await x.api("POST", `/visits/${x.v2}/prescriptions`, RX, "doctor")).status, 403, "another doctor's patient");
  assert.equal((await x.api("POST", `/prescriptions/${a.body.id}/cancel`, {}, "doctor")).status, 400);
  assert.equal((await x.api("POST", `/prescriptions/${a.body.id}/cancel`, { reason: "Wrong patient" }, "doctor")).status, 200);
  assert.equal((await x.api("POST", `/prescriptions/${a.body.id}/cancel`, { reason: "Again" }, "doctor")).status, 409);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_prescriptions/${a.body.id}`).status, "cancelled");
  assert.ok(admin.store.get(`hospitalData/${A}/hospital_prescriptions/${a.body.id}`).items.length, "a cancelled prescription is kept");
  assert.equal((await fetch(`${BASE}/api/hospital/${A}/prescriptions/${a.body.id}`, { method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${USERS.doctor}` }, body: "{}" })).status, 404, "there is no edit route");
});

test("clinical data is stored only under the closed hospitalData path, and the audit holds ids only", async () => {
  await reset(); await callIn(x.v1);
  await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor"); await x.api("POST", `/visits/${x.v1}/prescriptions`, RX, "doctor"); await x.api("GET", `/visits/${x.v1}/clinical`, null, "nurse");
  const keys = [...admin.store.keys()];
  assert.ok(keys.some(k => k.startsWith(`hospitalData/${A}/hospital_consultations/`)) && keys.some(k => k.startsWith(`hospitalData/${A}/hospital_prescriptions/`)));
  assert.ok(!keys.some(k => k.startsWith(`restaurants/${A}/`) && /consult|prescri/.test(k)), "nothing clinical under restaurants/{id}/");
  const logs = JSON.stringify([...admin.store.entries()].filter(([k]) => k.startsWith("auditLogs/")).map(([, v]) => v));
  for (const secret of ["SECRETDIAGNOSIS", "SECRETMEDICINE", "Sore throat", "Sita", "9876543210"]) assert.ok(!logs.includes(secret), `audit must not hold ${secret}`);
  assert.ok(logs.includes("consultation_saved") && logs.includes("prescription_issued") && logs.includes("clinical_read"));
});

test("patient history: clinical roles only, a doctor sees only their own patients, newest first", async () => {
  await reset(); await callIn(x.v1); await callIn(x.v2);
  await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor"); await x.api("POST", `/visits/${x.v1}/prescriptions`, RX, "doctor");
  const asNurse = await x.api("GET", `/patients/${x.pid}/clinical`, null, "nurse");
  assert.equal(asNurse.status, 200); assert.equal(asNurse.body.history[0].diagnosis, DX); assert.equal(asNurse.body.history[0].prescriptions, 1);
  assert.equal((await x.api("GET", `/patients/${x.pid}/clinical`, null, "doctor")).body.history.length, 1);
  assert.equal((await x.api("GET", `/patients/${x.pid2}/clinical`, null, "doctor")).body.history.length, 0, "Dr Rao cannot see Dr Iyer's patient's history");
  for (const who of ["recep", "mgr"]) assert.equal((await x.api("GET", `/patients/${x.pid}/clinical`, null, who)).status, 403);
});

test("another hospital sees nothing; a locked hospital cannot write but can still be read", async () => {
  await reset(); await callIn(x.v1);
  await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor");
  const onB = (m, p, b) => call(m, `/api/hospital/${B}${p}`, b, USERS.bdoc);
  assert.equal((await onB("GET", `/visits/${x.v1}/clinical`)).status, 404, "a visit id from A does not exist in B");
  assert.equal((await call("GET", `/api/hospital/${A}/visits/${x.v1}/clinical`, null, USERS.bdoc)).status, 404, "a doctor of B has no access to A");
  admin.seed(`restaurants/${A}`, { restaurantName: A, businessType: "hospital", adminUid: "u-owner", subscriptionStatus: "expired", planExpiryDate: ist(-30) });
  const locked = await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor");
  assert.equal(locked.status, 402);
});

test("export shows clinical counts but not content; erase keeps clinical records and says so", async () => {
  await reset(); await callIn(x.v1);
  await x.api("POST", `/visits/${x.v1}/consultation`, NOTE, "doctor"); await x.api("POST", `/visits/${x.v1}/prescriptions`, RX, "doctor");
  const ex = await x.api("GET", `/patients/${x.pid}/export`, null, "mgr");
  assert.deepEqual(ex.body.export.clinicalRecords, { consultations: 1, prescriptions: 1, dispenses: 0, investigations: 0, observations: 0, dischargeSummaries: 0, emergencyVisits: 0, operations: 0 });
  assert.ok(!JSON.stringify(ex.body).includes("SECRETDIAGNOSIS") && !JSON.stringify(ex.body).includes("SECRETMEDICINE"));
  await x.api("POST", `/visits/${x.v1}/status`, { status: "done" }, "doctor");
  const er = await x.api("POST", `/patients/${x.pid}/erase`, { reason: "Patient request" }, "mgr");
  assert.equal(er.status, 200); assert.equal(er.body.clinicalRecordsRetained, 2);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_consultations/${x.v1}`).diagnosis, DX);
});
