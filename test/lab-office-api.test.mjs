// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(12500, 100);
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

const B = "RST_LABO_AAAA", B2 = "RST_LABO_BBBB", API = `/api/lab/${B}`;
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
const store = path => admin.store.get(path);
const day = n => new Date(Date.now() + 330 * 60_000 + n * 864e5).toISOString().slice(0, 10);
const DOC = { name: "Dr Sample", qualification: "MBBS", phone: "9876543210" };
const EXP = { category: "Rent", amount: 1000, mode: "cash", note: "Monthly rent" };
let base = null; const fresh = () => { reset(); base = null; };
async function order(extra = {}, token = CASHIER) {
  if (!base) base = { t: (await post("/tests", { name: "Panel", price: 100, sampleType: "blood", parameters: [{ name: "Part A", unit: "u", decimals: 1 }] })).body.id, p: (await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).body.id };
  return post("/orders", { patientId: base.p, testIds: [base.t], ...extra }, token);
}

test("doctors: manager adds and edits, staff may read the active list, duplicates refused, one lab never sees another's", async () => {
  fresh();
  assert.equal((await post("/doctors", DOC, TECH)).status, 403); assert.equal((await post("/doctors", DOC, CASHIER)).status, 403);
  assert.equal((await post("/doctors", { name: "" })).status, 400); assert.equal((await post("/doctors", { ...DOC, phone: "12" })).status, 400);
  const made = await post("/doctors", DOC); assert.equal(made.status, 201);
  assert.equal((await post("/doctors", { ...DOC, name: "dr. sample" })).status, 409, "same name again");
  assert.equal((await get("/doctors", TECH)).body.doctors.length, 1); assert.equal((await get("/doctors", WAITER)).status, 403);
  assert.equal((await post(`/doctors/${made.body.id}`, { clinic: "New Clinic" })).status, 200);
  assert.equal(store(`labData/${B}/lab_doctors/${made.body.id}`).clinic, "New Clinic");
  const second = (await post("/doctors", { name: "Dr Other" })).body.id;
  assert.equal((await post(`/doctors/${second}`, { name: "Dr Sample" })).status, 409, "rename into a duplicate");
  await post(`/doctors/${second}`, { active: false });
  assert.deepEqual((await get("/doctors?active=1", TECH)).body.doctors.map(d => d.name), ["Dr Sample"]);
  assert.equal((await post("/doctors", DOC, RIVAL, `/api/lab/${B2}`)).status, 201, "the other lab has its own list");
  assert.equal((await get("/doctors", OWNER)).body.doctors.length, 2, "and they do not mix");
  assert.equal((await post(`/doctors/${made.body.id}`, { clinic: "x" }, RIVAL, `/api/lab/${B2}`)).status, 404, "cannot edit another lab's doctor");
});

test("an order can name a listed doctor (name copied from the list) or type one; an inactive or unknown doctor is refused", async () => {
  fresh();
  const d = (await post("/doctors", DOC)).body.id, off = (await post("/doctors", { name: "Dr Off", active: false })).body.id;
  assert.equal((await order({ doctorId: "nope" })).status, 400); assert.equal((await order({ doctorId: off })).status, 400);
  const listed = await order({ doctorId: d, referredBy: "ignored text" }); assert.equal(listed.status, 201, JSON.stringify(listed.body));
  const doc = admin.readAll(`labData/${B}/lab_orders`).find(o => o.id === listed.body.id).data;
  assert.deepEqual([doc.referredById, doc.referredBy], [d, "Dr Sample"]);
  const typed = await order({ referredBy: "Dr Typed" }); assert.equal(typed.status, 201);
  assert.equal(admin.readAll(`labData/${B}/lab_orders`).find(o => o.id === typed.body.id).data.referredBy, "Dr Typed");
  assert.equal((await order({ doctorId: d }, TECH)).status, 403, "billing rules are unchanged");
});

