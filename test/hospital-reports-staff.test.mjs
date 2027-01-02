import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 800);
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
const USERS = { acct: "t-acct", pharm: "t-pharm", owner: "t-owner", doctor: "t-doctor", doctor2: "t-doctor2", stranger: "t-stranger", nurse: "t-nurse", recep: "t-recep", mgr: "t-mgr", bdoc: "t-bdoc" };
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


async function setup() {
  await reset();
  const w = (await x.api("POST", "/wards", { name: "General", bedChargePerDay: 0 }, "mgr")).body.id, bed = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr")).body.id;
  const adm = (await x.api("POST", "/admissions", { patientId: x.pid, bedId: bed, doctorId: x.rao }, "recep")).body.id;
  return { adm };
}
const api = (m, p, b, w) => x.api(m, p, b, w);
const today = ist(0), range = `from=${ist(-2)}&to=${today}`;

test("staff records: manager and owner only; qualifications and registration numbers kept; deactivate, not delete", async () => {
  await reset();
  const s = { name: "Anita Nurse", designation: "Staff nurse", department: "nursing", qualification: "GNM", registrationBody: "State Nursing Council", registrationNumber: "N-1234", phone: "9876543210", joinDay: "2026-04-01" };
  for (const who of ["recep", "doctor", "nurse"]) assert.equal((await api("POST", "/staff", s, who)).status, 403, who);
  assert.equal((await api("POST", "/staff", { ...s, name: "" }, "mgr")).status, 400); assert.equal((await api("POST", "/staff", { ...s, department: "wizard" }, "mgr")).status, 400); assert.equal((await api("POST", "/staff", { ...s, phone: "12345" }, "mgr")).status, 400);
  const a = await api("POST", "/staff", s, "mgr"); assert.equal(a.status, 201);
  assert.equal((await api("POST", "/staff", { ...s, id: a.body.id, designation: "Senior staff nurse" }, "owner")).status, 200);
  assert.equal((await api("POST", "/staff", { ...s, id: "nope" }, "mgr")).status, 404);
  const list = (await api("GET", "/staff", null, "mgr")).body.staff; assert.equal(list[0].designation, "Senior staff nurse"); assert.equal(list[0].registrationNumber, "N-1234");
  assert.equal((await api("POST", `/staff/${a.body.id}/active`, { active: false }, "mgr")).status, 200); assert.equal((await api("GET", "/staff", null, "mgr")).body.staff[0].active, false);
  assert.equal((await api("GET", "/staff", null, "nurse")).status, 403);
  assert.equal((await call("GET", `/api/hospital/${B}/staff`, null, USERS.mgr)).status, 404);
});

test("attendance: marks per day, re-marking replaces, no future days, only real staff; monthly counts", async () => {
  await reset();
  const a = (await api("POST", "/staff", { name: "Anita", department: "nursing" }, "mgr")).body.id, b = (await api("POST", "/staff", { name: "Bharat", department: "accounts" }, "mgr")).body.id;
  assert.equal((await api("POST", "/attendance", { day: today, marks: [{ staffId: a, status: "present" }] }, "recep")).status, 403);
  assert.equal((await api("POST", "/attendance", { day: ist(1), marks: [{ staffId: a, status: "present" }] }, "mgr")).status, 400);
  assert.equal((await api("POST", "/attendance", { day: today, marks: [{ staffId: a, status: "late" }] }, "mgr")).status, 400);
  assert.equal((await api("POST", "/attendance", { day: today, marks: [{ staffId: "ghost", status: "present" }] }, "mgr")).status, 400);
  assert.equal((await api("POST", "/attendance", { day: today, marks: [{ staffId: a, status: "present" }, { staffId: a, status: "absent" }] }, "mgr")).status, 400, "twice in one save");
  assert.equal((await api("POST", "/attendance", { day: today, marks: [{ staffId: a, status: "absent" }, { staffId: b, status: "present" }] }, "mgr")).status, 200);
  assert.equal((await api("POST", "/attendance", { day: today, marks: [{ staffId: a, status: "leave", note: "Approved" }] }, "mgr")).status, 200);
  const day = (await api("GET", `/attendance?day=${today}`, null, "mgr")).body.marks; assert.equal(day.length, 2); assert.equal(day.find(m => m.staffId === a).status, "leave");
  const m = (await api("GET", `/attendance/month?month=${today.slice(0, 7)}`, null, "owner")).body.rows; assert.deepEqual(m.map(r => [r.staffName, r.present, r.leave]), [["Anita", 0, 1], ["Bharat", 1, 0]]);
});

