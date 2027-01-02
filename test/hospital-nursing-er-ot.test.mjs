import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 750);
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


async function setup() {
  await reset();
  const w = (await x.api("POST", "/wards", { name: "General" }, "mgr")).body.id, bed = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr")).body.id;
  const adm = (await x.api("POST", "/admissions", { patientId: x.pid, bedId: bed, doctorId: x.rao }, "recep")).body.id;
  return { adm };
}
const api = (m, p, b, w) => x.api(m, p, b, w);
const OBS = { temperatureC: "37.2", pulse: 88, systolic: 120, diastolic: 80, spo2: 97, note: "Comfortable" };

test("nurses record observations; stored exactly as entered, append-only, no flags or scores", async () => {
  const { adm } = await setup();
  assert.equal((await api("POST", `/admissions/${adm}/observations`, OBS, "recep")).status, 403);
  assert.equal((await api("POST", `/admissions/${adm}/observations`, OBS, "doctor")).status, 403, "doctors read, nurses write");
  assert.equal((await api("POST", `/admissions/${adm}/observations`, {}, "nurse")).status, 400);
  assert.equal((await api("POST", `/admissions/${adm}/observations`, { ...OBS, temperatureC: 370 }, "nurse")).status, 400, "a misplaced decimal is caught");
  assert.equal((await api("POST", `/admissions/${adm}/observations`, { systolic: 80, diastolic: 120 }, "nurse")).status, 400);
  assert.equal((await api("POST", `/admissions/${adm}/observations`, { systolic: 120 }, "nurse")).status, 400, "both BP values or neither");
  assert.equal((await api("POST", `/admissions/${adm}/observations`, OBS, "nurse")).status, 201);
  assert.equal((await api("POST", `/admissions/${adm}/observations`, { pulse: 140 }, "nurse")).status, 201, "an unusual value is stored, not judged");
  const list = (await api("GET", `/admissions/${adm}/observations`, null, "doctor")).body.observations;
  assert.equal(list.length, 2); assert.equal(list.find(o => o.pulse === 88).temperatureC, 37.2);
  assert.ok(!JSON.stringify(list).match(/abnormal|critical|alert|flag|warning/i));
  assert.equal((await api("GET", `/admissions/${adm}/observations`, null, "doctor2")).status, 403, "an unlinked doctor login is refused");
  assert.equal((await api("GET", `/admissions/${adm}/observations`, null, "recep")).status, 403);
  assert.equal((await fetch(`${BASE}/api/hospital/${A}/admissions/${adm}/observations/${list[0].id}`, { method: "PUT", headers: { Authorization: `Bearer ${USERS.nurse}` } })).status, 404, "no edit route exists");
});

test("no observations after discharge", async () => {
  const { adm } = await setup();
  await api("POST", `/admissions/${adm}/discharge`, { dischargeType: "referred", note: "Referred to a tertiary centre" }, "doctor");
  assert.equal((await api("POST", `/admissions/${adm}/observations`, OBS, "nurse")).status, 409);
});

