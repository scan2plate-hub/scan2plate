// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(11100, 100);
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

const B = "RST_LABG_AAAA", B2 = "RST_LABG_BBBB", API = `/api/lab/${B}`;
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
import { labCan, LAB_ROLES, LAB_BASE_ROLE, LAB_PERMISSIONS, labRoleName } from "../public/js/rbac.js";
import { dueDate, isOverdue } from "../public/js/lab-core.js";
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const store = path => admin.store.get(path);
const PEOPLE = { desk: "front_desk", tech: "technician", path: "pathologist", lm: "lab_manager" };
function staff() {
  for (const [key, labRole] of Object.entries(PEOPLE)) {
    admin.authUsers.set(`t-${key}`, { uid: `u-${key}`, email: `${key}@example.com` });
    admin.seed(`memberships/u-${key}_${B}`, { uid: `u-${key}`, businessId: B, role: LAB_BASE_ROLE[labRole], labRole, status: "active" });
  }
}
const TOKENS = { front_desk: "t-desk", technician: "t-tech", pathologist: "t-path", lab_manager: "t-lm" };
async function setup() {
  const a = (await post("/tests", { name: "Test A", price: 100, sampleType: "blood", parameters: [{ name: "P", decimals: 1 }] })).body.id;
  const patient = (await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TOKENS.front_desk)).body.id;
  return { a, patient };
}

test("laboratory roles: each gets exactly its own permissions; owner and admin always have all; no labRole means the platform role decides", () => {
  const has = r => LAB_PERMISSIONS.filter(p => labCan("staff", r, p));
  assert.deepEqual(has("front_desk"), ["lab.register", "lab.collect", "lab.bill"].sort((a, b) => LAB_PERMISSIONS.indexOf(a) - LAB_PERMISSIONS.indexOf(b)));
  assert.deepEqual(has("technician"), ["lab.register", "lab.collect", "lab.results", "lab.verify"]);
  assert.deepEqual(has("pathologist"), ["lab.collect", "lab.results", "lab.verify", "lab.approve"]);
  assert.ok(!has("lab_manager").includes("lab.approve") && has("lab_manager").includes("lab.manage") && has("lab_manager").includes("lab.void"));
  for (const p of LAB_PERMISSIONS) { assert.equal(labCan("owner", "front_desk", p), true, "the owner is never limited by a stray labRole"); assert.equal(labCan("admin", "technician", p), p !== undefined && labCan("admin", "", p)); }
  assert.equal(labCan("cashier", "", "lab.bill"), true, "legacy behaviour is unchanged without a labRole");
  assert.equal(labCan("staff", "", "lab.results"), true);
  assert.equal(labCan("cashier", "made_up", "lab.bill"), true, "an unknown labRole is ignored, not trusted");
  assert.equal(labCan("waiter", "", "lab.collect"), false);
  assert.deepEqual(LAB_ROLES.map(r => LAB_BASE_ROLE[r]).sort(), ["cashier", "manager", "staff", "staff"]);
  assert.equal(labRoleName("staff", "pathologist"), "Pathologist / approver"); assert.equal(labRoleName("cashier", ""), "cashier");
});

test("due dates never claim lateness early", () => {
  assert.equal(dueDate("2026-05-10", 6), "2026-05-10"); assert.equal(dueDate("2026-05-10", 24), "2026-05-11"); assert.equal(dueDate("2026-05-10", 71), "2026-05-12"); assert.equal(dueDate("bad", 6), "");
  assert.equal(isOverdue({ status: "processing", date: "2026-05-10", maxTurnaroundHours: 6 }, "2026-05-10"), false, "due today is not late");
  assert.equal(isOverdue({ status: "processing", date: "2026-05-10", maxTurnaroundHours: 6 }, "2026-05-11"), true);
  assert.equal(isOverdue({ status: "ready", date: "2026-05-01", maxTurnaroundHours: 6 }, "2026-05-11"), false);
  assert.equal(isOverdue({ status: "registered", date: "2026-05-10", maxTurnaroundHours: 0 }, "2026-05-10"), false);
});

