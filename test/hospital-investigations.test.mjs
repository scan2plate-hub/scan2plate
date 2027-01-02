import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 700);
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


async function setup({ rate = 0 } = {}) {
  await reset();
  admin.seed(`memberships/u-lab_${A}`, { uid: "u-lab", businessId: A, role: "staff", hospitalRole: "lab_technician", status: "active" }); admin.authUsers.set("t-lab", { uid: "u-lab", email: "lab@example.com" }); USERS.lab = "t-lab";
  const w = (await x.api("POST", "/wards", { name: "General", bedChargePerDay: rate }, "mgr")).body.id, bed = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr")).body.id;
  const adm = (await x.api("POST", "/admissions", { patientId: x.pid, bedId: bed, doctorId: x.rao }, "recep")).body.id;
  const cbc = (await x.api("POST", "/tariffs", { name: "CBC", chargeType: "investigation", department: "lab", rate: 300, rateByClass: { private: 450 } }, "mgr")).body.id;
  const xray = (await x.api("POST", "/tariffs", { name: "Chest X-ray", chargeType: "investigation", department: "radiology", rate: 500, gstPercent: 5 }, "mgr")).body.id;
  const plain = (await x.api("POST", "/tariffs", { name: "Dressing", chargeType: "procedure", rate: 100 }, "mgr")).body.id;
  return { adm, cbc, xray, plain };
}
const order = (adm, tariffId, who = "doctor", more = {}) => x.api("POST", `/admissions/${adm}/investigations`, { tariffId, ...more }, who);
const bill = adm => x.api("GET", `/admissions/${adm}/bill`, null, "recep").then(r => r.body);
const LAB = { rows: [{ parameter: "Haemoglobin", value: "11.2", unit: "g/dL", referenceRange: "12-16" }, { parameter: "", value: "" }] };

test("a tariff is marked lab or radiology; the marker needs the investigation charge type", async () => {
  await reset();
  assert.equal((await x.api("POST", "/tariffs", { name: "CBC", chargeType: "procedure", department: "lab", rate: 1 }, "mgr")).status, 400);
  assert.equal((await x.api("POST", "/tariffs", { name: "CBC", chargeType: "investigation", department: "pathology", rate: 1 }, "mgr")).status, 400);
  assert.equal((await x.api("POST", "/tariffs", { name: "CBC", chargeType: "investigation", department: "lab", rate: 1 }, "mgr")).status, 201);
});

test("a doctor orders a test: the charge lands on the inpatient bill in the same step, numbered, with the room-class rate", async () => {
  const { adm, cbc, xray, plain } = await setup();
  assert.equal((await order(adm, cbc, "recep")).status, 403, "reception cannot order tests");
  assert.equal((await order(adm, cbc, "nurse")).status, 403);
  assert.equal((await order(adm, plain)).status, 400, "a dressing is not a lab or radiology test");
  assert.equal((await order(adm, cbc, "doctor", { priority: "now" })).status, 400);
  const a = await order(adm, cbc, "doctor", { priority: "urgent", clinicalNote: "Fever 3 days" }); assert.equal(a.status, 201); assert.match(a.body.number, /^LAB\/\d{4}-\d{2}\/00001$/); assert.equal(a.body.billed, true);
  const b = await order(adm, xray, "doctor"); assert.match(b.body.number, /^RAD\/\d{4}-\d{2}\/00001$/);
  const bl = await bill(adm); assert.deepEqual(bl.charges.filter(c => c.chargeType === "investigation").map(c => c.amountPaise).sort(), [30000, 52500]);
  assert.equal(bl.summary.gross, 82500);
});

