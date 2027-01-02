import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 900);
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
const USERS = { tech: "t-tech", sup: "t-sup", newowner: "t-newowner", acct: "t-acct", pharm: "t-pharm", owner: "t-owner", doctor: "t-doctor", doctor2: "t-doctor2", stranger: "t-stranger", nurse: "t-nurse", recep: "t-recep", mgr: "t-mgr", bdoc: "t-bdoc" };
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const DX = "Acute pharyngitis SECRETDIAGNOSIS", MED = "Paracetamol SECRETMEDICINE";
let x;

async function reset(over = {}) {
  admin.resetStore();
  for (const [name, t] of Object.entries(USERS)) admin.authUsers.set(t, { uid: `u-${name}`, email: `${name}@example.com` });
  for (const id of [A, B]) admin.seed(`restaurants/${id}`, { restaurantName: id, businessType: "hospital", productId: "hospital", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), ...(id === A ? over : {}) });
  const member = (uid, biz, hospitalRole) => admin.seed(`memberships/${uid}_${biz}`, { uid, businessId: biz, role: HOSPITAL_BASE_ROLE[hospitalRole], hospitalRole, status: "active" });
  member("u-doctor", A, "doctor"); member("u-tech", A, "lab_technician"); member("u-pharm", A, "pharmacist"); member("u-acct", A, "accountant"); member("u-doctor2", A, "doctor"); member("u-nurse", A, "nurse"); member("u-recep", A, "receptionist"); member("u-mgr", A, "hospital_manager"); member("u-bdoc", B, "doctor");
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

const api = (m, p, b, w) => x.api(m, p, b, w);

/* Every hospital route, and who may use it. Written out by hand on purpose: adding a route, or changing who may use one, has to be
   done here as well, so neither can happen by accident. Owner can use all of them. */
const ROLES = { recep: "receptionist", doctor: "doctor", nurse: "nurse", acct: "accountant", pharm: "pharmacist", tech: "lab_technician", mgr: "hospital_manager" };
const ALL = Object.keys(ROLES), CARE = ["doctor", "nurse"];
const ROUTES = {
  "POST /doctors": ["mgr"], "POST /patients": ["recep", "mgr"], "GET /patients": ALL, "GET /patients/:id": ALL, "GET /visits": ALL,
  "GET /bills": ["recep", "acct", "mgr"], "GET /patients/:id/export": ["mgr"], "POST /patients/:id/erase": ["mgr"], "POST /visits": ["recep", "mgr"],
  "POST /visits/:id/status": ["recep", "mgr", "doctor"], "POST /visits/:id/payment": ["recep", "acct", "mgr"], "POST /bills/:id/void": ["mgr"],
  "GET /visits/:id/clinical": CARE, "POST /visits/:id/consultation": ["doctor"], "POST /visits/:id/prescriptions": ["doctor"], "POST /prescriptions/:id/cancel": ["doctor"], "GET /patients/:id/clinical": CARE,
  "POST /wards": ["mgr"], "POST /rooms": ["mgr"], "POST /beds": ["mgr"], "POST /beds/:id/status": ["recep", "doctor", "nurse", "mgr"], "GET /beds/board": ALL,
  "POST /admissions": ["recep", "doctor", "nurse", "mgr"], "POST /admissions/:id/transfer": ["recep", "doctor", "nurse", "mgr"], "POST /admissions/:id/discharge": ["recep", "doctor", "nurse", "mgr"],
  "GET /admissions": ALL, "GET /admissions/:id": ALL, "POST /admissions/:id/discharge-summary": ["doctor"], "GET /admissions/:id/clinical": CARE,
  "GET /tariffs": ["recep", "acct", "mgr"], "POST /tariffs": ["mgr"], "GET /admissions/:id/bill": ["recep", "acct", "mgr"], "POST /admissions/:id/bed-charges": ["recep", "acct", "mgr"],
  "POST /admissions/:id/charges": ["recep", "acct", "mgr"], "POST /charges/:id/reverse": ["mgr"], "POST /admissions/:id/payments": ["recep", "acct", "mgr"],
  "GET /pharmacy/drugs": ["pharm"], "POST /pharmacy/drugs": ["pharm"], "POST /pharmacy/batches": ["pharm"], "POST /pharmacy/batches/:id/adjust": ["pharm"], "GET /pharmacy/prescription": ["pharm"], "POST /pharmacy/dispense": ["pharm"], "GET /pharmacy/dispenses": ["pharm"],
  "POST /admissions/:id/investigations": ["doctor"], "POST /visits/:id/investigations": ["doctor"], "GET /investigations/catalogue": ["tech", ...CARE], "GET /investigations": ["tech", ...CARE], "GET /investigations/:id": ["tech", ...CARE],
  "POST /investigations/:id/start": ["tech", "nurse"], "POST /investigations/:id/send-out": ["tech", "doctor"], "POST /investigations/:id/result": ["tech", "doctor"], "POST /investigations/:id/cancel": ["doctor", "mgr"],
  "POST /admissions/:id/observations": ["nurse"], "GET /admissions/:id/observations": CARE,
  "POST /emergency": ["recep", "mgr", ...CARE], "GET /emergency": ["recep", "mgr", ...CARE], "POST /emergency/:id/triage": CARE, "POST /emergency/:id/start": CARE, "POST /emergency/:id/close": ["doctor"],
  "POST /ot": ["doctor", "mgr"], "GET /ot": ["mgr", ...CARE], "GET /ot/:id": ["mgr", ...CARE], "POST /ot/:id/status": ["mgr", ...CARE], "POST /ot/:id/record": ["doctor"],
  "POST /staff": ["mgr"], "GET /staff": ["mgr"], "POST /staff/:id/active": ["mgr"], "POST /attendance": ["mgr"], "GET /attendance": ["mgr"], "GET /attendance/month": ["mgr"],
  "GET /reports/summary": ["acct", "mgr"], "GET /reports/admissions": ["acct", "mgr"], "GET /profile": ALL, "GET /setup": ["mgr"], "POST /setup/profile": ["mgr"]
};
const split = key => { const [method, path] = key.split(" "); return [method, path.replace(":id", "none")]; };
const bodyFor = method => (method === "GET" ? undefined : {});
const hit = (biz, key, who) => { const [m, p] = split(key); return call(m, `/api/hospital/${biz}${p}`, bodyFor(m), who ? USERS[who] : undefined); };