test("team: the owner gives laboratory roles; they are stored with a matching platform role; bad combinations are refused", async () => {
  reset(); const P = `/api/platform/businesses/${B}/members`;
  for (const [email, uid] of [["a@example.com", "u-a"], ["b@example.com", "u-b"], ["c@example.com", "u-c"]]) admin.knownAuthEmails.set(email, uid);
  const add = await call("POST", P, { email: "a@example.com", labRole: "pathologist", name: "Dr A" }, OWNER);
  assert.equal(add.status, 201); assert.deepEqual([add.body.member.role, add.body.member.labRole], ["staff", "pathologist"]);
  const m = store(`memberships/u-a_${B}`); assert.deepEqual([m.role, m.labRole], ["staff", "pathologist"]);
  assert.equal((await call("POST", P, { email: "b@example.com", labRole: "boss" }, OWNER)).status, 400, "unknown laboratory role");
  assert.equal((await call("POST", P, { email: "b@example.com", role: "kitchen" }, OWNER)).status, 400, "kitchen and waiter make no sense in a laboratory");
  assert.equal((await call("POST", P, { email: "b@example.com", role: "waiter" }, OWNER)).status, 400);
  assert.equal((await call("POST", P, { email: "b@example.com", role: "cashier" }, OWNER)).status, 201, "a plain platform role still works");
  assert.equal(store(`memberships/u-b_${B}`).labRole, undefined);
  assert.equal((await call("POST", P, { email: "a@example.com", labRole: "front_desk" }, OWNER)).status, 201, "changing a person's role replaces the old one");
  assert.deepEqual([store(`memberships/u-a_${B}`).role, store(`memberships/u-a_${B}`).labRole], ["cashier", "front_desk"]);
  assert.equal((await call("POST", P, { email: "c@example.com", role: "cashier" }, OWNER)).status, 201);
  assert.equal((await call("POST", P, { email: "c@example.com", role: "staff" }, OWNER)).status, 201);
  assert.equal(store(`memberships/u-c_${B}`).labRole, undefined, "re-adding with a plain role clears an earlier labRole");
  const list = (await call("GET", P, undefined, OWNER)).body.members;
  assert.equal(list.find(x => x.uid === "u-a").labRole, "front_desk");
  const mine = (await call("GET", "/api/platform/me/businesses", undefined, "t-owner")).body.businesses.find(x => x.id === B);
  assert.equal(mine.labRole, "");
  for (const key of ["lab_manager"]) assert.equal((await call("POST", P, { email: "b@example.com", labRole: key }, CASHIER)).status, 403, "only people who manage members can assign roles");
  assert.equal((await call("POST", `/api/platform/businesses/${B2}/members`, { email: "b@example.com", labRole: "technician" }, OWNER)).status, 404, "not another lab's team");
});

test("a laboratory role cannot be given to another kind of business", async () => {
  reset(); admin.seed("restaurants/RST_SHOP_1", { restaurantName: "Shop", businessType: "retail", adminUid: "u-owner", subscriptionStatus: "active" });
  admin.knownAuthEmails.set("a@example.com", "u-a");
  assert.equal((await call("POST", "/api/platform/businesses/RST_SHOP_1/members", { email: "a@example.com", labRole: "technician" }, OWNER)).status, 400);
});

