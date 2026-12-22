import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(6950, 250);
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

const B = "RST_IRON_AAAA", API = `/api/gym/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", WAITER = "t-waiter", OTHER = "t-other";
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = () => ist(0);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "Iron Gym", businessType: "gym", productId: "gym", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), gstNumber: "10ABVCS4198Q1ZC", ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER) => call("POST", API + path, body, token);
const member = id => admin.store.get(`restaurants/${B}/gym_members/${id}`);
async function setup() {
  const monthly = (await post("/plans", { name: "Monthly", durationDays: 30, price: 1180, gstPercent: 18 })).body.id;
  const quarter = (await post("/plans", { name: "Quarterly", durationDays: 90, price: 2950, gstPercent: 18 })).body.id;
  const m = await post("/members", { name: "Ravi Kumar", phone: "9876543210" }, CASHIER);
  assert.equal(m.status, 201, JSON.stringify(m.body));
  return { monthly, quarter, m: m.body.id, code: m.body.memberCode };
}
const sell = (x, over = {}, t = CASHIER) => post("/memberships", { memberId: x.m, planId: x.monthly, payment: { mode: "upi" }, ...over }, t);

test("every gym route needs a signed-in user", async () => {
  reset();
  for (const p of ["/plans", "/members", "/memberships", "/checkins", "/members/x/freeze", "/members/x/unfreeze", "/sales/x/void"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiters 403; cashiers cannot manage plans, freeze or void; locked subscription 402", async () => {
  reset();
  assert.equal((await post("/plans", { name: "Mo", durationDays: 30, price: 100 }, OTHER)).status, 404);
  assert.equal((await post("/plans", { name: "Mo", durationDays: 30, price: 100 }, WAITER)).status, 403);
  assert.equal((await post("/plans", { name: "Mo", durationDays: 30, price: 100 }, CASHIER)).status, 403);
  assert.equal((await post("/members/x/freeze", { days: 5, reason: "travel" }, CASHIER)).status, 403);
  assert.equal((await post("/sales/x/void", { reason: "oops" }, CASHIER)).status, 403);
  reset({ businessType: "salon" });
  assert.equal((await post("/plans", { name: "Mo", durationDays: 30, price: 100 })).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await post("/plans", { name: "Mo", durationDays: 30, price: 100 })).status, 402);
});

test("plans: validation, create, update; existing memberships keep their sold terms", async () => {
  reset();
  assert.equal((await post("/plans", { name: "", durationDays: 30, price: 1 })).status, 400);
  assert.equal((await post("/plans", { name: "Mo", durationDays: 0, price: 1 })).status, 400);
  const x = await setup();
  const sold = (await sell(x)).body;
  assert.equal((await post("/plans", { id: x.monthly, name: "Monthly", durationDays: 30, price: 2000, gstPercent: 18 })).status, 200);
  assert.equal(admin.store.get(`restaurants/${B}/gym_sales/${sold.id}`).totals.total, 1180, "the sold bill is unchanged");
  assert.equal((await post("/plans", { id: "ghost", name: "Mo", durationDays: 30, price: 100 })).status, 404);
});

test("members get sequential codes, unique phones, and plan fields cannot be written through the member form", async () => {
  reset();
  const x = await setup();
  assert.equal(x.code, "M00001");
  const second = await post("/members", { name: "Sita Devi", phone: "9811122233" }, CASHIER);
  assert.equal(second.body.memberCode, "M00002");
  assert.equal((await post("/members", { name: "Other", phone: "98765 43210" }, CASHIER)).status, 409, "same phone");
  assert.equal((await post("/members", { name: "R", phone: "9876543210" }, CASHIER)).status, 400);
  const edit = await post("/members", { id: x.m, name: "Ravi K", phone: "9876543210", endDate: "2099-01-01", planName: "Free forever", status: "inactive" }, CASHIER);
  assert.equal(edit.status, 200);
  assert.equal(member(x.m).name, "Ravi K");
  assert.equal(member(x.m).endDate, "", "dates only change through memberships");
  assert.equal(member(x.m).status, "active", "a cashier cannot switch an account off");
  assert.equal((await post("/members", { id: x.m, name: "Ravi K", phone: "9876543210", status: "inactive" }, OWNER)).status, 200);
  assert.equal(member(x.m).status, "inactive");
  assert.equal((await post("/members", { id: "ghost", name: "Ravi K", phone: "9000000000" }, OWNER)).status, 404);
});

test("selling a plan: price and dates from the database, GST split, invoice number, member updated", async () => {
  reset();
  const x = await setup();
  const r = await sell(x, { startDate: ist(-5), price: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const s = r.body.sale;
  assert.match(s.invoiceNo, /^GM\/20\d\d-\d\d\/00001$/);
  assert.equal(s.totals.total, 1180); assert.equal(s.line.taxable, 1000); assert.equal(s.line.cgst, 90);
  assert.equal(s.startDate, TODAY(), "a past start date is ignored");
  assert.equal(s.endDate, ist(29));
  assert.equal(s.kind, "new");
  assert.equal(member(x.m).endDate, ist(29)); assert.equal(member(x.m).planName, "Monthly"); assert.equal(member(x.m).lastSaleId, r.body.id);
  assert.equal((await sell(x, { memberId: "ghost" })).status, 400);
  assert.equal((await sell(x, { planId: "ghost" })).status, 400);
  assert.equal((await sell(x, { payment: { mode: "barter" } })).status, 400);
  assert.equal((await sell(x, { discountPercent: 20 })).status, 403, "cashier cap");
  assert.equal((await sell(x, { discountPercent: 20 }, OWNER)).status, 201);
  assert.equal((await sell(x, { startDate: "2026-02-30" })).status, 400);
  assert.equal((await sell(x, { startDate: ist(90) })).status, 400);
  await post("/plans", { id: x.monthly, name: "Monthly", durationDays: 30, price: 1180, active: false });
  assert.equal((await sell(x)).status, 400, "a switched-off plan cannot be sold");
});

test("renewing while covered extends from the current end; after expiry it starts today", async () => {
  reset();
  const x = await setup();
  await sell(x);                                              // today .. today+29
  const renewal = (await sell(x, { planId: x.quarter })).body.sale;
  assert.equal(renewal.kind, "renewal");
  assert.equal(renewal.startDate, ist(30));
  assert.equal(renewal.endDate, ist(30 + 89));
  assert.equal(member(x.m).endDate, ist(30 + 89));
  assert.equal(member(x.m).startDate, TODAY(), "the member's current period still began today");
  admin.store.get(`restaurants/${B}/gym_members/${x.m}`).endDate = ist(-10);
  const late = (await sell(x)).body.sale;
  assert.equal(late.kind, "new"); assert.equal(late.startDate, TODAY());
  const future = (await post("/memberships", { memberId: x.m, planId: x.monthly, startDate: ist(-1) }, OWNER));
  assert.equal(future.body.sale.startDate, ist(30), "still covered, so it queues after the current plan");
});

test("a switched-off member cannot buy", async () => {
  reset();
  const x = await setup();
  await post("/members", { id: x.m, name: "Ravi Kumar", phone: "9876543210", status: "inactive" });
  assert.equal((await sell(x)).status, 409);
});

test("check-in: by code, phone or id; refused when expired, frozen, no plan or inactive; once per day", async () => {
  reset();
  const x = await setup();
  const none = await post("/checkins", { code: x.code }, CASHIER);
  assert.equal(none.status, 409); assert.match(none.body.error, /no membership/); assert.equal(none.body.denied, true);
  await sell(x);
  const ok = await post("/checkins", { code: x.code.toLowerCase() }, CASHIER);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.member.name, "Ravi Kumar"); assert.equal(ok.body.daysLeft, 29);
  const again = await post("/checkins", { phone: "98765 43210" }, CASHIER);
  assert.equal(again.status, 200); assert.equal(again.body.alreadyCheckedIn, true);
  assert.equal(admin.readAll(`restaurants/${B}/gym_checkins`).length, 1, "one record per member per day");
  assert.equal(admin.readAll(`restaurants/${B}/gym_checkins`)[0].id, `${x.m}_${TODAY()}`);
  assert.equal((await post("/checkins", { memberId: x.m }, CASHIER)).body.alreadyCheckedIn, true);
  assert.equal((await post("/checkins", { code: "M99999" }, CASHIER)).status, 404);
  assert.equal((await post("/checkins", {}, CASHIER)).status, 400);
  assert.equal((await post("/checkins", { code: x.code }, WAITER)).status, 403);
  // expire them
  admin.store.get(`restaurants/${B}/gym_members/${x.m}`).endDate = ist(-1);
  admin.store.delete(`restaurants/${B}/gym_checkins/${x.m}_${TODAY()}`);
  const exp = await post("/checkins", { code: x.code }, CASHIER);
  assert.equal(exp.status, 409); assert.match(exp.body.error, /expired on/); assert.equal(exp.body.status, "expired");
  assert.equal(admin.readAll(`restaurants/${B}/gym_checkins`).length, 0, "a refused check-in records nothing");
});

test("freeze extends the end date, blocks entry, and unfreeze gives the unused days back", async () => {
  reset();
  const x = await setup();
  await sell(x);
  const end = ist(29);
  const bad = (body, t = OWNER) => post(`/members/${x.m}/freeze`, body, t);
  assert.equal((await bad({ days: 0, reason: "travel" })).status, 400);
  assert.equal((await bad({ days: 91, reason: "travel" })).status, 400);
  assert.equal((await bad({ days: 10, reason: "" })).status, 400);
  assert.equal((await bad({ days: 10, reason: "travel" })).status, 200);
  assert.equal(member(x.m).endDate, ist(39));
  assert.equal(member(x.m).frozenUntil, ist(9));
  assert.equal((await post("/checkins", { code: x.code }, CASHIER)).status, 409, "frozen");
  assert.equal((await bad({ days: 5, reason: "again" })).status, 409, "already frozen");
  assert.equal((await post(`/members/${x.m}/unfreeze`, {}, OWNER)).status, 200);
  assert.equal(member(x.m).endDate, ist(29), "all 10 unused days returned");
  assert.equal(member(x.m).frozenUntil, "");
  assert.equal((await post("/checkins", { code: x.code }, CASHIER)).status, 201);
  assert.equal((await post(`/members/${x.m}/unfreeze`, {}, OWNER)).status, 409, "not frozen");
  assert.equal(end, member(x.m).endDate);
  admin.store.get(`restaurants/${B}/gym_members/${x.m}`).endDate = ist(-2);
  assert.equal((await bad({ days: 5, reason: "travel" })).status, 409, "an expired membership cannot be frozen");
  assert.equal((await post("/members/ghost/freeze", { days: 5, reason: "travel" })).status, 404);
});

test("void restores the member's previous membership, only for the latest sale, and only once", async () => {
  reset();
  const x = await setup();
  const first = (await sell(x)).body;
  const second = (await sell(x, { planId: x.quarter })).body;
  assert.equal((await post(`/sales/${first.id}/void`, { reason: "wrong plan" })).status, 409, "a later sale exists");
  assert.equal((await post(`/sales/${second.id}/void`, { reason: "" })).status, 400);
  assert.equal((await post(`/sales/${second.id}/void`, { reason: "wrong plan" })).status, 200);
  assert.equal(member(x.m).endDate, ist(29)); assert.equal(member(x.m).planName, "Monthly"); assert.equal(member(x.m).lastSaleId, first.id);
  assert.equal((await post(`/sales/${second.id}/void`, { reason: "again" })).status, 409);
  await post(`/members/${x.m}/freeze`, { days: 5, reason: "travel" });
  assert.equal((await post(`/sales/${first.id}/void`, { reason: "after freeze" })).status, 409, "frozen since the sale");
  await post(`/members/${x.m}/unfreeze`, {});
  assert.equal((await post(`/sales/${first.id}/void`, { reason: "refund" })).status, 200);
  assert.equal(member(x.m).endDate, ""); assert.equal(member(x.m).planName, "");
  assert.equal((await post("/sales/nope/void", { reason: "xyz" })).status, 404);
});

test("sales, check-ins, freezes and voids are audited with the acting user", async () => {
  reset();
  const x = await setup();
  const s = (await sell(x)).body;
  await post("/checkins", { code: x.code }, CASHIER);
  await post(`/members/${x.m}/freeze`, { days: 3, reason: "travel" });
  await post(`/members/${x.m}/unfreeze`, {});
  await post(`/sales/${s.id}/void`, { reason: "oops" });
  const logs = admin.readAll("auditLogs");
  for (const a of ["plan_created", "member_created", "membership_sold", "member_checked_in", "membership_frozen", "membership_unfrozen", "sale_voided"]) assert.ok(logs.some(l => l.data.action === a), a);
  assert.equal(logs.find(l => l.data.action === "member_checked_in").data.performedByUid, "u-cashier");
});
