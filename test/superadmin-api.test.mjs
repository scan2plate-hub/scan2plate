import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(8000, 250);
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

const SUPER = "t-super", OWNER = "t-owner", USER = "t-user";
const ist = n => new Date(Date.now() + n * 86_400_000).toISOString();
const company = JSON.parse(readFileSync(new URL("../content/company.json", import.meta.url), "utf8"));
const get = (path, t = SUPER) => call("GET", `/api/superadmin${path}`, undefined, t);
const post = (path, body, t = SUPER) => call("POST", `/api/superadmin${path}`, body, t);

function reset() {
  admin.resetStore();
  for (const [t, uid] of [[SUPER, "u-super"], [OWNER, "u-owner"], [USER, "u-user"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed("superAdmins/u-super", { email: "u-super@example.com", status: "active" });
  admin.seed("restaurants/RST_A", { restaurantName: "Alpha Cafe", businessType: "restaurant", productId: "restaurant", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 3 * 86_400_000), createdAt: new Date(Date.now() - 86_400_000), city: "Patna" });
  admin.seed("restaurants/RST_B", { restaurantName: "Beta Pharmacy", businessType: "pharmacy", productId: "pharmacy", adminUid: "u-user", subscriptionStatus: "expired", billingState: "awaiting_first_payment", createdAt: new Date(Date.now() - 5 * 86_400_000) });
  admin.seed("restaurants/RST_C", { restaurantName: "Gamma Gym", businessType: "gym", adminUid: "u-user", subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 90 * 86_400_000), createdAt: new Date(Date.now() - 60 * 86_400_000) });
}

test("every super admin route refuses signed-out users, ordinary owners and unknown tokens", async () => {
  reset();
  for (const [m, p] of [["GET", "/overview"], ["GET", "/businesses"], ["POST", "/businesses/RST_A/suspend"], ["POST", "/businesses/RST_A/reactivate"], ["GET", "/company"], ["POST", "/company"], ["GET", "/products"], ["POST", "/products/pharmacy/staging"], ["GET", "/audit"]]) {
    assert.equal((await call(m, `/api/superadmin${p}`, m === "POST" ? {} : undefined)).status, 401, `${p} signed out`);
    assert.equal((await call(m, `/api/superadmin${p}`, m === "POST" ? {} : undefined, OWNER)).status, 403, `${p} owner`);
    assert.equal((await call(m, `/api/superadmin${p}`, m === "POST" ? {} : undefined, "bogus")).status, 401, `${p} bad token`);
  }
});

test("a disabled super admin is refused", async () => {
  reset();
  admin.seed("superAdmins/u-super", { status: "disabled" });
  assert.equal((await get("/overview")).status, 403);
});

test("overview counts businesses by type and state", async () => {
  reset();
  const r = await get("/overview");
  assert.equal(r.status, 200);
  const c = r.body.counts;
  assert.equal(c.total, 3); assert.deepEqual(c.byType, { restaurant: 1, pharmacy: 1, gym: 1 });
  assert.equal(c.awaitingFirstPayment, 1); assert.equal(c.expiringIn7Days, 1); assert.equal(c.suspended, 0); assert.equal(c.createdLast30Days, 2);
  assert.equal(c.active, 2);
});

test("business list: filters, search, newest first, no private contact data", async () => {
  reset();
  const all = (await get("/businesses")).body;
  assert.deepEqual(all.businesses.map(b => b.id), ["RST_A", "RST_B", "RST_C"]);
  assert.deepEqual((await get("/businesses?type=pharmacy")).body.businesses.map(b => b.id), ["RST_B"]);
  assert.deepEqual((await get("/businesses?status=expired")).body.businesses.map(b => b.id), ["RST_B"]);
  assert.deepEqual((await get("/businesses?q=gamma")).body.businesses.map(b => b.id), ["RST_C"]);
  assert.equal((await get("/businesses?limit=1")).body.businesses.length, 1);
  assert.doesNotMatch(JSON.stringify(all), /@example\.com|phone/i);
});

test("suspend locks the business for every application API; reactivate restores it; both audited", async () => {
  reset();
  admin.seed("memberships/u-owner_RST_A", { uid: "u-owner", businessId: "RST_A", role: "owner", status: "active" });
  assert.equal((await post("/businesses/RST_A/suspend", { reason: "" })).status, 400);
  assert.equal((await post("/businesses/NOPE/suspend", { reason: "fraud check" })).status, 404);
  assert.equal((await post("/businesses/RST_A/suspend", { reason: "payment dispute" })).status, 200);
  const doc = admin.store.get("restaurants/RST_A");
  assert.equal(doc.status, "suspended"); assert.equal(doc.suspendedReason, "payment dispute"); assert.equal(doc.previousStatus, "active");
  assert.equal((await post("/businesses/RST_A/suspend", { reason: "again" })).status, 409);
  assert.equal(doc.restaurantName, "Alpha Cafe", "nothing is deleted");
  assert.equal((await get("/businesses?status=suspended")).body.businesses.length, 1);
  assert.equal((await post("/businesses/RST_A/reactivate", {})).status, 200);
  assert.equal(admin.store.get("restaurants/RST_A").status, "active");
  assert.equal((await post("/businesses/RST_A/reactivate", {})).status, 409);
  const logs = admin.readAll("auditLogs").filter(l => l.data.restaurantId === "RST_A");
  assert.deepEqual(logs.map(l => l.data.action).sort(), ["business_reactivated", "business_suspended"]);
  assert.equal(logs[0].data.role, "super_admin");
});

test("a super admin cannot suspend a business they own", async () => {
  reset();
  admin.seed("restaurants/RST_MINE", { restaurantName: "Mine", businessType: "gym", adminUid: "u-super" });
  assert.equal((await post("/businesses/RST_MINE/suspend", { reason: "test run" })).status, 409);
});

test("a suspended business is refused by an industry API with 402", async () => {
  reset();
  admin.seed("restaurants/RST_G", { restaurantName: "Iron", businessType: "gym", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 9e9) });
  const call2 = () => call("POST", "/api/gym/RST_G/plans", { name: "Monthly", durationDays: 30, price: 1000 }, OWNER);
  assert.equal((await call2()).status, 201);
  await post("/businesses/RST_G/suspend", { reason: "review" });
  assert.equal((await call2()).status, 402);
  await post("/businesses/RST_G/reactivate", {});
  assert.equal((await call2()).status, 201);
});