test("the route table above is the whole router: nothing is missing and nothing is unguarded", async () => {
  const { createHospitalRouter } = await import("../backend/hospital.js");
  const limiter = (a, b, n) => n(), verifyUser = (a, b, n) => n();
  const router = createHospitalRouter({ getFirestore: () => null, FieldValue: {}, verifyUser, limiter });
  const found = router.stack.filter(l => l.route).flatMap(l => Object.keys(l.route.methods).map(m => ({ key: `${m.toUpperCase()} ${l.route.path}`, chain: l.route.stack.map(h => h.handle) })));
  assert.deepEqual(found.map(f => f.key).sort(), Object.keys(ROUTES).sort());
  for (const f of found) { assert.equal(f.chain.length, 4, `${f.key}: limiter, login, permission, handler`); assert.equal(f.chain[0], limiter, f.key); assert.equal(f.chain[1], verifyUser, f.key); }
});

test("every route: 401 signed out, 404 to strangers, to staff of another hospital and for a business that is not a hospital", async () => {
  await reset();
  admin.seed("restaurants/RST_LAB", { restaurantName: "Lab", businessType: "laboratory", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200) });
  admin.seed(`memberships/u-acct_${A}`, { uid: "u-acct", businessId: A, role: "cashier", hospitalRole: "accountant", status: "removed" });
  for (const key of Object.keys(ROUTES)) {
    assert.equal((await hit(A, key)).status, 401, `${key} signed out`);
    for (const who of ["stranger", "bdoc", "acct"]) assert.equal((await hit(A, key, who)).status, 404, `${key} ${who}`);
    assert.equal((await hit("RST_LAB", key, "owner")).status, 404, `${key} on a laboratory`);
  }
});

test("a Super Admin login gives no way into a hospital", async () => {
  await reset(); admin.seed("superAdmins/u-sup", { status: "active" });
  for (const key of Object.keys(ROUTES)) assert.equal((await hit(A, key, "sup")).status, 404, key);
});

test("every route: exactly the listed roles pass the permission check", async () => {
  await reset();
  for (const [key, allowed] of Object.entries(ROUTES)) for (const who of [...ALL, "owner"]) {
    const { status } = await hit(A, key, who), may = who === "owner" || allowed.includes(who);
    assert.notEqual(status, 401); assert.ok(status < 500, `${key} ${who} gave ${status}`);
    assert.equal(status !== 403, may, `${key} ${who} gave ${status}`);
  }
});