test("a doctor orders only for their own patients; owner-level roles are not limited", async () => {
  const { adm, cbc } = await setup();
  const w2 = (await x.api("POST", "/wards", { name: "Second" }, "mgr")).body.id, b2 = (await x.api("POST", "/beds", { wardId: w2, bedNo: "S-1" }, "mgr")).body.id;
  const other = (await x.api("POST", "/admissions", { patientId: x.pid2, bedId: b2, doctorId: x.iyer }, "recep")).body.id;
  assert.equal((await order(other, cbc, "doctor")).status, 403, "Dr Rao's login cannot order for Dr Iyer's patient");
  assert.equal((await order(adm, cbc, "doctor2")).status, 403, "an unlinked doctor login is refused");
  assert.equal((await order(other, cbc, "owner")).status, 201);
});

test("the lab technician's worklist, start, result: typed values only, no flags, no interpretation; a change needs a reason and keeps the old version", async () => {
  const { adm, cbc } = await setup();
  const id = (await order(adm, cbc, "doctor", { priority: "urgent" })).body.id;
  const list = await x.api("GET", "/investigations?status=ordered&department=lab", null, "lab");
  assert.equal(list.status, 200); assert.equal(list.body.investigations.length, 1); assert.equal(list.body.investigations[0].patientName, "Sita Devi"); assert.equal(list.body.investigations[0].hasResult, false);
  assert.equal((await x.api("GET", "/investigations", null, "recep")).status, 403);
  assert.equal((await x.api("POST", `/investigations/${id}/start`, {}, "nurse")).status, 200, "a nurse can record that the sample was taken");
  assert.equal((await x.api("POST", `/investigations/${id}/start`, {}, "nurse")).status, 409, "only once");
  assert.equal((await x.api("POST", `/investigations/${id}/result`, { rows: [] }, "lab")).status, 400);
  assert.equal((await x.api("POST", `/investigations/${id}/result`, { rows: [{ parameter: "Hb", value: "" }] }, "lab")).status, 400, "a line needs both a name and a value");
  assert.equal((await x.api("POST", `/investigations/${id}/result`, LAB, "nurse")).status, 403, "nurses do not enter results");
  assert.equal((await x.api("POST", `/investigations/${id}/result`, LAB, "lab")).status, 200);
  const d = (await x.api("GET", `/investigations/${id}`, null, "doctor")).body.investigation;
  assert.equal(d.status, "reported"); assert.deepEqual(d.result.rows, [{ parameter: "Haemoglobin", value: "11.2", unit: "g/dL", referenceRange: "12-16" }]);
  assert.ok(!JSON.stringify(d.result).match(/abnormal|high|low|flag|critical/i), "nothing is flagged or interpreted by the software");
  assert.equal((await x.api("POST", `/investigations/${id}/result`, { rows: [{ parameter: "Haemoglobin", value: "12.2" }] }, "lab")).status, 400, "changing a reported result needs a reason");
  assert.equal((await x.api("POST", `/investigations/${id}/result`, { rows: [{ parameter: "Haemoglobin", value: "12.2" }], reason: "Transcription error" }, "lab")).body.revision, 2);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_investigations/${id}/revisions/1`).result.rows[0].value, "11.2", "the first version is kept");
  assert.equal((await x.api("POST", `/investigations/${id}/cancel`, { reason: "oops" }, "doctor")).status, 409, "a reported test cannot be cancelled");
});

test("radiology: the findings and impression are typed by a doctor or the technician; at least one is needed", async () => {
  const { adm, xray } = await setup();
  const id = (await order(adm, xray)).body.id;
  assert.equal((await x.api("POST", `/investigations/${id}/result`, { rows: [{ parameter: "x", value: "y" }] }, "lab")).status, 400, "rows alone are not a radiology report");
  assert.equal((await x.api("POST", `/investigations/${id}/result`, { findings: "Findings as typed by the radiologist", impression: "Impression as typed" }, "doctor")).status, 200);
  const d = (await x.api("GET", `/investigations/${id}`, null, "lab")).body.investigation; assert.equal(d.result.impression, "Impression as typed");
});

test("cancelling before a result reverses the charge with the reason; the pair stays on the bill", async () => {
  const { adm, cbc } = await setup();
  const id = (await order(adm, cbc)).body.id;
  assert.equal((await x.api("POST", `/investigations/${id}/cancel`, { reason: "" }, "doctor")).status, 400);
  assert.equal((await x.api("POST", `/investigations/${id}/cancel`, { reason: "Ordered for the wrong patient" }, "recep")).status, 403);
  assert.equal((await x.api("POST", `/investigations/${id}/cancel`, { reason: "Ordered for the wrong patient" }, "doctor")).status, 200);
  const bl = await bill(adm); assert.equal(bl.charges.length, 2); assert.equal(bl.summary.gross, 0);
  assert.equal((await x.api("POST", `/investigations/${id}/result`, LAB, "lab")).status, 409, "no result on a cancelled order");
  assert.equal((await x.api("POST", `/investigations/${id}/cancel`, { reason: "again" }, "doctor")).status, 409);
});

test("sending a sample to an outside laboratory needs the patient's consent and the laboratory's name, and transfers nothing", async () => {
  const { adm, cbc } = await setup();
  const id = (await order(adm, cbc)).body.id;
  assert.equal((await x.api("POST", `/investigations/${id}/send-out`, { labName: "City Path Lab" }, "lab")).status, 400, "no consent, no send-out");
  assert.equal((await x.api("POST", `/investigations/${id}/send-out`, { consent: true }, "lab")).status, 400, "the laboratory must be named");
  assert.equal((await x.api("POST", `/investigations/${id}/send-out`, { labName: "City Path Lab", consent: true }, "recep")).status, 403);
  assert.equal((await x.api("POST", `/investigations/${id}/send-out`, { labName: "City Path Lab", consent: true }, "lab")).status, 200);
  const d = (await x.api("GET", `/investigations/${id}`, null, "lab")).body.investigation; assert.deepEqual([d.external, d.externalLab], [true, "City Path Lab"]);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_investigations/${id}`).consent.given, true);
  assert.equal((await x.api("POST", `/investigations/${id}/result`, LAB, "lab")).status, 200, "the result from the outside lab is typed in");
  assert.ok(![...admin.store.keys()].some(k => k.startsWith("labData/")), "no lab business's data is touched");
});

