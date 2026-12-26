// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(11300, 100);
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

const B = "RST_LABH_AAAA", B2 = "RST_LABH_BBBB", API = `/api/lab/${B}`;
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
const SUPER = "t-super", ADMIN_API = "/api/superadmin", PORT_ = process.env.PORT;
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const store = path => admin.store.get(path);
const sa = (method, path, body) => call(method, ADMIN_API + path, body, SUPER);
const lab = () => store(`restaurants/${B}`);
const setLab = patch => admin.store.set(`restaurants/${B}`, { ...lab(), ...patch });
const iso = offset => new Date(Date.now() + 330 * 60_000 + offset * 864e5).toISOString().slice(0, 10);
function begin() {
  reset(); admin.authUsers.set(SUPER, { uid: "u-super", email: "boss@scan2plate.com" }); admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  admin.seed("restaurants/RST_SHOP_1", { restaurantName: "A Shop", businessType: "retail", adminUid: "u-owner", subscriptionStatus: "active" });
}
async function someData() {
  const a = (await post("/tests", { name: "Test A", price: 100, sampleType: "blood", parameters: [{ name: "Pp", decimals: 1 }] })).body.id;
  const patient = (await post("/patients", { name: "Secret Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).body.id;
  const order = (await post("/orders", { patientId: patient, testIds: [a] }, CASHIER)).body.id;
  return { a, patient, order };
}

test("super admin lists laboratories only, with subscription state; ordinary users cannot", async () => {
  begin(); setLab({ subscriptionStatus: "active", planExpiryDate: iso(40), city: "Darbhanga" });
  admin.seed(`restaurants/${B2}`, { ...store(`restaurants/${B2}`), subscriptionStatus: "expired", billingState: "awaiting_first_payment", planExpiryDate: undefined });
  const r = await sa("GET", "/labs");
  assert.equal(r.status, 200); assert.deepEqual(r.body.labs.map(l => l.id).sort(), [B, B2].sort(), "the retail shop is not listed");
  assert.deepEqual(r.body.summary, { active: 1, awaiting_payment: 1 });
  const mine = r.body.labs.find(l => l.id === B); assert.deepEqual([mine.subscription.state, mine.subscription.daysLeft, mine.city], ["active", 40, "Darbhanga"]);
  assert.deepEqual((await sa("GET", "/labs?state=awaiting_payment")).body.labs.map(l => l.id), [B2]);
  assert.deepEqual((await sa("GET", "/labs?q=darbhanga")).body.labs.map(l => l.id), [B]);
  assert.equal((await call("GET", ADMIN_API + "/labs", undefined, OWNER)).status, 403, "a laboratory owner is not a super admin");
  assert.equal((await call("GET", ADMIN_API + "/labs", undefined, undefined)).status, 401);
});

test("usage is counts only: nothing from a patient, order or report reaches Super Admin", async () => {
  begin(); setLab({ planExpiryDate: iso(40) }); await someData();
  const r = await sa("GET", `/labs/${B}`);
  assert.equal(r.status, 200); assert.deepEqual(r.body.usage, { patients: 1, orders: 1, ordersLast30Days: 1, reportsIssued: 0, staff: 3 });
  assert.deepEqual(Object.keys(r.body).sort(), ["lab", "success", "usage"]);
  const text = JSON.stringify(r.body);
  for (const secret of ["Secret Patient", "9876543210", "L000001", "Test A"]) assert.ok(!text.includes(secret), `Super Admin response must not contain ${secret}`);
  assert.equal((await sa("GET", `/labs/${B2}`)).body.usage.patients, 0, "counts are per laboratory");
  assert.equal((await sa("GET", "/labs/RST_SHOP_1")).status, 404, "not a laboratory"); assert.equal((await sa("GET", "/labs/nope")).status, 404);
  const logs = admin.readAll("auditLogs").map(l => l.data).filter(l => l.action === "lab_usage_viewed" && l.restaurantId === B);
  assert.equal(logs.length, 1); assert.equal(logs[0].role, "super_admin");
});

test("Super Admin has no route into laboratory records, and the lab API does not let a non-member in", async () => {
  begin(); setLab({ planExpiryDate: iso(40) }); const x = await someData();
  for (const path of ["/patients?q=Secret", `/patients/${x.patient}`, "/dashboard", "/bills", "/orders", `/orders/${x.order}/reports`, "/collection", "/settings/report"]) {
    assert.equal((await call("GET", API + path, undefined, SUPER)).status, 404, `lab ${path}`);
  }
  assert.equal((await call("POST", API + "/patients", { name: "X Y", phone: "9999999999", consent: true }, SUPER)).status, 404);
  for (const path of [`/labs/${B}/patients`, `/labs/${B}/orders`, `/labs/${B}/reports`, `/labs/${B}/export`]) assert.equal((await fetch(`http://127.0.0.1:${PORT_}${ADMIN_API}${path}`, { headers: { Authorization: `Bearer ${SUPER}` } })).status, 404, `superadmin ${path}`);
  assert.equal(admin.readAll(`labData/${B}/lab_patients`).length, 1, "and nothing was changed");
});

test("start trial: once, 1 to 60 days, then the laboratory opens; never over a longer plan or a suspension", async () => {
  begin(); setLab({ subscriptionStatus: "expired", billingState: "awaiting_first_payment", planExpiryDate: undefined });
  assert.equal((await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).status, 402, "locked until paid or trial");
  const sub0 = (await get("/subscription", OWNER)).body; assert.deepEqual([sub0.subscription.state, sub0.canRenew], ["awaiting_payment", true]);
  for (const days of [0, 61, 2.5, "x", undefined]) assert.equal((await sa("POST", `/labs/${B}/trial`, { days })).status, 400, String(days));
  const ok = await sa("POST", `/labs/${B}/trial`, { days: 14 });
  assert.equal(ok.status, 200); assert.equal(ok.body.trialEndsOn, iso(14));
  assert.deepEqual([lab().planExpiryDate, lab().trialEndsOn, lab().subscriptionStatus, lab().billingState], [iso(14), iso(14), "active", "trial"]);
  assert.equal((await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).status, 201, "the trial opens the laboratory");
  const sub = (await get("/subscription", TECH)).body; assert.deepEqual([sub.subscription.state, sub.subscription.daysLeft, sub.canRenew], ["trial", 14, false]);
  assert.ok(admin.readAll("auditLogs").some(l => l.data.action === "lab_trial_granted" && l.data.restaurantId === B), "the grant is in the audit log");
  assert.equal((await sa("POST", `/labs/${B}/trial`, { days: 14 })).status, 409, "a second trial is refused");
  begin(); setLab({ planExpiryDate: iso(100) }); assert.equal((await sa("POST", `/labs/${B}/trial`, { days: 14 })).status, 409, "not over a longer paid plan");
  begin(); setLab({ status: "suspended" }); assert.equal((await sa("POST", `/labs/${B}/trial`, { days: 14 })).status, 409, "not to get around a suspension"); assert.equal(lab().status, "suspended");
  assert.equal((await sa("POST", `/labs/RST_SHOP_1/trial`, { days: 14 })).status, 404, "laboratories only");
  assert.equal((await call("POST", ADMIN_API + `/labs/${B}/trial`, { days: 14 }, OWNER)).status, 403, "the lab owner cannot grant themselves a trial");
});

test("suspension locks every laboratory route but not the public report check; reactivation restores it", async () => {
  begin(); setLab({ planExpiryDate: iso(40) }); const x = await someData();
  await post("/settings/report", { labName: "Lab", signatories: [{ name: "Dr X" }] });
  await post(`/samples/${admin.readAll(`labData/${B}/lab_samples`)[0].id}/status`, { status: "collected" }, TECH);
  const sample = admin.readAll(`labData/${B}/lab_samples`)[0].id; await post(`/samples/${sample}/status`, { status: "received" }, TECH);
  await post(`/orders/${x.order}/results/${x.a}`, { values: { PP: "5" } }, TECH); await post(`/orders/${x.order}/results/${x.a}/verify`, {}, TECH); await post(`/orders/${x.order}/results/${x.a}/approve`);
  const token = (await post(`/orders/${x.order}/report`, {})).body.token; assert.match(token, /^[a-f0-9]{32}$/);
  assert.equal((await sa("POST", `/businesses/${B}/suspend`, { reason: "Non-payment dispute" })).status, 200);
  for (const path of ["/patients?q=Secret", "/dashboard", "/orders", `/orders/${x.order}/reports`, `/orders/${x.order}/reports/1`, "/settings/report", `/patients/${x.patient}/export`]) assert.equal((await get(path, OWNER)).status, 402, `suspended: ${path}`);
  assert.equal((await post("/patients", { name: "Another One", phone: "9999999999", consent: true }, OWNER)).status, 402);
  const sub = (await get("/subscription", OWNER)); assert.equal(sub.status, 200); assert.equal(sub.body.subscription.state, "suspended"); assert.match(sub.body.subscription.message, /suspended/);
  const verify = await call("GET", `/api/lab-verify/${token}`); assert.equal(verify.status, 200); assert.equal(verify.body.valid, true, "patients holding a report can still check it");
  assert.equal((await sa("POST", `/businesses/${B}/reactivate`, {})).status, 200);
  assert.equal((await get("/dashboard", OWNER)).status, 200);
});

test("when the plan ends: a 7-day grace period with a warning, then read-only; reports and export stay available, nothing can be written", async () => {
  begin(); setLab({ planExpiryDate: iso(40) }); const x = await someData();
  setLab({ planExpiryDate: iso(-3) });
  const g = (await get("/subscription", OWNER)).body.subscription; assert.deepEqual([g.state, g.locked, g.graceDaysLeft], ["grace", false, 4]); assert.match(g.message, /keep working until/);
  assert.equal((await post("/patients", { name: "Grace Patient", phone: "9999999999", gender: "male", age: 30, consent: true }, TECH)).status, 201, "work continues in grace");
  setLab({ planExpiryDate: iso(-8) });
  const l = (await get("/subscription", OWNER)).body.subscription; assert.deepEqual([l.state, l.locked, l.readOnly], ["lapsed", true, true]);
  assert.equal((await post("/patients", { name: "Late Patient", phone: "9999999999", consent: true }, TECH)).status, 402, "no new work");
  assert.equal((await post(`/orders/${x.order}/results/${x.a}`, { values: { PP: "9" } }, TECH)).status, 402);
  assert.equal((await post("/orders", { patientId: x.patient, testIds: [x.a] }, CASHIER)).status, 402);
  assert.equal((await post("/tests", { name: "New one", price: 5, sampleType: "blood" })).status, 402);
  assert.equal((await get("/bills", CASHIER)).status, 402); assert.equal((await get("/dashboard", OWNER)).status, 402);
  assert.equal((await get("/patients?q=Secret", TECH)).status, 200, "records stay readable");
  assert.equal((await get(`/patients/${x.patient}/export`, OWNER)).status, 200, "and exportable by the manager or owner");
  assert.equal((await get("/orders", TECH)).status, 200);
  assert.equal((await get(`/orders/${x.order}/reports`, TECH)).status, 200);
  setLab({ planExpiryDate: iso(30) });
  assert.equal((await post("/patients", { name: "Renewed Patient", phone: "9999999999", gender: "male", age: 30, consent: true }, TECH)).status, 201, "renewing restores everything at once");
});

test("renewal notice: shown from 7 days before the end; other kinds of business are not served by the lab subscription route", async () => {
  begin(); setLab({ planExpiryDate: iso(5) });
  const s = (await get("/subscription", TECH)).body.subscription; assert.deepEqual([s.state, s.daysLeft], ["renewal_due", 5]); assert.match(s.message, /ends in 5 days/);
  assert.equal((await call("GET", "/api/lab/RST_SHOP_1/subscription", undefined, OWNER)).status, 404);
  assert.equal((await get("/subscription", WAITER)).status, 200, "any member may see the state"); assert.equal((await get("/subscription", RIVAL)).status, 404, "an outsider may not");
  assert.equal((await get("/subscription", "nobody")).status, 401);
});

test("Super Admin can create a fictional demo laboratory: five sign-ins, passwords shown once and stored nowhere, 14-day trial, capped", async () => {
  begin(); admin.knownAuthEmails.clear();
  const raw = await fetch(`${BASE}/api/superadmin/labs/demo`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SUPER}` }, body: "{}" });
  assert.equal(raw.status, 201); assert.match(raw.headers.get("cache-control"), /no-store/);
  const r = await raw.json();
  assert.equal(r.accounts.length, 5); assert.deepEqual(r.accounts.map(a => a.role), ["Owner", "Front desk", "Technician", "Pathologist", "Lab manager"]);
  assert.equal(new Set(r.accounts.map(a => a.password)).size, 5); assert.ok(r.accounts.every(a => a.password.length >= 20 && a.email.endsWith("@example.com")));
  const stored = JSON.stringify([...admin.store.entries()]);
  for (const a of r.accounts) assert.ok(!stored.includes(a.password), "no password is stored or logged");
  const biz = store(`restaurants/${r.lab.id}`); assert.deepEqual([biz.demo, biz.staging, biz.businessType, biz.billingState], [true, true, "laboratory", "trial"]);
  const list = (await sa("GET", "/labs")).body.labs.find(l => l.id === r.lab.id); assert.equal(list.demo, true); assert.equal(list.subscription.state, "trial");
  // the owner login works against the laboratory; the front desk cannot approve results
  const tok = email => { const uid = `uid-${email}`; admin.authUsers.set(`tok-${uid}`, { uid, email }); return `tok-${uid}`; };
  const owner = r.accounts[0], desk = r.accounts[1];
  assert.equal((await call("GET", `/api/lab/${r.lab.id}/subscription`, undefined, tok(owner.email))).body.subscription.state, "trial");
  assert.equal((await call("GET", `/api/lab/${r.lab.id}/dashboard`, undefined, tok(desk.email))).status, 200);
  assert.equal((await call("POST", `/api/lab/${r.lab.id}/orders/x/results/y/approve`, {}, tok(desk.email))).status, 403);
  assert.equal((await call("GET", `/api/lab/${B}/patients?q=abc`, undefined, tok(owner.email))).status, 404, "a demo lab cannot see another lab");
  const log = admin.readAll("auditLogs").map(l => l.data).find(l => l.action === "demo_business_created"); assert.equal(log.restaurantId, r.lab.id); assert.ok(!JSON.stringify(log).includes(owner.email));
  assert.equal((await call("POST", ADMIN_API + "/labs/demo", {}, OWNER)).status, 403, "only Super Admin");
  for (let i = 0; i < 9; i++) assert.equal((await sa("POST", "/labs/demo", {})).status, 201);
  assert.equal((await sa("POST", "/labs/demo", {})).status, 409, "at most ten live demos at a time");
});