test("every route is closed with 402 while the subscription is expired, and the data is still there afterwards", async () => {
  await reset({ subscriptionStatus: "expired", planExpiryDate: ist(-3) });
  // reset() registers through the API, which is locked, so put a record in directly.
  admin.seed(`hospitalData/${A}/hospital_patients/p1`, { name: "Kept Person", uhid: "P000001", phone: "9876543210" });
  for (const key of Object.keys(ROUTES)) assert.equal((await hit(A, key, "owner")).status, 402, key);
  admin.seed(`restaurants/${A}`, { restaurantName: A, businessType: "hospital", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(30) });
  assert.equal((await api("GET", "/patients/p1", null, "recep")).body.patient.name, "Kept Person");
});

test("ids that could reach another path are refused, in the address, the body and the query", async () => {
  await reset(); await api("POST", `/visits/${x.v1}/status`, { status: "in-consult" }, "recep");
  await api("POST", `/visits/${x.v1}/consultation`, { chiefComplaint: "Sore throat", diagnosis: DX }, "doctor"); await api("POST", `/visits/${x.v1}/consultation`, { chiefComplaint: "Sore throat", diagnosis: "changed" }, "doctor");
  for (const id of ["a%2Fb%2Fc", "a%2Fb", "..%2F..%2Fhospital_bills%2Fx", "__x__", "a%20b"]) {
    assert.equal((await api("GET", `/patients/${id}`, null, "owner")).status, 400, id);
    assert.equal((await api("POST", `/visits/${id}/status`, { status: "done" }, "owner")).status, 400, id);
  }
  for (const body of [{ patientId: "a/b/c", doctorId: x.rao }, { patientId: x.pid, doctorId: "../x" }, { patientId: { a: 1 }, doctorId: x.rao }]) assert.equal((await api("POST", "/visits", body, "recep")).status, 400);
  assert.equal((await api("POST", "/patients", { id: "a/b/c", name: "Sita Devi", phone: "9876543210" }, "recep")).status, 400);
  assert.equal((await api("GET", "/investigations?patientId=a%2Fb", null, "owner")).status, 400);
  assert.equal((await api("GET", `/visits/${x.v1}`.replace("/visits", "/patients").replace(x.v1, x.pid), null, "owner")).status, 200, "a real id still works");
});

async function inpatient() {
  await reset();
  const ward = (await api("POST", "/wards", { name: "General" }, "mgr")).body.id, bed = (await api("POST", "/beds", { wardId: ward, bedNo: "G-1" }, "mgr")).body.id;
  const adm = (await api("POST", "/admissions", { patientId: x.pid, bedId: bed, doctorId: x.rao, attendantName: "Mohan Attendant", attendantPhone: "9811122233", attendantRelation: "Husband", schemeName: "Scheme", schemeCardNumber: "CARD-777" }, "recep")).body.id;
  return { adm, bed, ward };
}