test("each laboratory role can do its own work and nothing else, on the real routes", async () => {
  reset(); staff(); const { a, patient } = await setup();
  const okOrder = await post("/orders", { patientId: patient, testIds: [a] }, TOKENS.front_desk);
  assert.equal(okOrder.status, 201, "front desk registers and bills");
  for (const key of ["technician", "pathologist"]) assert.equal((await post("/orders", { patientId: patient, testIds: [a] }, TOKENS[key])).status, 403, `${key} may not bill`);
  assert.equal((await post("/orders", { patientId: patient, testIds: [a] }, TOKENS.lab_manager)).status, 201, "a lab manager may bill");
  assert.equal((await get("/bills", TOKENS.front_desk)).status, 200);
  assert.equal((await get("/bills", TOKENS.pathologist)).status, 403);
  assert.equal((await get("/collection", TOKENS.technician)).status, 403);
  assert.equal((await get("/patients?q=Test", TOKENS.pathologist)).status, 403, "the pathologist does not browse the patient list");
  assert.equal((await get("/patients?q=Test", TOKENS.technician)).status, 200);
  const id = okOrder.body.id; const sample = admin.readAll(`labData/${B}/lab_samples`).find(x => x.data.orderId === id).id;
  assert.equal((await post(`/samples/${sample}/status`, { status: "collected" }, TOKENS.front_desk)).status, 200, "front desk collects");
  assert.equal((await post(`/samples/${sample}/status`, { status: "received" }, TOKENS.technician)).status, 200);
  const values = { values: { P: "5" } };
  assert.equal((await post(`/orders/${id}/results/${a}`, values, TOKENS.front_desk)).status, 403, "front desk cannot enter results");
  assert.equal((await post(`/orders/${id}/results/${a}`, values, TOKENS.technician)).status, 200);
  assert.equal((await post(`/orders/${id}/results/${a}/verify`, {}, TOKENS.front_desk)).status, 403);
  assert.equal((await post(`/orders/${id}/results/${a}/approve`, {}, TOKENS.technician)).status, 403, "a technician cannot approve");
  assert.equal((await post(`/orders/${id}/results/${a}/approve`, {}, TOKENS.lab_manager)).status, 403, "a lab manager cannot approve unless they are the owner or a pathologist");
  assert.equal((await post(`/orders/${id}/results/${a}/verify`, {}, TOKENS.technician)).status, 200);
  assert.equal((await post(`/orders/${id}/results/${a}/approve`, {}, TOKENS.pathologist)).status, 200, "the pathologist approves");
  assert.equal((await post("/settings/report", { labName: "Lab", signatories: [{ name: "Dr X" }] }, TOKENS.pathologist)).status, 403, "and cannot change the report design");
  assert.equal((await post("/settings/report", { labName: "Lab", signatories: [{ name: "Dr X" }] }, TOKENS.lab_manager)).status, 200, "the lab manager can");
  assert.equal((await post(`/orders/${id}/report`, {}, TOKENS.pathologist)).status, 201, "the pathologist issues the report");
  assert.equal((await post("/tests", { name: "New test", price: 10, sampleType: "blood" }, TOKENS.pathologist)).status, 403);
  assert.equal((await post("/tests", { name: "New test", price: 10, sampleType: "blood" }, TOKENS.lab_manager)).status, 201);
  assert.equal((await post(`/orders/${id}/cancel`, { reason: "Mistake" }, TOKENS.front_desk)).status, 403);
  assert.equal((await post(`/orders/${id}/cancel`, { reason: "Mistake" }, TOKENS.lab_manager)).status, 409, "allowed to try; the order is past the point of cancelling");
});

test("a laboratory role overrides the stored platform role; a removed member loses everything", async () => {
  reset(); admin.authUsers.set("t-x", { uid: "u-x", email: "x@example.com" });
  admin.seed(`memberships/u-x_${B}`, { uid: "u-x", businessId: B, role: "manager", labRole: "front_desk", status: "active" });   // a manager on paper, front desk by lab role
  assert.equal((await post("/tests", { name: "New test", price: 10, sampleType: "blood" }, "t-x")).status, 403, "lab role wins over the broader platform role");
  assert.equal((await get("/bills", "t-x")).status, 200);
  admin.store.set(`memberships/u-x_${B}`, { ...admin.store.get(`memberships/u-x_${B}`), status: "removed" });
  assert.equal((await get("/bills", "t-x")).status, 404);
  const discount = (await (async () => { admin.store.set(`memberships/u-x_${B}`, { uid: "u-x", businessId: B, role: "manager", labRole: "front_desk", status: "active" }); const { a, patient } = await setup(); return post("/orders", { patientId: patient, testIds: [a], discountPercent: 10, reason: "Staff family" }, "t-x"); })());
  assert.equal(discount.status, 403, "concessions follow the lab role too");
});

