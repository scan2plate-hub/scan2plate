import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 550);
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
const USERS = { pharm: "t-pharm", owner: "t-owner", doctor: "t-doctor", doctor2: "t-doctor2", stranger: "t-stranger", nurse: "t-nurse", recep: "t-recep", mgr: "t-mgr", bdoc: "t-bdoc" };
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
const DX2 = "Typhoid SECRETDX";
const USERS2 = 0;

const bedOf = id => admin.store.get(`hospitalData/${A}/hospital_beds/${id}`);
async function ward(o = {}) {
  const w = (await x.api("POST", "/wards", { name: "General ward", gender: "any", bedChargePerDay: 1000, ...o }, "mgr")).body.id;
  const b1 = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr")).body.id;
  const b2 = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-2", bedChargePerDay: 0 }, "mgr")).body.id;
  return { w, b1, b2 };
}
const admit = (bedId, patientId = x.pid, who = "recep", more = {}) => x.api("POST", "/admissions", { patientId, bedId, doctorId: x.rao, ...more }, who);

test("wards, rooms and beds: set up by those allowed, validated, no duplicate bed numbers, a bed never starts occupied", async () => {
  await reset();
  assert.equal((await x.api("POST", "/wards", { name: "X" }, "recep")).status, 403, "reception cannot build wards");
  assert.equal((await x.api("POST", "/wards", { name: "A" }, "mgr")).status, 400);
  const { w, b1 } = await ward();
  assert.equal((await x.api("POST", "/beds", { wardId: w, bedNo: "g-1" }, "mgr")).status, 409, "same number, any case");
  assert.equal((await x.api("POST", "/beds", { wardId: "nope", bedNo: "Z" }, "mgr")).status, 400);
  const room = (await x.api("POST", "/rooms", { wardId: w, name: "101", roomType: "private", bedChargePerDay: 2500 }, "mgr")).body.id;
  assert.equal((await x.api("POST", "/beds", { wardId: w, roomId: room, bedNo: "R-1" }, "mgr")).status, 201);
  assert.equal((await x.api("POST", "/beds", { id: b1, wardId: w, bedNo: "G-1", status: "occupied", patientName: "Hacker" }, "mgr")).status, 200);
  assert.equal(bedOf(b1).status, "available", "a master edit cannot change status or attach a patient");
  assert.equal(bedOf(b1).patientName, "");
});

test("admit: one transaction takes the bed, numbers the admission and blocks a second admission; a taken bed is refused", async () => {
  await reset(); const { b1, b2 } = await ward();
  assert.equal((await admit(b1, x.pid, "nurse")).status, 201, "nurses may admit");
  assert.equal((await admit(b1, x.pid2, "recep")).status, 409, "bed already taken");
  const a = await admit(b2, x.pid, "recep"); assert.equal(a.status, 409, "patient already admitted"); assert.match(a.body.error || a.body.message || "", /already admitted/);
  const list = (await x.api("GET", "/admissions", null, "recep")).body.admissions;
  assert.equal(list.length, 1); assert.match(list[0].admissionNo, /^ADM\/\d{4}-\d{2}\/00001$/); assert.equal(list[0].patientName, "Sita Devi"); assert.equal(bedOf(b1).status, "occupied");
  assert.equal((await x.api("POST", "/admissions", { patientId: x.pid2, bedId: b2, doctorId: "nope" }, "recep")).status, 400);
  assert.equal((await admit(b2, x.pid2, "recep")).body.admissionNo.endsWith("00002"), true);
});

test("two people admitting to the same bed at the same moment: exactly one wins", async () => {
  await reset(); const { b1 } = await ward();
  const results = await Promise.all([admit(b1, x.pid, "recep"), admit(b1, x.pid2, "nurse"), admit(b1, x.pid2, "mgr")]);
  assert.equal(results.filter(r => r.status === 201).length, 1, JSON.stringify(results.map(r => r.status)));
  assert.equal((await x.api("GET", "/admissions", null, "recep")).body.admissions.length, 1);
});

test("a gendered ward refuses the other gender; a blocked, cleaning or out-of-service bed cannot be used", async () => {
  await reset(); const { w, b1, b2 } = await ward({ name: "Female ward", gender: "female" });
  assert.equal((await admit(b1, x.pid2)).status, 409, "a man into a female ward");
  assert.equal((await x.api("POST", `/beds/${b2}/status`, { status: "blocked" }, "recep")).status, 400, "blocking needs a reason");
  assert.equal((await x.api("POST", `/beds/${b2}/status`, { status: "blocked", reason: "Broken rail" }, "recep")).status, 200);
  assert.equal((await admit(b2, x.pid)).status, 409);
  assert.equal((await x.api("POST", `/beds/${b2}/status`, { status: "occupied" }, "recep")).status, 400, "occupied only by admitting");
  assert.equal((await admit(b1, x.pid)).status, 201);
  assert.equal((await x.api("POST", `/beds/${b1}/status`, { status: "available" }, "recep")).status, 409, "an occupied bed cannot be freed by hand");
  assert.equal((await x.api("POST", "/beds", { id: b1, wardId: w, bedNo: "G-1", active: false }, "mgr")).status, 409, "nor taken out of service");
});