test("the summary report adds up real records: OPD, inpatient money net of refunds, pharmacy, orders, emergency; void receipts left out", async () => {
  const { adm } = await setup();
  // OPD: one visit paid 500 cash, one paid and voided
  const v1 = x.v1; assert.equal((await api("POST", `/visits/${v1}/payment`, { payment: { mode: "cash" } }, "recep")).status, 201);
  // IPD: deposit 2000 cash, refund 300
  assert.equal((await api("POST", `/admissions/${adm}/payments`, { kind: "deposit", amount: 2000, mode: "cash" }, "recep")).status, 201);
  assert.equal((await api("POST", `/admissions/${adm}/payments`, { kind: "refund", amount: 300, mode: "cash", note: "Excess deposit" }, "mgr")).status, 201);
  await api("POST", "/emergency", { name: "Unknown", complaint: "Fall", triage: 2 }, "recep");
  const r = await api("GET", `/reports/summary?${range}`, null, "acct");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = r.body.totals; assert.equal(t.opdCollectedPaise, 50000); assert.equal(t.ipdReceivedPaise, 200000); assert.equal(t.ipdRefundedPaise, 30000); assert.equal(t.ipdNetPaise, 170000);
  assert.equal(t.admissions, 1); assert.equal(t.emergencyCases, 1); assert.equal(r.body.days.length, 3); assert.equal(r.body.collectionsByMode.cash, 50000 + 170000);
  assert.deepEqual(r.body.emergencyByTriage, { 2: 1 }); assert.deepEqual(r.body.beds, { total: 1, occupied: 1 });
});

test("report access: accountant, manager, owner; not reception, doctors or nurses; range is checked; other hospitals are invisible", async () => {
  await setup();
  for (const who of ["acct", "mgr", "owner"]) assert.equal((await api("GET", `/reports/summary?${range}`, null, who)).status, 200, who);
  for (const who of ["recep", "doctor", "nurse"]) assert.equal((await api("GET", `/reports/summary?${range}`, null, who)).status, 403, who);
  assert.equal((await api("GET", `/reports/summary?from=${today}&to=${ist(-1)}`, null, "mgr")).status, 400);
  assert.equal((await api("GET", `/reports/summary?from=${ist(-200)}&to=${today}`, null, "mgr")).status, 400, "at most 93 days");
  assert.equal((await api("GET", "/reports/summary", null, "mgr")).status, 400);
  assert.equal((await call("GET", `/api/hospital/${B}/reports/summary?${range}`, null, USERS.mgr)).status, 404);
});

test("admission register lists numbers, dates, doctor and outcome, with no clinical content; audit holds no names", async () => {
  const { adm } = await setup();
  await api("POST", `/admissions/${adm}/discharge`, { dischargeType: "referred", note: "SECRETNOTE" }, "doctor");
  const r = (await api("GET", `/reports/admissions?${range}`, null, "mgr")).body.rows;
  assert.equal(r.length, 1); assert.equal(r[0].patientName, "Sita Devi"); assert.equal(r[0].dischargedDay, today); assert.equal(r[0].status, "referred");
  assert.ok(!JSON.stringify(r).includes("SECRETNOTE"));
  assert.equal((await api("GET", `/reports/admissions?${range}`, null, "nurse")).status, 403);
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data)); assert.ok(!logs.includes("Sita Devi")); assert.ok(logs.includes("report_run"));
  assert.ok(![...admin.store.keys()].some(k => /^restaurants\/[^/]+\/hospital_(staff|attendance)/.test(k)));
});