test("dashboard: counts of waiting work from real records; money and names only for those who may see them", async () => {
  reset(); staff(); const { a, patient } = await setup();
  const o1 = (await post("/orders", { patientId: patient, testIds: [a], payment: { amount: 40, mode: "cash" } }, TOKENS.front_desk)).body.id;
  await post("/orders", { patientId: patient, testIds: [a], payment: { amount: 100, mode: "upi" } }, TOKENS.front_desk);
  const cancelled = (await post("/orders", { patientId: patient, testIds: [a] }, TOKENS.front_desk)).body.id; await post(`/orders/${cancelled}/cancel`, { reason: "Mistake" }, TOKENS.lab_manager === "x" ? OWNER : OWNER);
  const sampleOf = oid => admin.readAll(`labData/${B}/lab_samples`).find(s => s.data.orderId === oid).id;
  for (const status of ["collected", "received"]) await post(`/samples/${sampleOf(o1)}/status`, { status }, TOKENS.technician);
  await post(`/orders/${o1}/results/${a}`, { values: { P: "5" } }, TOKENS.technician);
  const d = (await get("/dashboard", OWNER)).body;
  assert.deepEqual([d.today.orders, d.today.cancelled], [2, 1]);
  assert.deepEqual(d.attention, { samplesToCollect: 1, samplesToReceive: 0, resultsToVerify: 1, resultsIncomplete: 0, resultsToApprove: 0, overdueOrders: 0, openOrders: 2 });
  assert.deepEqual([d.money.billedToday, d.money.receivedToday, d.money.refundedToday, d.money.duesCount, d.money.duesAmount], [200, 240, 0, 1, 60]);
  assert.equal(d.latest.length, 2); assert.equal(d.latest[0].patientName, "Test Patient");
  await post(`/orders/${o1}/results/${a}/verify`, {}, TOKENS.technician);
  assert.equal((await get("/dashboard", OWNER)).body.attention.resultsToApprove, 1);
  const tech = (await get("/dashboard", TOKENS.technician)).body;
  assert.equal(tech.money, undefined, "a technician sees no money"); assert.equal(tech.latest.length, 2);
  const path = (await get("/dashboard", TOKENS.pathologist)).body;
  assert.equal(path.money, undefined); assert.equal(path.latest, undefined, "a pathologist sees counts, not the patient list"); assert.equal(path.attention.resultsToApprove, 1);
  assert.ok(!JSON.stringify(path).includes("Test Patient"));
  assert.equal((await get("/dashboard", TOKENS.front_desk)).body.money.receivedToday, 240);
  assert.equal((await get("/dashboard", WAITER)).status, 403); assert.equal((await get("/dashboard", "nobody")).status, 401);
  assert.deepEqual((await get("/dashboard", RIVAL, `/api/lab/${B2}`)).body.today, { orders: 0, cancelled: 0, byStatus: {} }, "another laboratory sees none of it");
});

test("dashboard: an order past its due date is counted as overdue; one due today is not", async () => {
  reset(); staff(); const { a, patient } = await setup();
  const id = (await post("/orders", { patientId: patient, testIds: [a] }, TOKENS.front_desk)).body.id;
  assert.equal((await get("/dashboard")).body.attention.overdueOrders, 0);
  admin.store.set(`labData/${B}/lab_orders/${id}`, { ...admin.store.get(`labData/${B}/lab_orders/${id}`), date: "2020-01-01", maxTurnaroundHours: 24 });
  assert.equal((await get("/dashboard")).body.attention.overdueOrders, 1);
});