test("transfer moves the patient, frees the old bed for cleaning, keeps a history, and refuses a taken bed", async () => {
  await reset(); const { b1, b2 } = await ward();
  const id = (await admit(b1)).body.id;
  assert.equal((await x.api("POST", `/admissions/${id}/transfer`, { toBedId: b2 }, "nurse")).status, 400, "a reason is needed");
  assert.equal((await x.api("POST", `/admissions/${id}/transfer`, { toBedId: b1, reason: "same" }, "nurse")).status, 409);
  await admit(b2, x.pid2);
  assert.equal((await x.api("POST", `/admissions/${id}/transfer`, { toBedId: b2, reason: "Needs a quieter bed" }, "nurse")).status, 409, "target taken");
  const { b1: c1 } = await ward({ name: "Second ward" });
  assert.equal((await x.api("POST", `/admissions/${id}/transfer`, { toBedId: c1, reason: "Needs a quieter bed" }, "nurse")).status, 200);
  assert.equal(bedOf(b1).status, "cleaning"); assert.equal(bedOf(b1).patientName, ""); assert.equal(bedOf(c1).patientName, "Sita Devi");
  const one = (await x.api("GET", `/admissions/${id}`, null, "recep")).body;
  assert.deepEqual(one.events.map(e => e.kind), ["admission", "transfer"]); assert.equal(one.admission.bedNo, "G-1");
});

test("discharge releases the bed to cleaning, lets the patient be admitted again, and cannot happen twice", async () => {
  await reset(); const { b1, b2 } = await ward();
  const id = (await admit(b1)).body.id;
  assert.equal((await x.api("POST", `/admissions/${id}/discharge`, { dischargeType: "lama" }, "recep")).status, 400, "a note is needed for LAMA");
  assert.equal((await x.api("POST", `/admissions/${id}/discharge`, { dischargeType: "discharged" }, "recep")).status, 200);
  assert.equal(bedOf(b1).status, "cleaning"); assert.equal((await x.api("POST", `/admissions/${id}/discharge`, { dischargeType: "discharged" }, "recep")).status, 409);
  assert.equal((await x.api("POST", `/admissions/${id}/transfer`, { toBedId: b2, reason: "late" }, "recep")).status, 409, "a discharged patient cannot be transferred");
  assert.equal((await x.api("GET", "/admissions", null, "recep")).body.admissions.length, 0);
  assert.equal((await admit(b2)).status, 201, "readmission works");
});

test("the bed board counts occupancy against usable beds and shows names only to people who may see the hospital", async () => {
  await reset(); const { b1, b2 } = await ward();
  await admit(b1); await x.api("POST", `/beds/${b2}/status`, { status: "blocked", reason: "Repair" }, "recep");
  assert.equal((await x.api("GET", "/beds/board", null, "pharm")).status, 404, "not a member");
  const ok = (await x.api("GET", "/beds/board", null, "nurse")).body;
  assert.deepEqual([ok.totals.total, ok.totals.occupied, ok.totals.blocked, ok.totals.occupancyPercent], [2, 1, 1, 100]);
  assert.equal(ok.wards[0].beds[0].patientName, "Sita Devi");
  assert.equal((await x.api("GET", "/beds/board", null, "stranger")).status, 404);
});

test("discharge summary: a doctor writes it, versions are kept, other doctors and non-clinical roles are refused", async () => {
  await reset(); const { b1 } = await ward();
  const id = (await admit(b1)).body.id;
  assert.equal((await x.api("POST", `/admissions/${id}/discharge-summary`, {}, "doctor")).status, 400);
  assert.equal((await x.api("POST", `/admissions/${id}/discharge-summary`, { finalDiagnosis: DX2 }, "recep")).status, 403);
  assert.equal((await x.api("POST", `/admissions/${id}/discharge-summary`, { finalDiagnosis: DX2, advice: "Rest" }, "doctor")).status, 200);
  assert.equal((await x.api("POST", `/admissions/${id}/discharge-summary`, { finalDiagnosis: DX2, advice: "Rest more" }, "doctor")).body.revision, 2);
  assert.ok(admin.store.get(`hospitalData/${A}/hospital_discharge_summaries/${id}/revisions/1`), "first version kept");
  assert.equal((await x.api("GET", `/admissions/${id}/clinical`, null, "nurse")).body.summary.advice, "Rest more");
  assert.equal((await x.api("GET", `/admissions/${id}/clinical`, null, "recep")).status, 403);
  const other = (await admit((await ward({ name: "W2" })).b1, x.pid2, "recep", { doctorId: x.iyer })).body.id;
  assert.equal((await x.api("GET", `/admissions/${other}/clinical`, null, "doctor")).status, 403, "not Dr Rao's patient");
});

test("nothing leaks: audit logs hold ids only, other hospitals see nothing, the browser cannot read the closed paths", async () => {
  await reset(); const { b1 } = await ward();
  const id = (await admit(b1)).body.id; await x.api("POST", `/admissions/${id}/discharge-summary`, { finalDiagnosis: DX2 }, "doctor");
  await x.api("GET", "/admissions", null, "recep"); await x.api("GET", "/beds/board", null, "recep");
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data));
  for (const secret of ["Sita Devi", "SECRETDX", "Ramesh"]) assert.ok(!logs.includes(secret), `${secret} must not be in audit logs`);
  assert.ok(logs.includes("patient_admitted"));
  assert.equal((await call("GET", `/api/hospital/${B}/admissions`, null, USERS.doctor)).status, 404, "a member of A opens nothing of B");
  assert.equal((await call("GET", `/api/hospital/${A}/admissions`, null, USERS.bdoc)).status, 404);
  assert.ok(![...admin.store.keys()].some(k => k.startsWith(`restaurants/${A}/hospital_admissions`) || k.startsWith(`restaurants/${A}/hospital_beds`)), "closed data is not under the browser-readable path");
});

test("an expired subscription locks the hospital's screens like every other part (data is kept, not deleted)", async () => {
  await reset({ subscriptionStatus: "expired", planExpiryDate: ist(-40) });
  assert.equal((await x.api("POST", "/wards", { name: "General ward" }, "mgr")).status, 402);
  assert.equal((await x.api("GET", "/admissions", null, "recep")).status, 402, "the same lock as patients and visits");
});