test("company details: public read falls back to the build-time values, super admin edits are validated, versioned and audited", async () => {
  reset();
  const pub = await call("GET", "/api/platform/company");
  assert.equal(pub.status, 200); assert.equal(pub.body.company.gstin, company.gstin); assert.equal(pub.body.company.version, 0);
  assert.equal((await fetch(`${BASE}/api/platform/company`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 404, "no public write route");
  assert.equal((await post("/company", { ...company, gstin: "BAD" })).status, 400);
  assert.equal((await post("/company", company)).status, 409, "nothing changed");
  const edit = await post("/company", { ...company, phone: "+91 9000000000", supportEmail: "help@scan2plate.com" });
  assert.equal(edit.status, 200); assert.deepEqual(edit.body.changed.sort(), ["phone", "supportEmail"]); assert.equal(edit.body.version, 1);
  const after = (await call("GET", "/api/platform/company")).body.company;
  assert.equal(after.phone, "+91 9000000000"); assert.equal(after.version, 1); assert.equal(after.legalName, company.legalName);
  assert.equal((await post("/company", { ...company, phone: "+91 9111111111", supportEmail: "help@scan2plate.com" })).body.version, 2);
  const hist = admin.readAll("platformSettings/company/history");
  assert.equal(hist.length, 2); assert.equal(hist.find(h => h.id === "000001").data.before.phone, company.phone);
  assert.ok(admin.readAll("auditLogs").some(l => l.data.action === "company_updated" && l.data.restaurantId === "__platform__"));
  assert.equal((await call("POST", "/api/superadmin/company", { ...company, phone: "+91 9222222222" }, OWNER)).status, 403);
});

test("the public company endpoint exposes only company fields, with a short cache", async () => {
  reset();
  admin.seed("platformSettings/company", { ...company, version: 3, updatedBy: "u-super", secretNote: "do not leak" });
  const res = await fetch(`${BASE}/api/platform/company`);
  assert.match(res.headers.get("cache-control"), /max-age=300/);
  const body = await res.json();
  assert.equal(body.company.version, 3);
  assert.equal(JSON.stringify(body).includes("do not leak"), false); assert.equal(JSON.stringify(body).includes("u-super"), false);
});

test("staging: super admin switches an unlaunched product on, then can create a staging business; nobody else can", async () => {
  reset();
  const create = (t, productId = "pharmacy") => call("POST", "/api/platform/businesses", { name: "Stage Pharmacy", productId, phone: "9876543210" }, t);
  assert.equal((await create(SUPER)).status, 409, "not enabled yet");
  const list = (await get("/products")).body.products;
  assert.equal(list.find(p => p.id === "pharmacy").launched, false); assert.equal(list.find(p => p.id === "laboratory").buildable, true, "every product in the catalogue now has an application");
  assert.equal((await post("/products/restaurant/staging", { enabled: true })).status, 409, "launched products need no staging");
  // (The refusal for a product with no application built is only reachable when the catalogue has one; today every product has an app.)
  assert.equal((await post("/products/ghost/staging", { enabled: true })).status, 404);
  assert.equal((await post("/products/pharmacy/staging", { enabled: true })).status, 200);
  assert.equal((await create(USER)).status, 409, "an ordinary account still cannot create it");
  const ok = await create(SUPER);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.business.subscriptionStatus, "active");
  const doc = admin.store.get(`restaurants/${ok.body.business.id}`);
  assert.equal(doc.staging, true); assert.equal(doc.billingState, "staging"); assert.ok(doc.planExpiryDate.getTime() > Date.now() && doc.planExpiryDate.getTime() < Date.now() + 31 * 86_400_000);
  const apiCall = await call("POST", `/api/pharmacy/${ok.body.business.id}/medicines`, { name: "Paracetamol 500", salePrice: 20, gstPercent: 12 }, SUPER);
  assert.notEqual(apiCall.status, 402, "usable without payment");
  assert.equal((await post("/products/pharmacy/staging", { enabled: false })).status, 200);
  assert.equal((await create(SUPER)).status, 409, "switched off again");
  assert.equal((await get("/businesses?status=staging")).body.businesses.length, 1);
});

test("audit viewer returns one business's entries newest first, and the platform log by default", async () => {
  reset();
  await post("/businesses/RST_A/suspend", { reason: "review" }); await post("/businesses/RST_A/reactivate", {});
  await post("/company", { ...company, phone: "+91 9000000000" });
  const a = (await get("/audit?businessId=RST_A")).body;
  assert.deepEqual(a.entries.map(e => e.action).sort(), ["business_reactivated", "business_suspended"]);
  assert.equal(a.entries[0].by, "u-super@example.com");
  const p = (await get("/audit")).body;
  assert.equal(p.businessId, "__platform__"); assert.deepEqual(p.entries.map(e => e.action), ["company_updated"]);
  assert.equal((await get("/audit?businessId=RST_B")).body.entries.length, 0);
});
