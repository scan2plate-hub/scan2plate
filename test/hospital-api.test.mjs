import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 250);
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
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

const B = "RST_HOSP_AAAA", API = `/api/hospital/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", FRONT = "t-front", WAITER = "t-waiter", OTHER = "t-other";
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = () => ist(0);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [FRONT, "u-front"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "City Care", businessType: "hospital", productId: "hospital", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-front_" + B, { uid: "u-front", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER) => call("POST", API + path, body, token);
// Patients, visits, receipts and tokens live outside restaurants/{id}/ (see backend/hospital.js).
const get = path => admin.store.get(/^hospital_(patients|visits|bills|tokens)\//.test(path) ? `hospitalData/${B}/${path}` : `restaurants/${B}/${path}`);
const PAT = { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34, consent: true };
async function setup() {
  const dr = (await post("/doctors", { name: "Rao", speciality: "ENT", fee: 500, maxPerDay: 3 })).body.id;
  const dr2 = (await post("/doctors", { name: "Iyer", speciality: "Ortho", fee: 800, gstPercent: 18 })).body.id;
  const p1 = (await post("/patients", PAT, FRONT)).body;
  const p2 = (await post("/patients", { ...PAT, name: "Ramesh Devi", gender: "male", age: 60 }, FRONT)).body;
  return { dr, dr2, p1: p1.id, p2: p2.id, uhid1: p1.uhid };
}
const visit = (x, over = {}, t = FRONT) => post("/visits", { patientId: x.p1, doctorId: x.dr, ...over }, t);

test("every hospital route needs a signed-in user", async () => {
  reset();
  for (const p of ["/doctors", "/patients", "/visits", "/visits/x/status", "/visits/x/payment", "/bills/x/void"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiter 403; front desk cannot bill or manage; cashier cannot manage or void; locked 402", async () => {
  reset();
  assert.equal((await post("/patients", PAT, OTHER)).status, 404);
  assert.equal((await post("/patients", PAT, WAITER)).status, 403);
  assert.equal((await post("/doctors", { name: "Rao", fee: 5 }, FRONT)).status, 403);
  assert.equal((await post("/doctors", { name: "Rao", fee: 5 }, CASHIER)).status, 403);
  assert.equal((await post("/visits/x/payment", {}, FRONT)).status, 403);
  assert.equal((await post("/bills/x/void", { reason: "xyz" }, CASHIER)).status, 403);
  reset({ businessType: "gym" });
  assert.equal((await post("/patients", PAT)).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await post("/patients", PAT)).status, 402);
});

test("doctors: create, update; visits already booked keep their fee", async () => {
  reset();
  assert.equal((await post("/doctors", { name: "", fee: 5 })).status, 400);
  const x = await setup();
  const v = (await visit(x)).body.id;
  assert.equal((await post("/doctors", { id: x.dr, name: "Rao", speciality: "ENT", fee: 9999 })).status, 200);
  assert.equal(get(`hospital_visits/${v}`).fee, 500);
  assert.equal((await post("/doctors", { id: "ghost", name: "Rao", fee: 5 })).status, 404);
});

test("patients: sequential UHID, shared phones allowed, exact duplicates refused, edit keeps the UHID", async () => {
  reset();
  const x = await setup();
  assert.equal(x.uhid1, "P000001");
  assert.equal(get(`hospital_patients/${x.p2}`).uhid, "P000002", "a relative on the same phone is a different patient");
  const dup = await post("/patients", { ...PAT, name: "sita devi" }, FRONT);
  assert.equal(dup.status, 409); assert.match(dup.body.error, /P000001/);
  assert.equal((await post("/patients", { ...PAT, phone: "12" }, FRONT)).status, 400);
  const edit = await post("/patients", { id: x.p1, ...PAT, address: "Darbhanga", uhid: "P999999" }, FRONT);
  assert.equal(edit.status, 200);
  assert.equal(get(`hospital_patients/${x.p1}`).uhid, "P000001"); assert.equal(get(`hospital_patients/${x.p1}`).address, "Darbhanga");
  assert.equal((await post("/patients", { id: "ghost", ...PAT, name: "Other Person" }, FRONT)).status, 404);
});

test("no clinical data can be stored: extra fields on a patient or visit are ignored", async () => {
  reset();
  const x = await setup();
  await post("/patients", { id: x.p1, ...PAT, diagnosis: "diabetes", prescription: "metformin", notes: "secret" }, FRONT);
  const v = (await visit(x, { diagnosis: "diabetes", symptoms: "thirst", notes: "secret" })).body.id;
  for (const doc of [get(`hospital_patients/${x.p1}`), get(`hospital_visits/${v}`)]) for (const k of ["diagnosis", "prescription", "notes", "symptoms"]) assert.equal(doc[k], undefined, k);
});

test("visits: tokens count up per doctor per day, limit enforced, one live visit per patient/doctor/day, date window", async () => {
  reset();
  const x = await setup();
  const a = await visit(x);
  assert.equal(a.status, 201); assert.equal(a.body.token, 1);
  assert.equal((await visit(x)).status, 409, "same patient, doctor and day");
  assert.equal((await visit(x, { patientId: x.p2 })).body.token, 2);
  assert.equal((await visit(x, { doctorId: x.dr2 })).body.token, 1, "tokens are per doctor");
  const p3 = (await post("/patients", { ...PAT, name: "Third Person" }, FRONT)).body.id, p4 = (await post("/patients", { ...PAT, name: "Fourth Person" }, FRONT)).body.id;
  assert.equal((await visit(x, { patientId: p3 })).body.token, 3);
  const full = await visit(x, { patientId: p4 });
  assert.equal(full.status, 409); assert.match(full.body.error, /no more tokens/);
  assert.equal((await visit(x, { patientId: p4, date: ist(1) })).body.token, 1, "tomorrow has its own queue");
  assert.equal((await visit(x, { patientId: p4, date: ist(-1) })).status, 400);
  assert.equal((await visit(x, { patientId: p4, date: ist(30) })).status, 400);
  assert.equal((await visit(x, { patientId: "ghost" })).status, 400);
  assert.equal((await visit(x, { doctorId: "ghost" })).status, 400);
  await post("/doctors", { id: x.dr2, name: "Iyer", fee: 800, active: false });
  assert.equal((await visit(x, { patientId: p3, doctorId: x.dr2 })).status, 400, "unavailable doctor");
  assert.equal(get(`hospital_visits/${a.body.id}`).patientName, "Sita Devi");
});

test("queue: waiting -> in-consult -> done; cancel needs a reason; a cancelled visit can be re-booked with a new token", async () => {
  reset();
  const x = await setup();
  const id = (await visit(x)).body.id, st = (s, body = {}, t = FRONT) => post(`/visits/${id}/status`, { status: s, ...body }, t);
  assert.equal((await st("done")).status, 409, "must be seen first");
  assert.equal((await st("in-consult")).status, 200);
  assert.equal((await st("cancelled", { reason: "left" })).status, 409, "too late to cancel");
  assert.equal((await st("done")).status, 200);
  assert.equal((await st("waiting")).status, 400);
  assert.equal((await post("/visits/ghost/status", { status: "done" }, FRONT)).status, 404);
  const second = (await visit(x, { patientId: x.p2 })).body.id;
  assert.equal((await post(`/visits/${second}/status`, { status: "cancelled" }, FRONT)).status, 400, "reason required");
  assert.equal((await post(`/visits/${second}/status`, { status: "cancelled", reason: "patient left" }, FRONT)).status, 200);
  const again = await visit(x, { patientId: x.p2 });
  assert.equal(again.status, 201); assert.equal(again.body.token, 3, "a new token; the old one is not reused");
  assert.equal(get(`hospital_visits/${again.body.id}`).status, "waiting");
});

test("billing: fee comes from the booked visit, receipt numbered, GST only if the doctor has it, paid once", async () => {
  reset();
  const x = await setup();
  const v1 = (await visit(x)).body.id, v2 = (await visit(x, { doctorId: x.dr2 })).body.id;
  const pay = (id, body = {}, t = CASHIER) => post(`/visits/${id}/payment`, { payment: { mode: "upi" }, ...body }, t);
  const r1 = await pay(v1, { fee: 1, total: 1 });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.match(r1.body.bill.receiptNo, /^OPD\/20\d\d-\d\d\/00001$/);
  assert.equal(r1.body.bill.total, 500); assert.equal(r1.body.bill.totals.cgst, 0, "no GST by default");
  assert.equal(get(`hospital_visits/${v1}`).billId, r1.body.id);
  assert.equal((await pay(v1)).status, 409, "already paid");
  const r2 = await pay(v2);
  assert.equal(r2.body.bill.total, 800); assert.equal(r2.body.bill.totals.taxable, 677.97);
  assert.equal(Math.round((r2.body.bill.totals.cgst + r2.body.bill.totals.sgst) * 100) / 100, 122.03, "GST is carved out of the inclusive fee when configured");
  assert.ok(r2.body.bill.receiptNo.endsWith("/00002"));
  assert.equal((await pay("ghost")).status, 404);
  const free = (await post("/doctors", { name: "Free Clinic", fee: 0 })).body.id;
  const v3 = (await visit(x, { doctorId: free })).body.id;
  assert.equal((await pay(v3)).status, 409, "nothing to collect");
  const p3 = (await post("/patients", { ...PAT, name: "Third Person" }, FRONT)).body.id, v4 = (await visit(x, { patientId: p3 })).body.id;
  assert.equal((await post(`/visits/${v4}/payment`, { payment: { mode: "credit" } }, CASHIER)).status, 400);
  await post(`/visits/${v4}/status`, { status: "cancelled", reason: "left" }, FRONT);
  assert.equal((await pay(v4)).status, 409, "cancelled visits are not billed");
});

test("concessions: manager+ only, with a reason; recorded on the receipt", async () => {
  reset();
  const x = await setup();
  const v = (await visit(x)).body.id;
  const pay = (body, t) => post(`/visits/${v}/payment`, { payment: { mode: "cash" }, ...body }, t);
  assert.equal((await pay({ discountPercent: 20, reason: "poor" }, CASHIER)).status, 403);
  assert.equal((await pay({ discountPercent: 20 }, OWNER)).status, 400, "reason required");
  assert.equal((await pay({ discountPercent: 101, reason: "x yz" }, OWNER)).status, 400);
  const ok = await pay({ discountPercent: 20, reason: "financial hardship" }, OWNER);
  assert.equal(ok.status, 201); assert.equal(ok.body.bill.total, 400); assert.equal(ok.body.bill.concessionReason, "financial hardship");
});

test("voiding a receipt re-opens the visit for payment; once only; a billed visit cannot be cancelled until voided", async () => {
  reset();
  const x = await setup();
  const v = (await visit(x)).body.id;
  const bill = (await post(`/visits/${v}/payment`, { payment: { mode: "cash" } }, CASHIER)).body;
  assert.equal((await post(`/visits/${v}/status`, { status: "cancelled", reason: "oops" }, FRONT)).status, 409, "billed");
  assert.equal((await post(`/bills/${bill.id}/void`, { reason: "" }, OWNER)).status, 400);
  assert.equal((await post(`/bills/${bill.id}/void`, { reason: "wrong doctor" }, OWNER)).status, 200);
  assert.equal(get(`hospital_visits/${v}`).billId, ""); assert.equal(get(`hospital_bills/${bill.id}`).status, "void");
  assert.equal((await post(`/bills/${bill.id}/void`, { reason: "again" }, OWNER)).status, 409);
  assert.equal((await post("/bills/ghost/void", { reason: "xyz" }, OWNER)).status, 404);
  const again = await post(`/visits/${v}/payment`, { payment: { mode: "cash" } }, CASHIER);
  assert.equal(again.status, 201); assert.ok(again.body.bill.receiptNo.endsWith("/00002"), "numbers are never reused");
});

test("audit entries carry record ids only: never a patient's name or phone", async () => {
  reset();
  const x = await setup();
  const v = (await visit(x)).body.id;
  const bill = (await post(`/visits/${v}/payment`, { payment: { mode: "cash" } }, CASHIER)).body;
  await post(`/bills/${bill.id}/void`, { reason: "oops" }, OWNER);
  const logs = admin.readAll("auditLogs");
  for (const a of ["doctor_created", "patient_registered", "visit_booked", "opd_payment", "opd_receipt_voided"]) assert.ok(logs.some(l => l.data.action === a), a);
  const dump = JSON.stringify(logs.map(l => l.data.details));
  assert.doesNotMatch(dump, /Sita|Ramesh|9876543210/);
  assert.equal(logs.find(l => l.data.action === "opd_payment").data.performedByUid, "u-cashier");
});

/* ================= privacy: reads, audit, consent, export, erase ================= */
const read = (path, token = OWNER) => call("GET", API + path, undefined, token);
const actions = () => admin.readAll("auditLogs").map(l => l.data.action);

test("registering a NEW patient needs the consent confirmation, and it is recorded (who, which wording version, when)", async () => {
  reset();
  assert.equal((await post("/patients", { ...PAT, consent: undefined }, FRONT)).status, 400);
  assert.equal((await post("/patients", { ...PAT, consent: "yes" }, FRONT)).status, 400, "only true counts");
  const r = await post("/patients", PAT, FRONT);
  assert.equal(r.status, 201);
  const stored = get(`hospital_patients/${r.body.id}`);
  assert.equal(stored.consent.given, true); assert.equal(stored.consent.version, "v1"); assert.equal(stored.consent.by, "u-front");
  assert.equal((await post("/patients", { id: r.body.id, ...PAT, consent: undefined, age: 35 }, FRONT)).status, 200, "editing an existing patient does not ask again");
});

test("patient data is stored outside restaurants/{id}/, which is the only place the rules can fully close it", async () => {
  reset();
  const x = await setup();
  await visit(x);
  const keys = [...admin.store.keys()];
  for (const kind of ["hospital_patients", "hospital_visits", "hospital_tokens"]) {
    assert.ok(keys.some(k => k.startsWith(`hospitalData/${B}/${kind}/`)), `${kind} under hospitalData`);
    assert.ok(!keys.some(k => k.startsWith(`restaurants/${B}/${kind}/`)), `${kind} not under restaurants`);
  }
});

test("search: 2+ characters, name prefix / phone prefix / UHID, at most 20, never the full list, and it is logged by id only", async () => {
  reset();
  const x = await setup();
  assert.equal((await read("/patients", FRONT)).status, 400);
  assert.equal((await read("/patients?q=s", FRONT)).status, 400);
  const byName = await read("/patients?q=sit", FRONT);
  assert.deepEqual(byName.body.patients.map(p => p.uhid), ["P000001"]);
  assert.equal(byName.body.patients[0].name, "Sita Devi");
  assert.equal((await read("/patients?q=987", FRONT)).body.patients.length, 2, "two relatives share the number");
  assert.deepEqual((await read("/patients?q=P000002", FRONT)).body.patients.map(p => p.id), [x.p2]);
  assert.equal((await read("/patients?q=zzz", FRONT)).body.patients.length, 0);
  for (let i = 0; i < 25; i++) await post("/patients", { ...PAT, name: `Kumar ${i}`, phone: `90000000${String(i).padStart(2, "0")}` }, FRONT);
  assert.equal((await read("/patients?q=kum", FRONT)).body.patients.length, 20, "capped");
  const logs = admin.readAll("auditLogs").filter(l => l.data.action === "patient_search");
  assert.ok(logs.length >= 4);
  assert.doesNotMatch(JSON.stringify(logs.map(l => l.data.details)), /Sita|sit|9876|Kumar/i, "the search text is never logged");
  assert.ok(logs.some(l => l.data.details.resultIds?.includes(x.p1)));
});

test("who may read: front desk and up for patients and the queue; receipts need cashier+; waiters, strangers and locked hospitals are refused", async () => {
  reset();
  const x = await setup(); const v = (await visit(x)).body.id;
  assert.equal((await read(`/patients/${x.p1}`, FRONT)).status, 200);
  assert.equal((await read(`/visits?date=${TODAY()}`, FRONT)).status, 200);
  assert.equal((await read("/bills", FRONT)).status, 403, "front desk cannot read receipts");
  assert.equal((await read("/bills", CASHIER)).status, 200);
  for (const p of [`/patients/${x.p1}`, "/patients?q=sit", `/visits?date=${TODAY()}`, "/bills"]) {
    assert.equal((await read(p, WAITER)).status, 403, `waiter ${p}`);
    assert.equal((await read(p, OTHER)).status, 404, `stranger ${p}`);
    assert.equal((await call("GET", API + p)).status, 401, `signed out ${p}`);
  }
  assert.equal((await read("/patients/nope", FRONT)).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await read("/patients?q=sit", FRONT)).status, 402);
  void v;
});

test("every read is audited by id (one queue line per person and day, not one per refresh)", async () => {
  reset();
  const x = await setup(); await visit(x);
  await read(`/patients/${x.p1}`, FRONT);
  // The "already logged recently" memory lives in the server process, so use a date and a person no earlier test used.
  for (let i = 0; i < 3; i++) await read(`/visits?date=${ist(7)}`, FRONT);
  for (let i = 0; i < 3; i++) await read("/bills", OWNER);
  const a = actions();
  assert.equal(a.filter(n => n === "patient_viewed").length, 1);
  assert.equal(a.filter(n => n === "queue_viewed").length, 1);
  assert.equal(a.filter(n => n === "receipts_viewed").length, 1);
  const viewed = admin.readAll("auditLogs").find(l => l.data.action === "patient_viewed").data;
  assert.equal(viewed.details.id, x.p1); assert.equal(viewed.performedByUid, "u-front");
  assert.doesNotMatch(JSON.stringify(admin.readAll("auditLogs").map(l => l.data.details)), /Sita|Ramesh|9876543210/);
});

test("the queue returns only the chosen day", async () => {
  reset();
  const x = await setup(); await visit(x); await visit(x, { date: ist(2) });
  assert.equal((await read(`/visits?date=${TODAY()}`, FRONT)).body.visits.length, 1);
  assert.equal((await read(`/visits?date=${ist(2)}`, FRONT)).body.visits.length, 1);
  assert.equal((await read("/visits?date=2026-13-45", FRONT)).status, 400);
});

test("export: manager+ only, holds the patient, their visits and receipts and no clinical data, and is logged", async () => {
  reset();
  const x = await setup(); const v = (await visit(x)).body.id; await post(`/visits/${v}/payment`, { payment: { mode: "cash" } }, CASHIER);
  assert.equal((await read(`/patients/${x.p1}/export`, FRONT)).status, 403);
  assert.equal((await read(`/patients/${x.p1}/export`, CASHIER)).status, 403);
  const r = await read(`/patients/${x.p1}/export`, OWNER);
  assert.equal(r.status, 200);
  assert.equal(r.body.export.patient.name, "Sita Devi"); assert.equal(r.body.export.patient.consentRecorded, true);
  assert.equal(r.body.export.visits.length, 1); assert.equal(r.body.export.receipts.length, 1);
  assert.ok(actions().includes("patient_exported"));
});

test("erase: manager+ with a reason; personal details go, numbers and amounts stay, receipts and visits lose the name; it cannot be undone or repeated", async () => {
  reset();
  const x = await setup(); const v = (await visit(x)).body.id; const bill = (await post(`/visits/${v}/payment`, { payment: { mode: "cash" } }, CASHIER)).body;
  assert.equal((await post(`/patients/${x.p1}/erase`, { reason: "patient request" }, FRONT)).status, 403);
  assert.equal((await post(`/patients/${x.p1}/erase`, { reason: "" }, OWNER)).status, 400, "reason required");
  assert.equal((await post(`/patients/${x.p1}/erase`, { reason: "patient request" }, OWNER)).status, 409, "the visit is still open (waiting)");
  await post(`/visits/${v}/status`, { status: "in-consult" }, FRONT); await post(`/visits/${v}/status`, { status: "done" }, FRONT);
  const r = await post(`/patients/${x.p1}/erase`, { reason: "patient request" }, OWNER);
  assert.equal(r.status, 200); assert.equal(r.body.visitsUpdated, 1); assert.equal(r.body.receiptsUpdated, 1);
  const p = get(`hospital_patients/${x.p1}`);
  assert.equal(p.name, "Erased patient"); assert.equal(p.phone, ""); assert.equal(p.address, ""); assert.equal(p.dob, ""); assert.equal(p.age, ""); assert.equal(p.guardianName, "");
  assert.equal(p.uhid, "P000001"); assert.equal(p.erased, true); assert.equal(p.consent.given, true, "proof of consent is kept");
  assert.equal(get(`hospital_visits/${v}`).patientName, "Erased patient"); assert.equal(get(`hospital_visits/${v}`).token, 1);
  const b = get(`hospital_bills/${bill.id}`); assert.equal(b.patientName, "Erased patient"); assert.equal(b.totals.total, 500); assert.ok(b.receiptNo);
  assert.equal((await post(`/patients/${x.p1}/erase`, { reason: "again" }, OWNER)).status, 409);
  assert.equal((await read("/patients?q=sit", FRONT)).body.patients.length, 0, "no longer searchable");
  assert.equal((await read("/patients?q=987", FRONT)).body.patients.length, 1, "the relative sharing the number is untouched");
  assert.equal((await post("/patients", { id: x.p1, ...PAT }, FRONT)).status, 409, "cannot be edited back");
  assert.equal((await visit(x, { date: ist(1) })).status, 400, "cannot book an erased patient");
  const log = admin.readAll("auditLogs").find(l => l.data.action === "patient_erased").data;
  assert.deepEqual(Object.keys(log.details).sort(), ["bills", "id", "otherRecords", "uhid", "visits"]);
  assert.doesNotMatch(JSON.stringify(admin.readAll("auditLogs").map(l => l.data.details)), /patient request|Sita/);
});