test("an outpatient visit order is recorded but not billed; a waiting patient cannot have tests ordered", async () => {
  const { cbc } = await setup();
  assert.equal((await x.api("POST", `/visits/${x.v1}/investigations`, { tariffId: cbc }, "doctor")).status, 409);
  await x.api("POST", `/visits/${x.v1}/status`, { status: "in-consult" }, "recep");
  const r = await x.api("POST", `/visits/${x.v1}/investigations`, { tariffId: cbc }, "doctor"); assert.equal(r.status, 201); assert.equal(r.body.billed, false);
});

test("closed to other hospitals and the browser; audit logs hold no names or values", async () => {
  const { adm, cbc } = await setup();
  const id = (await order(adm, cbc, "doctor", { clinicalNote: "SECRETNOTE" })).body.id; await x.api("POST", `/investigations/${id}/result`, { rows: [{ parameter: "SECRETPARAM", value: "SECRETVAL" }] }, "lab");
  await x.api("GET", "/investigations", null, "lab"); await x.api("GET", `/investigations/${id}`, null, "doctor");
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data)); for (const t of ["Sita Devi", "SECRET", "CBC"]) assert.ok(!logs.includes(t), t);
  assert.equal((await call("GET", `/api/hospital/${B}/investigations/${id}`, null, USERS.bdoc)).status, 404);
  assert.equal((await call("GET", `/api/hospital/${A}/investigations/${id}`, null, USERS.bdoc)).status, 404);
  assert.ok(![...admin.store.keys()].some(k => /^restaurants\/[^/]+\/hospital_investigations/.test(k)));
});
