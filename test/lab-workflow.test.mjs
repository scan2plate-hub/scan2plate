// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(12900, 100);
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

const B = "RST_LABW_AAAA", B2 = "RST_LABW_BBBB", API = `/api/lab/${B}`;
const SUPER = "t-super", OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", WAITER = "t-waiter", RIVAL = "t-rival";
const ist = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

function reset() {
  admin.resetStore();
  for (const [t, uid] of [[SUPER, "u-super"], [OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [WAITER, "u-waiter"], [RIVAL, "u-rival"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  for (const [id, owner] of [[B, "u-owner"], [B2, "u-rival"]]) admin.seed(`restaurants/${id}`, { restaurantName: "Lab", businessType: "laboratory", productId: "laboratory", adminUid: owner, subscriptionStatus: "active", subscriptionEnd: new Date(Date.now() + 30 * 864e5).toISOString() });
  admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const store = path => admin.store.get(path);
const sa = (method, path, body) => call(method, `/api/superadmin${path}`, body, SUPER);
const day = n => new Date(Date.now() + 330 * 60_000 + n * 864e5).toISOString().slice(0, 10);
const P = (code, name, extra = {}) => ({ name, code, kind: "number", unit: "u", decimals: 1, ...extra });
// Synthetic only: made-up names, made-up numbers, a made-up formula. Nothing here is clinical.
const FORMULA = { id: "E2E.SCALE", name: "Scaled input (made up)", outputCode: "OUT", precision: 1, inputs: [{ code: "A", unit: "u" }],
  expression: 'IF(AGE >= 18, A * IF(IS_FEMALE, 2, 1), NA("Adults only."))', formulaText: "A, doubled for female adults (made up)", sourceRef: { title: "Made-up demo", type: "demo" },
  examples: [{ inputs: { A: 5 }, context: { sex: "female", ageYears: 30 }, expected: 10 }, { inputs: { A: 5 }, context: { sex: "male", ageYears: 30 }, expected: 5 }, { inputs: { A: 5 }, context: { sex: "male", ageYears: 5 }, expected: null }] };

test("the complete laboratory workflow, end to end, across Super Admin, one laboratory and a rival", async () => {
  reset();
  /* 1. Super Admin loads the master catalogue */
  const imp = await sa("POST", "/lab-master/import", { rows: [
    { name: "Scale panel", code: "E2E1", price: 100, category: "Demo", sampleType: "blood", parameters: [P("A", "Input A"), P("OUT", "Output")] },
    { name: "Plain panel", code: "E2E2", price: 60, category: "Demo", sampleType: "urine", parameters: [P("U", "Part U")] }
  ], source: "e2e" });
  assert.equal(imp.body.created, 2);
  /* 2. the formula is registered, validated by a named person, and applied to the master test */
  assert.equal((await sa("POST", "/lab-formulas", FORMULA)).status, 201);
  assert.equal((await sa("POST", "/lab-formulas/E2E.SCALE/versions/1/apply", {})).status, 400, "an unvalidated formula cannot be applied");
  assert.equal((await sa("POST", "/lab-formulas/E2E.SCALE/versions/1/validate", { validatedBy: "QA Reviewer" })).status, 200);
  assert.equal((await sa("POST", "/lab-formulas/E2E.SCALE/versions/1/apply", {})).body.willApply, 1);
  assert.equal(store("labMaster/E2E1").parameters.find(p => p.code === "OUT").formulaId, "E2E.SCALE");
  /* 3. the laboratory adopts the master at the master prices; 4. sets its own price (history kept) */
  assert.equal((await post("/master/adopt", {})).body.willAdd, 2);
  const mine = code => admin.readAll(`restaurants/${B}/lab_tests`).find(t => t.data.masterCode === code);
  assert.equal(mine("E2E1").data.price, 100);
  assert.equal((await post("/prices/apply", { rows: [{ code: "E2E1", price: 120 }], reason: "local rate" })).body.changed, 1);
  assert.equal(mine("E2E1").data.price, 120); assert.equal(mine("E2E1").data.masterPrice, 100, "the master price is untouched");
  assert.ok(admin.readAll(`labData/${B}/lab_pricehistory`).length >= 1, "the price change is on record");
  /* 5. report design: layout, paper, prefix */
  assert.equal((await post("/settings/report", { labName: "Workflow Lab", signatories: [{ name: "Dr Signer" }], template: "hospital-style", paper: "A5", reportPrefix: "e2e" })).status, 200);
  /* 6. a referring doctor; 7. a patient; 8. an order that names the doctor */
  const doctor = (await post("/doctors", { name: "Dr Referrer" })).body.id;
  const patient = (await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "female", age: 30, consent: true }, TECH)).body.id;
  const ord = await post("/orders", { patientId: patient, testIds: [mine("E2E1").id, mine("E2E2").id], doctorId: doctor, payment: { mode: "cash" } }, CASHIER);
  assert.equal(ord.status, 201, JSON.stringify(ord.body)); assert.equal(ord.body.bill.total, 180, "120 + 60");
  const orderId = ord.body.id, orderDoc = admin.readAll(`labData/${B}/lab_orders`).find(o => o.id === orderId).data;
  assert.deepEqual([orderDoc.referredById, orderDoc.referredBy], [doctor, "Dr Referrer"]);
  /* 9. samples collected and received */
  const samples = admin.readAll(`labData/${B}/lab_samples`).filter(s => s.data.orderId === orderId);
  assert.equal(samples.length, 2, "one sample per sample type");
  for (const s of samples) for (const status of ["collected", "received"]) assert.equal((await post(`/samples/${s.id}/status`, { status }, TECH)).status, 200);
  /* 10. results: the registry formula calculates from the patient's sex and age */
  const scale = mine("E2E1").id, plain = mine("E2E2").id;
  assert.equal((await post(`/orders/${orderId}/results/${scale}`, { values: { A: "5" } }, TECH)).status, 200);
  const row = rows => rows.find(r => r.code === "OUT");
  const sheet = (await get(`/orders/${orderId}/results/${scale}`, TECH)).body;
  assert.equal(JSON.stringify(sheet).includes('"value":10'), true, "5 doubled for a female adult");
  assert.equal((await post(`/orders/${orderId}/results/${plain}`, { values: { U: "3" } }, TECH)).status, 200);
  /* 11. verify (technician) and 12. approve (owner) both results */
  for (const t of [scale, plain]) { assert.equal((await post(`/orders/${orderId}/results/${t}/verify`, {}, TECH)).status, 200); assert.equal((await post(`/orders/${orderId}/results/${t}/approve`, {})).status, 200); }
  /* 13. the report: the number uses the prefix, the layout is kept with it, the content is the approved values */
  const rep = await post(`/orders/${orderId}/report`, {});
  assert.equal(rep.status, 201); assert.match(rep.body.reportNo, /^E2E\/\d{4}-\d{2}\/000001$/);
  const rdoc = store(`labData/${B}/lab_reports/${orderId}_r1`);
  assert.deepEqual([rdoc.design.template, rdoc.design.paper], ["hospital-style", "A5"]);
  assert.ok(rdoc.content.tests.flatMap(t => t.rows).some(r => r.name === "Output" && r.value === "10.0"), "the calculated value is on the report");
  assert.equal(rdoc.content.patient.referredBy, "Dr Referrer");
  /* 14. a later layout change never alters an issued report, and the public check shows no patient detail */
  await post("/settings/report", { labName: "Workflow Lab", signatories: [{ name: "Dr Signer" }], template: "minimal-clinical", paper: "A4" });
  assert.equal((await get(`/orders/${orderId}/reports/1`)).body.report.design.template, "hospital-style");
  const check = await call("GET", `/api/lab-verify/${rep.body.token}`);
  assert.equal(check.status, 200); assert.equal(JSON.stringify(check.body).includes("Test Patient"), false);
  /* 15. an expense and the day book: cash in hand = cash received - cash expenses */
  assert.equal((await post("/expenses", { category: "Reagents and consumables", amount: 30, mode: "cash", note: "Made-up reagent purchase" }, CASHIER)).status, 201);
  const book = (await get(`/daybook?from=${day(0)}&to=${day(0)}`, CASHIER)).body.total;
  assert.deepEqual([book.netReceived, book.expenses, book.cashInHand, book.result], [180, 30, 150, 150]);
  assert.equal((await get(`/doctors/report?from=${day(0)}&to=${day(0)}`, CASHIER)).body.doctors[0].orders, 1);
  /* Super Admin sees counts only */
  const usage = (await sa("GET", "/lab-usage")).body, mineUsage = usage.labs.find(l => l.id === B);
  assert.deepEqual([mineUsage.ordersLast30Days, mineUsage.reportsIssued, mineUsage.tests], [1, 1, 2]);
  assert.equal(JSON.stringify(usage).includes("Test Patient"), false);

  /* isolation: a rival laboratory reaches none of it */
  const RAPI = `/api/lab/${B2}`;
  for (const [method, path] of [["GET", `/orders/${orderId}/reports/1`], ["GET", `/orders/${orderId}/reports`], ["GET", `/orders/${orderId}/results/${scale}`], ["GET", "/doctors"], ["GET", "/expenses"], ["GET", "/orders"]]) {
    const r = await call(method, RAPI + path, undefined, RIVAL);
    assert.ok(![200].includes(r.status) || (JSON.stringify(r.body).includes("Test Patient") === false && JSON.stringify(r.body).includes("Dr Referrer") === false), `${path} leaked to another laboratory`);
  }
  assert.equal((await call("GET", `${API}/orders/${orderId}/reports/1`, undefined, RIVAL)).status === 200, false, "the rival cannot read this lab's report through this lab's URL");
  assert.equal((await call("GET", `${API}/doctors`)).status, 401, "no token, no access");
  assert.equal((await call("GET", "/api/superadmin/lab-usage", undefined, OWNER)).status === 200, false, "a laboratory owner is not Super Admin");
});