test("emergency: reception or a nurse registers an arrival; the board lists by the level staff chose; unknown patients allowed", async () => {
  await reset();
  const er = b => api("POST", "/emergency", b, b._w || "recep");
  assert.equal((await api("POST", "/emergency", { name: "Unknown male about 40", complaint: "" }, "recep")).status, 400, "complaint needed");
  assert.equal((await api("POST", "/emergency", { complaint: "Chest pain" }, "recep")).status, 400, "name or patient needed");
  assert.equal((await api("POST", "/emergency", { name: "X", complaint: "Pain", triage: 9 }, "recep")).status, 400);
  const a = await api("POST", "/emergency", { name: "Unknown male about 40", complaint: "Road accident", arrivalMode: "ambulance", isMedicoLegal: true }, "recep");
  assert.equal(a.status, 201); assert.match(a.body.number, /^ER\/\d{4}-\d{2}\/00001$/);
  const b = await api("POST", "/emergency", { patientId: x.pid, complaint: "Fever", triage: 4 }, "nurse"); assert.equal(b.status, 201);
  const c = await api("POST", "/emergency", { name: "Child", complaint: "Breathing difficulty", triage: 2 }, "nurse");
  let board = (await api("GET", "/emergency", null, "recep")).body.cases;
  assert.deepEqual(board.map(r => r.triage), [2, 4, 0], "triaged cases first, in the order staff chose; untriaged last");
  assert.equal(board[1].name, "Sita Devi"); assert.equal(board[1].uhid.length > 3, true);
  assert.equal(board[2].isMedicoLegal, true);
  assert.equal((await api("POST", `/emergency/${a.body.id}/triage`, { triage: 1 }, "recep")).status, 403, "reception cannot triage");
  assert.equal((await api("POST", `/emergency/${a.body.id}/triage`, { triage: 6 }, "nurse")).status, 400);
  assert.equal((await api("POST", `/emergency/${a.body.id}/triage`, { triage: 1 }, "nurse")).status, 200);
  assert.equal((await api("POST", `/emergency/${a.body.id}/start`, {}, "doctor")).status, 200);
  assert.equal((await api("POST", `/emergency/${a.body.id}/start`, {}, "doctor")).status, 409);
  assert.equal((await api("GET", "/emergency", null, "recep")).body.cases[0].status, "in_treatment");
});

test("closing an emergency case: doctor only; lama/referred/expired need a note; admitted needs a real admission of that patient", async () => {
  const { adm } = await setup();
  const e = (await api("POST", "/emergency", { patientId: x.pid, complaint: "Fever" }, "nurse")).body.id, u = (await api("POST", "/emergency", { name: "Unknown", complaint: "Fall" }, "nurse")).body.id;
  assert.equal((await api("POST", `/emergency/${e}/close`, { status: "discharged" }, "nurse")).status, 403);
  assert.equal((await api("POST", `/emergency/${e}/close`, { status: "bogus" }, "doctor")).status, 400);
  assert.equal((await api("POST", `/emergency/${e}/close`, { status: "lama" }, "doctor")).status, 400);
  assert.equal((await api("POST", `/emergency/${e}/close`, { status: "admitted", admissionId: "nope" }, "doctor")).status, 400);
  assert.equal((await api("POST", `/emergency/${u}/close`, { status: "admitted", admissionId: adm }, "doctor")).status, 200, "an unregistered case can be linked once admitted");
  assert.equal((await api("POST", `/emergency/${e}/close`, { status: "admitted", admissionId: adm }, "doctor")).status, 200);
  assert.equal((await api("POST", `/emergency/${e}/close`, { status: "discharged" }, "doctor")).status, 409, "already closed");
  assert.equal((await api("GET", "/emergency", null, "recep")).body.cases.length, 0);
  assert.equal((await api("GET", "/emergency?closed=1", null, "recep")).body.cases.length, 2);
});