test("operation notes: a hospital manager plans the list but never receives the surgeon's notes; earlier notes are kept", async () => {
  const { adm } = await inpatient();
  const id = (await api("POST", "/ot", { admissionId: adm, procedure: "Procedure", theatre: "OT 1", day: ist(0), time: "10:00" }, "mgr")).body.id;
  await api("POST", `/ot/${id}/status`, { status: "in_progress" }, "nurse");
  assert.equal((await api("POST", `/ot/${id}/record`, { operativeNote: "FIRSTNOTE", consentTaken: true }, "doctor")).body.revision, 1);
  assert.equal((await api("POST", `/ot/${id}/record`, { operativeNote: "SECONDNOTE", consentTaken: true }, "doctor")).body.revision, 2);
  const mgr = await api("GET", `/ot/${id}`, null, "mgr");
  assert.equal(mgr.status, 200); assert.equal(mgr.body.booking.notesWithheld, true); assert.equal(mgr.body.booking.hasRecord, true); assert.ok(!JSON.stringify(mgr.body).includes("NOTE"));
  assert.equal((await api("GET", `/ot/${id}`, null, "nurse")).body.booking.record.operativeNote, "SECONDNOTE");
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_ot/${id}/revisions/1`).operativeNote, "FIRSTNOTE");
});

test("a doctor moves only their own queue, and sends out only their own patients' tests", async () => {
  await reset();
  assert.equal((await api("POST", `/visits/${x.v2}/status`, { status: "cancelled", reason: "not mine" }, "doctor")).status, 403);
  assert.equal((await api("POST", `/visits/${x.v1}/status`, { status: "in-consult" }, "doctor")).status, 200);
  assert.equal((await api("POST", `/visits/${x.v2}/status`, { status: "in-consult" }, "recep")).status, 200, "the front desk still moves everyone");
  admin.seed(`hospitalData/${A}/hospital_investigations/i2`, { status: "ordered", department: "lab", testName: "T", doctorId: x.iyer, number: "LAB/1" });
  const out = { labName: "Outside Lab", consent: true };
  assert.equal((await api("POST", "/investigations/i2/send-out", out, "doctor")).status, 403);
  assert.equal((await api("POST", "/investigations/i2/send-out", out, "tech")).status, 200);
});

test("a doctor's own orders are found however many the other doctors have", async () => {
  await reset();
  for (let i = 0; i < 305; i++) admin.seed(`hospitalData/${A}/hospital_investigations/a${i}`, { status: "ordered", department: "lab", testName: "T", doctorId: x.iyer, number: `LAB/${i}` });
  admin.seed(`hospitalData/${A}/hospital_investigations/z`, { status: "ordered", department: "lab", testName: "T", doctorId: x.rao, number: "LAB/999" });
  assert.deepEqual((await api("GET", "/investigations", null, "doctor")).body.investigations.map(i => i.id), ["z"]);
});

test("only a login with the doctor role can be linked to a doctor profile", async () => {
  await reset();
  assert.equal((await api("POST", "/doctors", { name: "Kapoor", fee: 100, userUid: "u-recep" }, "mgr")).status, 400);
  assert.equal((await api("POST", "/doctors", { name: "Kapoor", fee: 100, userUid: "u-doctor2" }, "mgr")).status, 201);
});

test("view-only roles see who is in which bed, not the relative's phone, the scheme or the free-text notes", async () => {
  const { adm } = await inpatient();
  for (const who of ["pharm", "acct", "tech"]) for (const path of ["/admissions", `/admissions/${adm}`, ...(who === "acct" ? [`/admissions/${adm}/bill`] : [])]) {
    const r = await api("GET", path, null, who); assert.equal(r.status, 200);
    assert.doesNotMatch(JSON.stringify(r.body), /Mohan|9811122233|CARD-777|"schemeName"|dischargeNote/, `${who} ${path}`); assert.match(JSON.stringify(r.body), /Sita Devi/);
  }
  assert.equal((await api("GET", `/admissions/${adm}`, null, "nurse")).body.admission.attendantPhone, "9811122233");
  const visit = (await api("GET", "/visits", null, "pharm")).body.visits[0];
  assert.deepEqual(Object.keys(visit).sort(), ["billId", "date", "doctorId", "doctorName", "fee", "gstPercent", "hsn", "id", "patientId", "patientName", "receiptNo", "speciality", "status", "token", "uhid"]);
});

test("the front desk does not receive how an emergency visit ended clinically; an unregistered arrival is linked when admitted", async () => {
  const { adm } = await inpatient();
  const er = (await api("POST", "/emergency", { name: "Unknown woman", phone: "9800000001", complaint: "Fall", broughtBy: "Neighbour Gopal" }, "recep")).body.id;
  assert.equal((await api("POST", `/emergency/${er}/close`, { status: "admitted", admissionId: adm, note: "OUTCOMENOTE" }, "doctor")).status, 200);
  const list = async who => JSON.stringify((await api("GET", "/emergency?closed=1", null, who)).body.cases);
  assert.ok(!(await list("recep")).includes("OUTCOMENOTE")); assert.ok((await list("nurse")).includes("OUTCOMENOTE"));
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_emergency/${er}`).patientId, x.pid);
});

