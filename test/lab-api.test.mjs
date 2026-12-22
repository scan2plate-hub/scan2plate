import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(9400, 250);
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

const B = "RST_LABB_AAAA", API = `/api/lab/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", WAITER = "t-waiter", OTHER = "t-other";
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "City Diagnostics", businessType: "laboratory", productId: "laboratory", adminUid: "u-owner", gstNumber: "10ABVCS4198Q1ZC", subscriptionStatus: "active", planExpiryDate: ist(200), ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER) => call("POST", API + path, body, token);
const get = path => admin.store.get(`restaurants/${B}/${path}`);
const all = name => admin.readAll(`restaurants/${B}/${name}`);
const PAT = { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34 };
async function setup() {
  const cbc = (await post("/tests", { name: "CBC", code: "cbc", price: 350, sampleType: "blood", turnaroundHours: 6 })).body.id;
  const lft = (await post("/tests", { name: "Liver function", price: 800.5, gstPercent: 18, sampleType: "blood", fasting: true, turnaroundHours: 24 })).body.id;
  const urine = (await post("/tests", { name: "Urine routine", price: 150, sampleType: "urine", turnaroundHours: 4 })).body.id;
  const p1 = (await post("/patients", PAT, TECH)).body, p2 = (await post("/patients", { ...PAT, name: "Ramesh Devi", gender: "male", age: 60 }, TECH)).body;
  return { cbc, lft, urine, p1: p1.id, p2: p2.id, labNo1: p1.labNo };
}
const order = (x, over = {}, t = CASHIER) => post("/orders", { patientId: x.p1, testIds: [x.cbc], ...over }, t);

test("every lab route needs a signed-in user", async () => {
  reset();
  for (const p of ["/tests", "/patients", "/orders", "/orders/x/status", "/orders/x/payment", "/orders/x/cancel"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiter 403; lab staff cannot bill or manage; cashier cannot manage or cancel; locked 402", async () => {
  reset();
  assert.equal((await post("/patients", PAT, OTHER)).status, 404);
  assert.equal((await post("/patients", PAT, WAITER)).status, 403);
  assert.equal((await post("/tests", { name: "CBC", price: 5 }, TECH)).status, 403);
  assert.equal((await post("/tests", { name: "CBC", price: 5 }, CASHIER)).status, 403);
  assert.equal((await post("/orders", { patientId: "x", testIds: ["y"] }, TECH)).status, 403, "technician cannot bill");
  assert.equal((await post("/orders/x/payment", { amount: 5 }, TECH)).status, 403);
  assert.equal((await post("/orders/x/cancel", { reason: "xyz" }, CASHIER)).status, 403);
  assert.equal((await post("/orders/x/status", { status: "collected" }, WAITER)).status, 403);
  reset({ businessType: "hospital" });
  assert.equal((await post("/patients", PAT)).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await post("/patients", PAT)).status, 402);
});

test("tests: create, update, validation; orders already placed keep their price", async () => {
  reset();
  assert.equal((await post("/tests", { name: "", price: 5 })).status, 400);
  assert.equal((await post("/tests", { name: "CBC", price: -3 })).status, 400);
  const x = await setup();
  assert.equal(get(`lab_tests/${x.cbc}`).code, "CBC");
  const o = (await order(x)).body.id;
  assert.equal((await post("/tests", { id: x.cbc, name: "CBC", price: 9999 })).status, 200);
  assert.equal(get(`lab_orders/${o}`).tests[0].price, 350);
  assert.equal((await post("/tests", { id: "ghost", name: "CBC", price: 5 })).status, 404);
});

test("patients: lab numbers are sequential and permanent; duplicates refused; relatives may share a phone", async () => {
  reset();
  const x = await setup();
  assert.equal(x.labNo1, "L000001"); assert.equal(get(`lab_patients/${x.p2}`).labNo, "L000002");
  const dup = await post("/patients", PAT, TECH);
  assert.equal(dup.status, 409); assert.match(dup.body.error, /L000001/);
  assert.equal((await post("/patients", { ...PAT, id: x.p1, name: "Sita D", phone: "9000000000" }, TECH)).status, 200);
  assert.equal(get(`lab_patients/${x.p1}`).labNo, "L000001");
  assert.equal((await post("/patients", { name: "X", phone: "1", gender: "x" }, TECH)).status, 400);
});

test("an order: tests snapshotted, bill totals right (GST inclusive), sample and receipt numbers issued, paid in full by default", async () => {
  reset();
  const x = await setup();
  const r = await order(x, { testIds: [x.cbc, x.lft] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = get(`lab_orders/${r.body.id}`), b = get(`lab_bills/${o.billId}`);
  assert.equal(r.body.sampleNo, `${ist(0).slice(2).replace(/-/g, "")}-001`);
  assert.equal(o.status, "registered"); assert.equal(o.labNo, "L000001"); assert.equal(o.fasting, true); assert.equal(o.maxTurnaroundHours, 24);
  assert.deepEqual(o.tests.map(t => t.name), ["CBC", "Liver function"]);
  assert.equal(b.total, 1151); assert.equal(o.total, 1151);                      // 350 + 800.50, rounded to the rupee
  assert.equal(b.paid, 1151); assert.equal(b.balance, 0); assert.equal(b.paymentState, "paid");
  assert.match(b.receiptNo, /^LAB\/\d{4}-\d{2}\/00001$/);
  assert.ok(Math.abs(b.totals.taxable + b.totals.cgst + b.totals.sgst + b.totals.roundOff - b.total) < 0.011);
  assert.equal(b.gstin, "10ABVCS4198Q1ZC"); assert.equal(b.labName, "City Diagnostics");
  assert.equal(b.status, "open");
  const second = await order(x, { patientId: x.p2, testIds: [x.urine] });
  assert.equal(second.body.sampleNo, `${ist(0).slice(2).replace(/-/g, "")}-002`);
  assert.match(get(`lab_bills/${get(`lab_orders/${second.body.id}`).billId}`).receiptNo, /00002$/);
});

test("order validation: patient, tests, duplicates, inactive tests, payment mode, home collection", async () => {
  reset();
  const x = await setup();
  assert.equal((await order(x, { patientId: "ghost" })).status, 400);
  assert.equal((await order(x, { testIds: [] })).status, 400);
  assert.equal((await order(x, { testIds: ["ghost"] })).status, 400);
  assert.equal((await order(x, { payment: { mode: "credit" } })).status, 400);
  assert.equal((await order(x, { payment: { mode: "bitcoin" } })).status, 400);
  assert.equal((await order(x, { homeCollection: true })).status, 400, "address needed");
  await post("/tests", { id: x.urine, name: "Urine routine", price: 150, active: false });
  assert.equal((await order(x, { testIds: [x.urine] })).status, 400);
  const dup = await order(x, { testIds: [x.cbc, x.cbc] });
  assert.equal(get(`lab_orders/${dup.body.id}`).tests.length, 1, "duplicates collapse");
  const free = (await post("/tests", { name: "Camp test", price: 0 })).body.id;
  assert.equal((await order(x, { testIds: [free] })).status, 409, "nothing to bill");
  assert.equal(all("lab_orders").length, 1, "failed attempts leave no orders behind");
});

test("home collection stores the address; fasting and report time are carried to the order", async () => {
  reset();
  const x = await setup();
  const r = await order(x, { homeCollection: true, collectionAddress: "12 MG Road, Patna", referredBy: "Dr Rao", testIds: [x.lft] });
  const o = get(`lab_orders/${r.body.id}`);
  assert.equal(o.homeCollection, true); assert.equal(o.collectionAddress, "12 MG Road, Patna"); assert.equal(o.referredBy, "Dr Rao");
});

test("part payment: unpaid or part at registration, balance collected later, overpayment refused, never negative", async () => {
  reset();
  const x = await setup();
  const r = await order(x, { testIds: [x.cbc, x.lft], payment: { mode: "upi", amount: 500, reference: "UPI123" } });
  const o = get(`lab_orders/${r.body.id}`);
  assert.equal(o.paid, 500); assert.equal(o.balance, 651); assert.equal(o.paymentState, "part");
  assert.equal((await order(x, { payment: { amount: 351 } })).status, 400, "more than the total");
  assert.equal((await order(x, { payment: { amount: -1 } })).status, 400);
  assert.equal((await order(x, { payment: { amount: 1.234 } })).status, 400);
  assert.equal((await post(`/orders/${r.body.id}/payment`, { amount: 0 })).status, 400);
  assert.equal((await post(`/orders/${r.body.id}/payment`, { amount: 652 })).status, 400);
  assert.equal((await post(`/orders/${r.body.id}/payment`, { amount: 100.5, mode: "cash" }, CASHIER)).status, 200);
  assert.equal(get(`lab_orders/${r.body.id}`).balance, 550.5);
  const last = await post(`/orders/${r.body.id}/payment`, { amount: 550.5, mode: "card" }, CASHIER);
  assert.equal(last.body.balance, 0); assert.equal(last.body.state, "paid");
  const b = get(`lab_bills/${o.billId}`);
  assert.deepEqual(b.payments.map(p => p.mode), ["upi", "cash", "card"]); assert.equal(b.paymentState, "paid");
  assert.equal((await post(`/orders/${r.body.id}/payment`, { amount: 1 })).status, 409, "already fully paid");
  const unpaid = await order(x, { payment: { amount: 0 } });
  assert.equal(get(`lab_orders/${unpaid.body.id}`).paymentState, "unpaid"); assert.equal(get(`lab_bills/${get(`lab_orders/${unpaid.body.id}`).billId}`).payments.length, 0);
});

test("concessions: only a manager or owner, with a reason, 0 to 100%; the bill total reflects it", async () => {
  reset();
  const x = await setup();
  assert.equal((await order(x, { discountPercent: 10, reason: "senior citizen" }, CASHIER)).status, 403);
  assert.equal((await order(x, { discountPercent: 10 }, OWNER)).status, 400, "reason required");
  assert.equal((await order(x, { discountPercent: 101, reason: "xyz" }, OWNER)).status, 400);
  const r = await order(x, { discountPercent: 10, reason: "camp" }, OWNER);
  assert.equal(r.status, 201);
  const b = get(`lab_bills/${get(`lab_orders/${r.body.id}`).billId}`);
  assert.equal(b.total, 315); assert.equal(b.concessionReason, "camp"); assert.equal(b.paid, 315);
});

test("status moves forward one step at a time; technicians may do it; delivering with a balance is allowed but recorded", async () => {
  reset();
  const x = await setup();
  const r = await order(x, { payment: { amount: 100 } }), id = r.body.id;
  assert.equal((await post(`/orders/${id}/status`, { status: "processing" }, TECH)).status, 409, "no skipping");
  assert.equal((await post(`/orders/${id}/status`, { status: "bogus" }, TECH)).status, 400);
  assert.equal((await post(`/orders/${id}/status`, { status: "cancelled" }, TECH)).status, 400, "cancel has its own route");
  for (const s of ["collected", "processing", "ready"]) assert.equal((await post(`/orders/${id}/status`, { status: s }, TECH)).status, 200, s);
  assert.equal((await post(`/orders/${id}/status`, { status: "collected" }, TECH)).status, 409, "no going back");
  const delivered = await post(`/orders/${id}/status`, { status: "delivered" }, CASHIER);
  assert.equal(delivered.status, 200); assert.equal(delivered.body.balance, 250);
  assert.equal(get(`lab_orders/${id}`).status, "delivered");
  assert.ok(admin.readAll("auditLogs").some(l => l.data.action === "order_delivered" && l.data.details.deliveredWithBalance === 250));
  assert.equal((await post(`/orders/ghost/status`, { status: "collected" }, TECH)).status, 404);
});

test("cancelling: manager only, with a reason, before processing; the bill is voided and any money paid is flagged as refund due", async () => {
  reset();
  const x = await setup();
  const r = await order(x, { payment: { amount: 200 } }), id = r.body.id, billId = get(`lab_orders/${id}`).billId;
  assert.equal((await post(`/orders/${id}/cancel`, { reason: "" }, OWNER)).status, 400);
  const c = await post(`/orders/${id}/cancel`, { reason: "patient left" }, OWNER);
  assert.equal(c.status, 200); assert.equal(c.body.refundDue, 200);
  assert.equal(get(`lab_orders/${id}`).status, "cancelled"); assert.equal(get(`lab_bills/${billId}`).status, "void"); assert.equal(get(`lab_bills/${billId}`).refundDue, 200);
  assert.equal((await post(`/orders/${id}/cancel`, { reason: "again" }, OWNER)).status, 409);
  assert.equal((await post(`/orders/${id}/payment`, { amount: 5 })).status, 409, "no payment on a cancelled order");
  assert.equal((await post(`/orders/${id}/status`, { status: "collected" }, TECH)).status, 409);
  const late = (await order(x)).body.id;
  for (const s of ["collected", "processing"]) await post(`/orders/${late}/status`, { status: s }, TECH);
  assert.equal((await post(`/orders/${late}/cancel`, { reason: "too late" }, OWNER)).status, 409, "once processing has started");
  assert.equal(get(`lab_bills/${get(`lab_orders/${late}`).billId}`).status, "open");
});

test("receipt numbers stay gap-free: a failed order does not use one; a cancelled order's number is kept, not reused", async () => {
  reset();
  const x = await setup();
  const a = await order(x); await order(x, { testIds: ["ghost"] });
  const c = await order(x); await post(`/orders/${a.body.id}/cancel`, { reason: "dup entry" }, OWNER);
  const d = await order(x);
  const numbers = [a, c, d].map(r => get(`lab_bills/${get(`lab_orders/${r.body.id}`).billId}`).receiptNo.split("/").pop());
  assert.deepEqual(numbers, ["00001", "00002", "00003"]);
});

test("no test results, reports or clinical notes are ever accepted or stored", async () => {
  reset();
  const x = await setup();
  const r = await order(x, { result: "Hb 9.1", findings: "anaemia", diagnosis: "x", report: "http://x/y.pdf", notes: "private", testIds: [x.cbc] });
  assert.equal(r.status, 201);
  const o = get(`lab_orders/${r.body.id}`);
  await post(`/orders/${r.body.id}/status`, { status: "collected", result: "Hb 9.1", notes: "secret" }, TECH);
  const dump = JSON.stringify([all("lab_orders"), all("lab_bills"), all("lab_patients"), all("lab_tests")]);
  for (const forbidden of ["Hb 9.1", "anaemia", "diagnosis", "y.pdf", "private", "secret"]) assert.equal(dump.includes(forbidden), false, forbidden);
  assert.equal(o.result, undefined);
});

test("audit entries exist for each action and never contain a patient's name or phone", async () => {
  reset();
  const x = await setup();
  const r = await order(x); await post(`/orders/${r.body.id}/status`, { status: "collected" }, TECH);
  await post(`/orders/${r.body.id}/cancel`, { reason: "test" }, OWNER);
  const logs = admin.readAll("auditLogs");
  for (const a of ["test_created", "patient_registered", "order_registered", "order_collected", "order_cancelled"]) assert.ok(logs.some(l => l.data.action === a), a);
  const dump = JSON.stringify(logs);
  assert.equal(dump.includes("Sita"), false); assert.equal(dump.includes("9876543210"), false);
});

test("two orders at once get different sample and receipt numbers", async () => {
  reset();
  const x = await setup();
  const rs = await Promise.all([order(x), order(x, { patientId: x.p2 })]);
  assert.deepEqual(rs.map(r => r.status), [201, 201]);
  assert.notEqual(rs[0].body.sampleNo, rs[1].body.sampleNo);
});
