import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7250, 250);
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

const B = "RST_SCHL_AAAA", API = `/api/school/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", TEACHER = "t-teacher", WAITER = "t-waiter", OTHER = "t-other";
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = () => ist(0);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [TEACHER, "u-teacher"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "Sunrise School", businessType: "school", productId: "school", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-teacher_" + B, { uid: "u-teacher", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER) => call("POST", API + path, body, token);
const get = path => admin.store.get(`restaurants/${B}/${path}`);
const GUARD = { guardianName: "Ravi", guardianPhone: "9876543210" };
async function setup() {
  const c5 = (await post("/classes", { name: "Class 5", section: "A" })).body.id;
  const c6 = (await post("/classes", { name: "Class 6", section: "A" })).body.id;
  const s1 = (await post("/students", { name: "Anu", classId: c5, ...GUARD })).body;
  const s2 = (await post("/students", { name: "Bala", classId: c5, ...GUARD, concessionPercent: 50 })).body;
  const s3 = (await post("/students", { name: "Chitra", classId: c6, ...GUARD })).body;
  return { c5, c6, s1: s1.id, s2: s2.id, s3: s3.id, no1: s1.admissionNo };
}
async function feeFor(x, over = {}) {
  const f = await post("/fees", { name: "Tuition - April", amount: 1000, dueDate: ist(-3), classId: x.c5, ...over });
  assert.equal(f.status, 201, JSON.stringify(f.body));
  return f.body.id;
}
const charge = (feeId, sid) => get(`school_charges/${feeId}_${sid}`);

test("every school route needs a signed-in user", async () => {
  reset();
  for (const p of ["/classes", "/students", "/fees", "/fees/x/assign", "/charges/x/waive", "/payments", "/receipts/x/void", "/attendance"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiter 403; teacher cannot collect or manage; cashier cannot manage or void; locked subscription 402", async () => {
  reset();
  assert.equal((await post("/classes", { name: "C" }, OTHER)).status, 404);
  assert.equal((await post("/classes", { name: "C" }, WAITER)).status, 403);
  assert.equal((await post("/classes", { name: "C" }, TEACHER)).status, 403);
  assert.equal((await post("/classes", { name: "C" }, CASHIER)).status, 403);
  assert.equal((await post("/payments", { studentId: "x", amount: 5 }, TEACHER)).status, 403);
  assert.equal((await post("/charges/x/waive", { reason: "xyz" }, CASHIER)).status, 403);
  assert.equal((await post("/receipts/x/void", { reason: "xyz" }, CASHIER)).status, 403);
  assert.equal((await post("/attendance", {}, WAITER)).status, 403);
  reset({ businessType: "gym" });
  assert.equal((await post("/classes", { name: "Class 5" })).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await post("/classes", { name: "Class 5" })).status, 402);
});

test("classes: unique labels, update", async () => {
  reset();
  const a = await post("/classes", { name: "Class 5", section: "A" });
  assert.equal(a.status, 201);
  assert.equal((await post("/classes", { name: "Class 5", section: "A" })).status, 409);
  assert.equal((await post("/classes", { id: a.body.id, name: "Class 5", section: "A", active: false })).status, 200);
  assert.equal((await post("/classes", { id: "ghost", name: "X" })).status, 404);
  assert.equal((await post("/classes", { name: "" })).status, 400);
});

test("students: sequential admission numbers, class must exist and be running, concession bounds, edit keeps the number", async () => {
  reset();
  const x = await setup();
  assert.equal(x.no1, "A00001");
  assert.equal(get(`school_students/${x.s3}`).admissionNo, "A00003");
  assert.equal(get(`school_students/${x.s1}`).className, "Class 5 - A");
  assert.equal((await post("/students", { name: "Dev", classId: "ghost", ...GUARD })).status, 400);
  assert.equal((await post("/students", { name: "Dev", classId: x.c5, ...GUARD, concessionPercent: 120 })).status, 400);
  assert.equal((await post("/students", { name: "D", classId: x.c5, ...GUARD })).status, 400);
  await post("/classes", { id: x.c6, name: "Class 6", section: "A", active: false });
  assert.equal((await post("/students", { name: "Dev", classId: x.c6, ...GUARD })).status, 400, "class switched off");
  const edit = await post("/students", { id: x.s1, name: "Anu S", classId: x.c6 === "" ? x.c5 : x.c5, ...GUARD, admissionNo: "A99999" });
  assert.equal(edit.status, 200);
  assert.equal(get(`school_students/${x.s1}`).admissionNo, "A00001");
  assert.equal((await post("/students", { id: "ghost", name: "Anu S", classId: x.c5, ...GUARD })).status, 404);
});

test("assigning a fee raises one charge per active student of the class, with concession applied; running it twice adds nothing", async () => {
  reset();
  const x = await setup();
  await post("/students", { id: x.s3, name: "Chitra", classId: x.c6, ...GUARD, status: "left" });
  const f = await feeFor(x);
  const r = await post(`/fees/${f}/assign`, {});
  assert.deepEqual([r.body.created, r.body.skipped], [2, 0]);
  assert.equal(charge(f, x.s1).amount, 1000); assert.equal(charge(f, x.s2).amount, 500, "50% concession");
  assert.equal(charge(f, x.s2).listAmount, 1000);
  assert.equal(charge(f, x.s3), undefined, "other class");
  const again = await post(`/fees/${f}/assign`, {});
  assert.deepEqual([again.body.created, again.body.skipped], [0, 2]);
  const s4 = (await post("/students", { name: "Dev", classId: x.c5, ...GUARD })).body.id;
  assert.deepEqual((await post(`/fees/${f}/assign`, {})).body.created, 1);
  assert.equal(charge(f, s4).amount, 1000);
  assert.equal((await post("/fees/ghost/assign", {})).status, 404);
  await post("/fees", { id: f, name: "Tuition - April", amount: 9999, dueDate: ist(-3), classId: x.c5, active: false });
  assert.equal(charge(f, x.s1).amount, 1000, "editing a fee leaves raised charges alone");
  assert.equal((await post(`/fees/${f}/assign`, {})).status, 409);
  assert.equal((await post("/fees", { name: "T", amount: 5, dueDate: ist(1) })).status, 400);
  assert.equal((await post("/fees", { name: "Bus", amount: 5, dueDate: ist(1), classId: "ghost" })).status, 400);
});

test("collecting a fee: oldest first, partial then full, numbered receipt, never more than owed", async () => {
  reset();
  const x = await setup();
  const april = await feeFor(x);
  const may = await feeFor(x, { name: "Tuition - May", dueDate: ist(20) });
  await post(`/fees/${april}/assign`, {}); await post(`/fees/${may}/assign`, {});
  const pay = (body, t = CASHIER) => post("/payments", { studentId: x.s1, payment: { mode: "upi" }, ...body }, t);
  const r1 = await pay({ amount: 1200 });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.match(r1.body.receipt.receiptNo, /^REC\/20\d\d-\d\d\/00001$/);
  assert.deepEqual(r1.body.receipt.allocations.map(a => [a.name, a.amount]), [["Tuition - April", 1000], ["Tuition - May", 200]]);
  assert.equal(charge(april, x.s1).status, "paid"); assert.equal(charge(may, x.s1).status, "partial"); assert.equal(charge(may, x.s1).paid, 200);
  assert.equal(r1.body.receipt.studentName, "Anu"); assert.equal(r1.body.receipt.payerName, "Ravi");
  const over = await pay({ amount: 900 });
  assert.equal(over.status, 409); assert.match(over.body.error, /more than is owed.*800\.00/);
  assert.equal(charge(may, x.s1).paid, 200, "a refused payment changes nothing");
  assert.equal((await pay({ amount: 800 })).body.receipt.receiptNo.endsWith("/00002"), true);
  assert.equal((await pay({ amount: 5 })).status, 409, "nothing left to pay");
  assert.equal((await pay({ amount: 0 })).status, 400);
  assert.equal((await pay({ amount: 10.123 })).status, 400);
  assert.equal((await pay({ amount: 5, payment: { mode: "credit" } })).status, 400);
  assert.equal((await pay({ amount: 5, studentId: "ghost" })).status, 400);
});

test("a payment can be pointed at chosen fees only, and not at someone else's", async () => {
  reset();
  const x = await setup();
  const a = await feeFor(x), b = await feeFor(x, { name: "Exam", dueDate: ist(30) });
  await post(`/fees/${a}/assign`, {}); await post(`/fees/${b}/assign`, {});
  const r = await post("/payments", { studentId: x.s1, amount: 300, chargeIds: [`${b}_${x.s1}`] }, CASHIER);
  assert.equal(r.status, 201);
  assert.equal(charge(b, x.s1).paid, 300); assert.equal(charge(a, x.s1).paid, 0);
  const wrong = await post("/payments", { studentId: x.s1, amount: 10, chargeIds: [`${a}_${x.s2}`] }, CASHIER);
  assert.equal(wrong.status, 400);
});

test("waive forgives only what is owed, needs a reason, and then nothing can be collected on it", async () => {
  reset();
  const x = await setup();
  const f = await feeFor(x);
  await post(`/fees/${f}/assign`, {});
  await post("/payments", { studentId: x.s1, amount: 400 }, CASHIER);
  assert.equal((await post(`/charges/${f}_${x.s1}/waive`, { reason: "" })).status, 400);
  const w = await post(`/charges/${f}_${x.s1}/waive`, { reason: "scholarship" });
  assert.equal(w.body.waived, 600);
  assert.equal(charge(f, x.s1).status, "waived");
  assert.equal((await post(`/charges/${f}_${x.s1}/waive`, { reason: "again" })).status, 409);
  assert.equal((await post("/payments", { studentId: x.s1, amount: 5 }, CASHIER)).status, 409, "waived fees are not collectable");
  assert.equal((await post("/charges/ghost/waive", { reason: "xyz" })).status, 404);
});

test("voiding a receipt gives the money back to the charges; once only; a waived charge stays waived", async () => {
  reset();
  const x = await setup();
  const a = await feeFor(x), b = await feeFor(x, { name: "Exam", dueDate: ist(30) });
  await post(`/fees/${a}/assign`, {}); await post(`/fees/${b}/assign`, {});
  const r = (await post("/payments", { studentId: x.s1, amount: 1300 }, CASHIER)).body;
  assert.equal((await post(`/receipts/${r.id}/void`, { reason: "" })).status, 400);
  assert.equal((await post(`/receipts/${r.id}/void`, { reason: "wrong student" })).status, 200);
  assert.equal(charge(a, x.s1).paid, 0); assert.equal(charge(a, x.s1).status, "due");
  assert.equal(charge(b, x.s1).paid, 0);
  assert.equal(get(`school_receipts/${r.id}`).status, "void");
  assert.equal((await post(`/receipts/${r.id}/void`, { reason: "again" })).status, 409);
  assert.equal((await post("/receipts/ghost/void", { reason: "xyz" })).status, 404);
  const again = (await post("/payments", { studentId: x.s1, amount: 100 }, CASHIER)).body;
  assert.ok(again.receipt.receiptNo.endsWith("/00002"), "receipt numbers are never reused");
});

test("attendance: one register per class per day; later corrections merge; roster and code checks; no future dates; old days need a manager", async () => {
  reset();
  const x = await setup();
  const mark = (body, t = TEACHER) => post("/attendance", { classId: x.c5, ...body }, t);
  assert.equal((await mark({ marks: { [x.s1]: "P", [x.s2]: "A" } })).status, 200);
  assert.equal(get(`school_attendance/${x.c5}_${TODAY()}`).marks[x.s2], "A");
  assert.equal((await mark({ marks: { [x.s2]: "L" } })).status, 200);
  const reg = get(`school_attendance/${x.c5}_${TODAY()}`);
  assert.deepEqual([reg.marks[x.s1], reg.marks[x.s2]], ["P", "L"]);
  assert.equal(admin.readAll(`restaurants/${B}/school_attendance`).length, 1);
  assert.equal((await mark({ marks: { [x.s3]: "P" } })).status, 400, "student of another class");
  assert.equal((await mark({ marks: { [x.s1]: "Z" } })).status, 400);
  assert.equal((await mark({ marks: {} })).status, 400);
  assert.equal((await mark({ date: ist(1), marks: { [x.s1]: "P" } })).status, 400);
  assert.equal((await mark({ date: "2026-02-30", marks: { [x.s1]: "P" } })).status, 400);
  assert.equal((await mark({ date: ist(-3), marks: { [x.s1]: "P" } })).status, 200);
  assert.equal((await mark({ date: ist(-30), marks: { [x.s1]: "P" } })).status, 403, "teacher");
  assert.equal((await mark({ date: ist(-30), marks: { [x.s1]: "P" } }, OWNER)).status, 200, "manager+");
  assert.equal((await post("/attendance", { classId: "ghost", marks: { a: "P" } }, TEACHER)).status, 400);
  await post("/students", { id: x.s2, name: "Bala", classId: x.c5, ...GUARD, status: "left" });
  assert.equal((await mark({ marks: { [x.s2]: "P" } })).status, 400, "a student who left is not on the register");
});

test("admissions, fee collection, waivers, voids and attendance are audited", async () => {
  reset();
  const x = await setup();
  const f = await feeFor(x);
  await post(`/fees/${f}/assign`, {});
  const r = (await post("/payments", { studentId: x.s1, amount: 100 }, CASHIER)).body;
  await post(`/receipts/${r.id}/void`, { reason: "oops" });
  await post(`/charges/${f}_${x.s1}/waive`, { reason: "scholar" });
  await post("/attendance", { classId: x.c5, marks: { [x.s1]: "P" } }, TEACHER);
  const logs = admin.readAll("auditLogs");
  for (const a of ["class_created", "student_admitted", "fee_created", "fee_assigned", "fee_collected", "receipt_voided", "charge_waived", "attendance_marked"]) assert.ok(logs.some(l => l.data.action === a), a);
  assert.equal(logs.find(l => l.data.action === "fee_collected").data.performedByUid, "u-cashier");
});