test("operation theatre: book for an admitted patient, no double booking, start, notes, complete", async () => {
  const { adm } = await setup();
  const day = ist(1), book = (b, w = "doctor") => api("POST", "/ot", { admissionId: adm, procedure: "Appendicectomy", theatre: "OT-1", day, time: "10:00", ...b }, w);
  assert.equal((await book({}, "nurse")).status, 403); assert.equal((await book({}, "recep")).status, 403);
  assert.equal((await book({ procedure: "" })).status, 400); assert.equal((await book({ day: ist(-1) })).status, 400, "not in the past");
  assert.equal((await book({ admissionId: "nope" })).status, 400);
  assert.equal((await book({}, "doctor2")).status, 403, "an unlinked doctor cannot book");
  const a = await book({}); assert.equal(a.status, 201); assert.match(a.body.number, /^OT\/\d{4}-\d{2}\/00001$/);
  assert.equal((await book({})).status, 409, "same theatre, same time");
  assert.equal((await book({ theatre: "ot-1" })).status, 409, "theatre names compare without case");
  assert.equal((await book({ theatre: "OT-2" })).status, 201, "another theatre is fine");
  const id = a.body.id;
  assert.equal((await api("POST", `/ot/${id}/record`, { operativeNote: "x" }, "doctor")).status, 409, "no notes before it starts");
  assert.equal((await api("POST", `/ot/${id}/status`, { status: "completed" }, "doctor")).status, 409, "must start first");
  assert.equal((await api("POST", `/ot/${id}/status`, { status: "in_progress" }, "nurse")).status, 200);
  assert.equal((await api("POST", `/ot/${id}/record`, { operativeNote: "Typed by the surgeon", consentTaken: true }, "nurse")).status, 403, "surgeon notes are written by a doctor");
  assert.equal((await api("POST", `/ot/${id}/record`, {}, "doctor")).status, 400);
  assert.equal((await api("POST", `/ot/${id}/record`, { operativeNote: "Typed by the surgeon", consentTaken: true }, "doctor")).status, 200);
  assert.equal((await api("POST", `/ot/${id}/status`, { status: "completed" }, "doctor")).status, 200);
  assert.equal((await api("POST", `/ot/${id}/status`, { status: "cancelled", reason: "too late" }, "doctor")).status, 409);
  const one = (await api("GET", `/ot/${id}`, null, "doctor")).body.booking; assert.equal(one.record.operativeNote, "Typed by the surgeon"); assert.equal(one.status, "completed");
  const list = (await api("GET", `/ot?day=${day}`, null, "doctor")).body.bookings; assert.equal(list.length, 2); assert.equal(list[0].hasRecord, true); assert.equal("record" in list[0], false, "list carries no notes");
  assert.equal((await api("GET", `/ot?day=${day}`, null, "recep")).status, 403);
});

test("cancelling a booking needs a reason and frees the slot", async () => {
  const { adm } = await setup();
  const day = ist(1), b = { admissionId: adm, procedure: "Hernia repair", theatre: "OT-1", day, time: "09:00" };
  const id = (await api("POST", "/ot", b, "doctor")).body.id;
  assert.equal((await api("POST", `/ot/${id}/status`, { status: "cancelled" }, "doctor")).status, 400);
  assert.equal((await api("POST", `/ot/${id}/status`, { status: "cancelled", reason: "Patient unfit today" }, "doctor")).status, 200);
  assert.equal((await api("POST", "/ot", b, "doctor")).status, 201);
});

test("closed to other hospitals and the browser; audit logs hold no names or notes", async () => {
  const { adm } = await setup();
  await api("POST", `/admissions/${adm}/observations`, { note: "SECRETOBS", pulse: 70 }, "nurse");
  const er = (await api("POST", "/emergency", { name: "SECRETNAME Person", complaint: "SECRETCOMPLAINT" }, "recep")).body.id;
  const ot = (await api("POST", "/ot", { admissionId: adm, procedure: "SECRETPROC", theatre: "OT-1", day: ist(1) }, "doctor")).body.id;
  await api("GET", "/emergency", null, "recep"); await api("GET", `/admissions/${adm}/observations`, null, "doctor"); await api("GET", `/ot/${ot}`, null, "doctor");
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data)); for (const t of ["Sita Devi", "SECRET"]) assert.ok(!logs.includes(t), t);
  assert.equal((await call("GET", `/api/hospital/${A}/emergency`, null, USERS.bdoc)).status, 404);
  assert.equal((await call("GET", `/api/hospital/${B}/ot/${ot}`, null, USERS.doctor)).status, 404);
  assert.ok(![...admin.store.keys()].some(k => /^restaurants\/[^/]+\/hospital_(nursing|emergency|ot)/.test(k)));
  assert.ok(er);
});