test("erase removes the name and contacts from EVERY record, waits for discharge, and keeps amounts and clinical content", async () => {
  const { adm } = await inpatient(); const data = `hospitalData/${A}`;
  const er = (await api("POST", "/emergency", { name: "Sita Devi", phone: "9876543210", complaint: "Fall", broughtBy: "Neighbour Gopal" }, "recep")).body.id;
  await api("POST", `/emergency/${er}/close`, { status: "admitted", admissionId: adm }, "doctor");
  await api("POST", `/admissions/${adm}/payments`, { kind: "deposit", amount: 500, mode: "cash" }, "recep");
  await api("POST", "/ot", { admissionId: adm, procedure: "Procedure", theatre: "OT 1", day: ist(0) }, "doctor");
  const copy = { patientId: x.pid, uhid: "P000001", patientName: "Sita Devi" };
  admin.seed(`${data}/hospital_investigations/i1`, { ...copy, admissionId: adm, doctorId: x.rao, status: "reported", result: { lines: [] } }); admin.seed(`${data}/hospital_dispenses/d1`, { ...copy, amountPaise: 1200 });
  for (const s of ["in-consult", "done"]) await api("POST", `/visits/${x.v1}/status`, { status: s }, "recep");
  const erase = () => api("POST", `/patients/${x.pid}/erase`, { reason: "Patient request" }, "mgr");
  assert.equal((await erase()).status, 409, "still admitted");
  assert.equal((await api("POST", `/admissions/${adm}/discharge`, { dischargeType: "discharged" }, "recep")).status, 200);
  const open = (await api("POST", "/emergency", { patientId: x.pid, complaint: "Again" }, "recep")).body.id;
  assert.equal((await erase()).status, 409, "an open emergency case"); await api("POST", `/emergency/${open}/close`, { status: "discharged" }, "doctor");
  const r = await erase(); assert.equal(r.status, 200); assert.equal(r.body.otherRecordsUpdated, 7, "admission, payment, dispense, test, operation, two emergency cases");
  const mine = [...admin.store.entries()].filter(([path]) => path.startsWith(data));
  assert.doesNotMatch(JSON.stringify(mine), /Sita|9876543210|Mohan|9811122233|Husband|CARD-777|Gopal/i);
  assert.match(JSON.stringify(mine), /Ramesh Kumar/, "other patients are untouched");
  assert.equal(admin.store.get(`${data}/hospital_dispenses/d1`).amountPaise, 1200); assert.equal(admin.readAll(`${data}/hospital_payments`)[0].data.amountPaise, 50000);
  assert.equal(admin.store.get(`${data}/hospital_emergency/${er}`).complaint, "Fall");
});

test("export covers admissions and the inpatient bill, counts clinical records without their content, and carries no staff ids", async () => {
  const { adm } = await inpatient();
  await api("POST", `/admissions/${adm}/payments`, { kind: "deposit", amount: 500, mode: "cash" }, "recep"); await api("POST", `/admissions/${adm}/observations`, { pulse: 88, note: "NURSENOTE" }, "nurse");
  const e = (await api("GET", `/patients/${x.pid}/export`, null, "mgr")).body.export;
  assert.equal(e.admissions.length, 1); assert.equal(e.admissions[0].attendantPhone, "9811122233"); assert.equal(e.admissions[0].schemeCardNumber, "CARD-777"); assert.equal(e.inpatientPayments.length, 1);
  assert.equal(e.clinicalRecords.observations, 1); assert.doesNotMatch(JSON.stringify(e), /NURSENOTE|u-recep|u-nurse|example\.com/);
});

test("the audit log holds no name, phone number or typed-in reason", async () => {
  await reset();
  await api("POST", `/visits/${x.v1}/payment`, { payment: { mode: "cash" } }, "recep"); const bill = admin.readAll(`hospitalData/${A}/hospital_bills`)[0].id;
  assert.equal((await api("POST", `/bills/${bill}/void`, { reason: "Sita Devi asked for a refund" }, "mgr")).status, 200);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_bills/${bill}`).voidReason, "Sita Devi asked for a refund", "kept on the receipt");
  const logs = admin.readAll("auditLogs").map(l => l.data); assert.ok(logs.some(l => l.action === "opd_receipt_voided"));
  assert.doesNotMatch(JSON.stringify(logs.map(l => l.details)), /Sita|Ramesh|9876543210|refund/);
});

test("the API and schema documents name every route and every hospital collection", async () => {
  const { readFileSync } = await import("node:fs"), file = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  const api_ = file("docs/HMS_API_DOCUMENTATION.md"), schema = file("docs/HMS_DATABASE_SCHEMA.md");
  for (const key of Object.keys(ROUTES)) assert.ok(api_.includes(`\`${key}\``), key);
  const names = file("backend/hospital.js").match(/const PRIVATE = new Set\(\[([^\]]+)\]/)[1].match(/hospital_\w+/g); assert.ok(names.length > 20);
  for (const name of names) assert.ok(schema.includes(`| \`${name}\` |`), name);
});