test("doctor report: counts and billed per doctor for a period; cashier may read, technician may not; no commission", async () => {
  fresh(); const d = (await post("/doctors", DOC)).body.id;
  await order({ doctorId: d }); await order({ doctorId: d }); await order({ referredBy: "Dr Typed" }); await order({});
  const r = await get(`/doctors/report?from=${day(0)}&to=${day(0)}`, CASHIER);
  assert.equal(r.status, 200); assert.deepEqual(r.body.doctors.map(x => [x.name, x.orders, x.billed]), [["Dr Sample", 2, 200], ["Dr Typed", 1, 100]]);
  assert.equal(JSON.stringify(r.body).includes("ommission"), false);
  assert.equal((await get("/doctors/report", TECH)).status, 403);
  assert.equal((await get(`/doctors/report?from=${day(1)}&to=${day(0)}`)).status, 400); assert.equal((await get("/doctors/report?from=x&to=y")).status, 400);
  assert.equal((await get(`/doctors/report?from=${day(-400)}&to=${day(0)}`)).status, 400, "at most a year");
});

test("expenses: cashier records, manager cancels (never deletes), totals ignore cancelled ones, bad input refused", async () => {
  fresh();
  assert.equal((await post("/expenses", EXP, TECH)).status, 403); assert.equal((await post("/expenses", EXP, WAITER)).status, 403);
  for (const bad of [{ amount: 0 }, { amount: "x" }, { category: "Nope" }, { note: "" }, { mode: "cheque" }, { date: day(2) }]) assert.equal((await post("/expenses", { ...EXP, ...bad }, CASHIER)).status, 400, JSON.stringify(bad));
  const a = await post("/expenses", EXP, CASHIER), b = await post("/expenses", { ...EXP, category: "Other", amount: 250.5, mode: "upi", note: "Courier" }, CASHIER);
  assert.equal(a.status, 201);
  const list = (await get(`/expenses?from=${day(0)}&to=${day(0)}`, CASHIER)).body;
  assert.equal(list.total.total, 1250.5); assert.deepEqual(list.total.byMode, { cash: 1000, upi: 250.5, card: 0, bank: 0 }); assert.equal(list.expenses.length, 2);
  assert.equal((await post(`/expenses/${a.body.id}/void`, { reason: "entered twice" }, CASHIER)).status, 403, "a cashier cannot cancel");
  assert.equal((await post(`/expenses/${a.body.id}/void`, { reason: "x" })).status, 400, "a reason is required");
  assert.equal((await post(`/expenses/${a.body.id}/void`, { reason: "entered twice" })).status, 200);
  assert.equal((await post(`/expenses/${a.body.id}/void`, { reason: "again again" })).status, 409);
  const after = (await get(`/expenses?from=${day(0)}&to=${day(0)}`, CASHIER)).body;
  assert.equal(after.total.total, 250.5); assert.equal(after.expenses.length, 2, "the cancelled entry is still on record");
  assert.equal(store(`labData/${B}/lab_expenses/${a.body.id}`).status, "void"); assert.equal(store(`labData/${B}/lab_expenses/${a.body.id}`).voidReason, "entered twice");
  assert.equal((await get("/expenses", TECH)).status, 403);
  assert.equal((await post(`/expenses/${b.body.id}/void`, { reason: "not mine" }, RIVAL, `/api/lab/${B2}`)).status, 404, "another lab's expense cannot be reached");
  assert.equal((await get("/expenses", RIVAL, `/api/lab/${B2}`)).body.expenses.length, 0);
});

test("day book: received less expenses, cash in hand from cash only", async () => {
  fresh(); await order({}); // one bill of 100, paid in cash in full
  await post("/expenses", { ...EXP, amount: 30, note: "Cash spend" }, CASHIER); await post("/expenses", { ...EXP, amount: 20, mode: "upi", note: "UPI spend" }, CASHIER);
  const v = await post("/expenses", { ...EXP, amount: 500, note: "Cancelled spend" }, CASHIER); await post(`/expenses/${v.body.id}/void`, { reason: "wrong entry" });
  const r = (await get(`/daybook?from=${day(0)}&to=${day(0)}`, CASHIER)).body;
  assert.deepEqual(r.total, { billed: 100, netReceived: 100, expenses: 50, cashInHand: 70, result: 50 });
  assert.equal((await get("/daybook", TECH)).status, 403);
  assert.equal((await get("/daybook?from=bad", CASHIER)).status, 400);
});
