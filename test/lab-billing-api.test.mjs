// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(10900, 100);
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

const B = "RST_LABF_AAAA", B2 = "RST_LABF_BBBB", API = `/api/lab/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", WAITER = "t-waiter", RIVAL = "t-rival";
const ist = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

function reset() {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [WAITER, "u-waiter"], [RIVAL, "u-rival"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  for (const [id, owner] of [[B, "u-owner"], [B2, "u-rival"]]) admin.seed(`restaurants/${id}`, { restaurantName: "Lab", businessType: "laboratory", productId: "laboratory", adminUid: owner, subscriptionStatus: "active", subscriptionEnd: new Date(Date.now() + 30 * 864e5).toISOString() });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const MGR = "t-mgr";
const store = path => admin.store.get(path);
const mgr = () => { admin.seed("memberships/u-mgr_" + B, { uid: "u-mgr", businessId: B, role: "manager", status: "active" }); admin.authUsers.set(MGR, { uid: "u-mgr", email: "m@example.com" }); };
async function catalogue() {
  const a = (await post("/tests", { name: "Test A", price: 100, sampleType: "blood", parameters: [{ name: "P", decimals: 1 }] })).body.id;
  const b = (await post("/tests", { name: "Test B", price: 200, sampleType: "blood", gstPercent: 0 })).body.id;
  const c = (await post("/tests", { name: "Test C", price: 50, sampleType: "urine" })).body.id;
  const pkg = (await post("/profiles", { name: "Basic package", price: 250, gstPercent: 0, testIds: [a, b] })).body.id;
  const patient = (await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).body.id;
  return { a, b, c, pkg, patient };
}
const order = (x, extra = {}, token = CASHIER) => post("/orders", { patientId: x.patient, ...extra }, token);
const ledger = () => admin.readAll(`labData/${B}/lab_ledger`).map(e => e.data);

test("a package is billed once at its own price; its tests join the order and samples", async () => {
  reset(); mgr(); const x = await catalogue();
  const r = await order(x, { profileIds: [x.pkg], testIds: [x.c], payment: { amount: 100, mode: "upi" } });
  assert.equal(r.status, 201);
  assert.equal(r.body.bill.total, 300, "250 package + 50 single test");
  assert.deepEqual(r.body.bill.lines.map(l => [l.name, l.mrp]), [["Test C", 50], ["Basic package (package)", 250]]);
  const o = store(`labData/${B}/lab_orders/${r.body.id}`);
  assert.deepEqual(o.tests.map(t => t.name).sort(), ["Test A", "Test B", "Test C"]);
  assert.equal(o.tests.filter(t => t.packageId === x.pkg).length, 2);
  assert.deepEqual(o.packages, [{ id: x.pkg, name: "Basic package" }]);
  assert.equal(admin.readAll(`labData/${B}/lab_samples`).filter(s => s.data.orderId === r.body.id).length, 2, "blood and urine");
  assert.equal(store(`labData/${B}/lab_bills/${o.billId}`).packages[0].price, 250);
});

test("package-only orders work; a test already in the package is refused; two packages sharing a test make one test line", async () => {
  reset(); x = await catalogue();
  assert.equal((await order(x, { profileIds: [x.pkg] })).status, 201, "package only");
  const dupe = await order(x, { profileIds: [x.pkg], testIds: [x.a] });
  assert.equal(dupe.status, 400); assert.match(dupe.body.error, /already part of the package/);
  const pkg2 = (await post("/profiles", { name: "Second package", price: 120, gstPercent: 0, testIds: [x.b, x.c] })).body.id;
  const both = await order(x, { profileIds: [x.pkg, pkg2] });
  assert.equal(both.body.bill.total, 370);
  assert.equal(store(`labData/${B}/lab_orders/${both.body.id}`).tests.filter(t => t.id === x.b).length, 1, "Test B appears once");
  assert.equal((await order(x, {})).status, 400, "nothing chosen");
  assert.equal((await order(x, { profileIds: ["nope"] })).status, 400, "unknown package");
  await post("/profiles", { id: x.pkg, name: "Basic package", price: 250, gstPercent: 0, testIds: [x.a, x.b], active: false });
  assert.equal((await order(x, { profileIds: [x.pkg] })).status, 400, "inactive package");
});
let x;

test("package price takes concession and GST like any line; a package with a missing test is refused", async () => {
  reset(); mgr(); x = await catalogue();
  const gst = (await post("/profiles", { name: "Taxed package", price: 118, gstPercent: 18, testIds: [x.a] })).body.id;
  const r = await order(x, { profileIds: [gst], discountPercent: 10, reason: "Staff family" }, MGR);
  assert.equal(r.status, 201); assert.equal(r.body.bill.total, 106, "the existing bill rounding to whole rupees applies to packages too"); assert.ok(r.body.bill.totals.cgst > 0);
  admin.store.delete(`restaurants/${B}/lab_tests/${x.a}`); admin.store.delete(`labData/${B}/lab_tests/${x.a}`);
  const broken = await order(x, { profileIds: [x.pkg] });
  assert.equal(broken.status, 400);
});

test("refunds: only for cancelled orders, partial allowed, never more than was due, numbered without gaps", async () => {
  reset(); mgr(); x = await catalogue();
  const r = await order(x, { testIds: [x.a, x.b], payment: { amount: 300, mode: "cash" } }); const id = r.body.id;
  assert.equal((await post(`/orders/${id}/refund`, { amount: 10, mode: "cash", reason: "test" }, MGR)).status, 409, "not cancelled yet");
  assert.equal((await post(`/orders/${id}/cancel`, { reason: "Patient left" }, CASHIER)).status, 403, "cashier cannot cancel");
  assert.equal((await post(`/orders/${id}/cancel`, { reason: "Patient left" }, MGR)).body.refundDue, 300);
  assert.deepEqual([store(`labData/${B}/lab_orders/${id}`).refundPending, store(`labData/${B}/lab_orders/${id}`).refunded], [300, 0]);
  assert.equal((await post(`/orders/${id}/refund`, { amount: 100, mode: "cash", reason: "Returned" }, CASHIER)).status, 403, "cashier cannot refund");
  assert.equal((await post(`/orders/${id}/refund`, { amount: 100, mode: "cash", reason: "Returned" }, TECH)).status, 403);
  for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: "x" }, { amount: 1.234 }, { amount: 301 }, { amount: 50, mode: "cheque" }, { amount: 50, reason: "" }]) {
    assert.equal((await post(`/orders/${id}/refund`, { mode: "cash", reason: "Returned", ...bad }, MGR)).status, 400, JSON.stringify(bad));
  }
  const one = await post(`/orders/${id}/refund`, { amount: 100, mode: "cash", reason: "Returned", reference: "slip 1" }, MGR);
  assert.equal(one.status, 201); assert.match(one.body.refundNo, /^LAB-R/); assert.deepEqual([one.body.refunded, one.body.pending], [100, 200]);
  const two = await post(`/orders/${id}/refund`, { amount: 200, mode: "upi", reason: "Returned rest" }, OWNER);
  assert.deepEqual([two.body.refunded, two.body.pending], [300, 0]);
  assert.notEqual(one.body.refundNo, two.body.refundNo);
  assert.equal((await post(`/orders/${id}/refund`, { amount: 1, mode: "cash", reason: "More" }, OWNER)).status, 400, "nothing left to refund");
  const list = (await get(`/orders/${id}/refunds`, CASHIER)).body.refunds;
  assert.deepEqual(list.map(f => [f.amount, f.mode]), [[100, "cash"], [200, "upi"]]);
  assert.equal(store(`labData/${B}/lab_bills/${store(`labData/${B}/lab_orders/${id}`).billId}`).refunded, 300);
  assert.equal((await post(`/orders/${id}/refund`, { amount: 1, reason: "x y z" }, RIVAL, `/api/lab/${B2}`)).status, 404, "another lab cannot touch it");
});

test("two refunds at the same moment cannot refund more than was due", async () => {
  reset(); mgr(); x = await catalogue();
  const id = (await order(x, { testIds: [x.a], payment: { amount: 100, mode: "cash" } })).body.id; await post(`/orders/${id}/cancel`, { reason: "Mistake" }, MGR);
  const [p, q] = await Promise.all([post(`/orders/${id}/refund`, { amount: 100, mode: "cash", reason: "Same" }, MGR), post(`/orders/${id}/refund`, { amount: 100, mode: "cash", reason: "Same" }, OWNER)]);
  assert.equal(admin.readAll(`labData/${B}/lab_refunds`).length, 1, JSON.stringify([p.status, q.status]));
  assert.equal(store(`labData/${B}/lab_orders/${id}`).refunded, 100);
});

test("every payment and refund is written to the ledger; the collection report adds them by day, month and mode", async () => {
  reset(); mgr(); x = await catalogue();
  const o1 = (await order(x, { testIds: [x.a], payment: { amount: 40, mode: "cash" } })).body.id;
  await post(`/orders/${o1}/payment`, { amount: 60, mode: "upi" }, CASHIER);
  const o2 = (await order(x, { testIds: [x.b], payment: { amount: 200, mode: "card" } })).body.id;
  await order(x, { testIds: [x.c], payment: { amount: 0 } });
  await post(`/orders/${o2}/cancel`, { reason: "Wrong test" }, MGR); await post(`/orders/${o2}/refund`, { amount: 50, mode: "cash", reason: "Part refund" }, MGR);
  assert.equal(ledger().length, 4, "no entry for a zero payment");
  const day = (await get("/collection", CASHIER)).body, t = day.rows[0];
  assert.equal(day.rows.length, 1);
  assert.deepEqual([t.collected.cash, t.collected.upi, t.collected.card, t.collectedTotal], [40, 60, 200, 300]);
  assert.deepEqual([t.refunded.cash, t.refundedTotal, t.net], [50, 50, 250]);
  assert.deepEqual(t.netByMode, { cash: -10, upi: 60, card: 200 }, "cash drawer is net of what was handed back");
  assert.deepEqual([t.bills, t.voided, t.billed], [2, 1, 150], "the cancelled bill is not counted as billed");
  assert.equal(day.total.net, 250);
  const month = (await get(`/collection?group=month&from=${day.from.slice(0, 8)}01`, OWNER)).body;
  assert.equal(month.rows.length, 1); assert.match(month.rows[0].period, /^\d{4}-\d{2}$/);
  const other = await get("/collection?from=2020-01-01&to=2020-01-31");
  assert.deepEqual(other.body.rows, []);
  assert.deepEqual((await get("/collection", RIVAL, `/api/lab/${B2}`)).body.rows, [], "another lab sees none of it");
});

test("collection report: who may read it, input checks, and what the audit log holds", async () => {
  reset(); x = await catalogue(); await order(x, { testIds: [x.a], payment: { amount: 100, mode: "cash" } });
  assert.equal((await get("/collection", TECH)).status, 403, "technicians do not see takings");
  assert.equal((await get("/collection", WAITER)).status, 403);
  assert.equal((await get("/collection", "nobody")).status, 401);
  for (const q of ["from=bad", "to=2026-13-40", "from=2026-05-02&to=2026-05-01", "from=2020-01-01&to=2026-01-01"]) assert.equal((await get(`/collection?${q}`)).status, 400, q);
  assert.equal((await get("/collection?from=2026-01-01&to=2026-01-31", CASHIER)).status, 200);
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data));
  assert.ok(logs.includes("collection_viewed") && logs.includes("order_registered"));
  for (const secret of ["Test Patient", "9876543210"]) assert.ok(!logs.includes(secret));
  assert.ok(!JSON.stringify(ledger()).includes("Test Patient"), "the ledger holds no patient names");
});
