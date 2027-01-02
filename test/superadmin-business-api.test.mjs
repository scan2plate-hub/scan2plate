// Super Admin: categories, add business for an owner, demo business in every category.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(11700, 100);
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
const call = (method, path, token, body) => fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const { PRODUCTS } = await import("../public/js/products-catalog.js");
const SUPER = "t-super";
const sa = (method, path, body) => call(method, `/api/superadmin${path}`, SUPER, body);
function begin() { admin.resetStore(); admin.knownAuthEmails.clear(); admin.authUsers.set(SUPER, { uid: "u-super", email: "boss@scan2plate.com" }); admin.authUsers.set("t-plain", { uid: "u-plain", email: "plain@example.com" }); admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" }); }
const stagingAll = () => admin.seed("platformSettings/products", { staging: Object.fromEntries(PRODUCTS.map(p => [p.id, true])) });

test("categories: every product with launch state, counts and the plans that apply; Super Admin only", async () => {
  begin();
  admin.seed("restaurants/R1", { restaurantName: "Cafe One", businessType: "restaurant", status: "active", subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 30 * 864e5) });
  admin.seed("restaurants/R2", { restaurantName: "Cafe Two", businessType: "restaurant", status: "suspended" });
  admin.seed("restaurants/L1", { restaurantName: "Lab One", businessType: "laboratory", status: "active", subscriptionStatus: "active", demo: true });
  admin.seed("subscriptionPlans/p-lab", { name: "Lab monthly (fixture)", businessType: "laboratory", monthlyPrice: 123, yearlyPrice: 1234, trialDays: 7, active: true });
  admin.seed("subscriptionPlans/p-all", { name: "Any (fixture)", businessType: "all", monthlyPrice: 5, active: true });
  admin.seed("subscriptionPlans/p-off", { name: "Off", businessType: "laboratory", monthlyPrice: 1, active: false });
  const r = await sa("GET", "/categories"); assert.equal(r.status, 200);
  assert.deepEqual(r.body.categories.map(c => c.id), PRODUCTS.map(p => p.id));
  const by = Object.fromEntries(r.body.categories.map(c => [c.id, c]));
  assert.deepEqual([by.restaurant.launched, by.laboratory.launched, by.hospital.launched], [true, true, false]);
  assert.deepEqual(by.restaurant.counts, { total: 2, active: 1, suspended: 1, demo: 0 }); assert.deepEqual([by.laboratory.counts.total, by.laboratory.counts.demo], [1, 1]);
  assert.deepEqual(by.laboratory.plans.map(p => [p.name, p.monthly, p.yearly, p.trialDays]), [["Lab monthly (fixture)", 123, 1234, 7], ["Any (fixture)", 5, null, 0]]);
  assert.equal((await call("GET", "/api/superadmin/categories", "t-plain")).status, 403);
});

test("add a business for an owner: existing account only, any launched category, unpaid or with a trial", async () => {
  begin(); admin.knownAuthEmails.set("owner@example.com", "u-owner");
  const ok = await sa("POST", "/businesses/add", { productId: "restaurant", name: "Added Cafe", ownerEmail: "Owner@Example.com", phone: "9876543210", city: "Patna" });
  assert.equal(ok.status, 201); assert.equal(ok.body.business.state, "awaiting_first_payment");
  const doc = admin.store.get(`restaurants/${ok.body.business.id}`);
  assert.deepEqual([doc.businessType, doc.adminUid, doc.subscriptionStatus, doc.billingState, doc.orderMode], ["restaurant", "u-owner", "expired", "awaiting_first_payment", "table"]);
  assert.equal(admin.store.get(`memberships/u-owner_${ok.body.business.id}`).role, "owner");
  assert.equal(admin.readAll(`restaurants/${ok.body.business.id}/tables`).length, 10);
  const trial = await sa("POST", "/businesses/add", { productId: "laboratory", name: "Added Lab", ownerEmail: "owner@example.com", phone: "9876543210", trialDays: 14 });
  assert.equal(trial.status, 201); assert.equal(trial.body.business.state, "trial");
  assert.equal((await call("GET", `/api/lab/${trial.body.business.id}/subscription`, (admin.authUsers.set("t-o", { uid: "u-owner", email: "owner@example.com" }), "t-o"))).body.subscription.state, "trial");
  assert.equal((await sa("POST", "/businesses/add", { productId: "restaurant", name: "X Cafe", ownerEmail: "nobody@example.com", phone: "9876543210" })).status, 404, "never creates a login for a person");
  assert.equal((await sa("POST", "/businesses/add", { productId: "pharmacy", name: "A Pharmacy", ownerEmail: "owner@example.com", phone: "9876543210" })).status, 409, "unlaunched needs staging on");
  stagingAll(); assert.equal((await sa("POST", "/businesses/add", { productId: "pharmacy", name: "A Pharmacy", ownerEmail: "owner@example.com", phone: "9876543210" })).status, 201);
  for (const bad of [{ productId: "nope" }, { name: "A" }, { ownerEmail: "bad" }, { phone: "123" }, { trialDays: 61 }, { trialDays: 2.5 }]) assert.equal((await sa("POST", "/businesses/add", { productId: "restaurant", name: "Good Name", ownerEmail: "owner@example.com", phone: "9876543210", ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await call("POST", "/api/superadmin/businesses/add", "t-plain", { productId: "restaurant", name: "Good Name", ownerEmail: "owner@example.com", phone: "9876543210" })).status, 403);
  assert.ok(admin.readAll("auditLogs").some(l => l.data.action === "business_added"));
});

test("a demo business in every category: a sign-in per role, passwords shown once and stored nowhere, trial that ends by itself", async () => {
  begin(); stagingAll();
  const roles = { restaurant: ["Owner", "Manager", "Cashier", "Kitchen", "Waiter"], hotel: ["Owner", "Hotel manager", "Front desk cashier", "Housekeeping"], laboratory: ["Owner", "Front desk", "Technician", "Pathologist", "Lab manager"], hospital: ["Owner", "Hospital manager", "Receptionist", "Doctor (Dr Demo Physician)", "Nurse", "Accountant", "Pharmacist", "Laboratory technician"] };
  const seen = new Set();
  for (const p of PRODUCTS.slice(0, 10)) {
    const raw = await fetch(`${BASE}/api/superadmin/demo`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SUPER}` }, body: JSON.stringify({ productId: p.id }) });
    assert.equal(raw.status, 201, p.id); assert.match(raw.headers.get("cache-control"), /no-store/);
    const r = await raw.json();
    assert.deepEqual(r.accounts.map(a => a.role), roles[p.id] || ["Owner", "Manager", "Cashier", "Staff"], p.id);
    for (const a of r.accounts) { assert.ok(a.email.endsWith("@example.com") && a.password.length >= 20); assert.ok(!seen.has(a.password), "unique password"); seen.add(a.password); }
    const biz = admin.store.get(`restaurants/${r.business.id}`);
    assert.deepEqual([biz.demo, biz.businessType, biz.billingState], [true, p.businessType, "trial"], p.id);
    assert.equal(admin.readAll("memberships").filter(m => m.data.businessId === r.business.id).length, r.accounts.length, `${p.id} memberships`);
    const stored = JSON.stringify([...admin.store.entries()]); for (const a of r.accounts) assert.ok(!stored.includes(a.password), `${p.id}: password stored`);
  }
  assert.equal((await sa("POST", "/demo", { productId: "restaurant" })).status, 409, "ten live demos at most");
  assert.equal((await sa("POST", "/demo", { productId: "nope" })).status, 400);
  assert.equal((await call("POST", "/api/superadmin/demo", "t-plain", { productId: "restaurant" })).status, 403);
});

test("a restaurant demo owner can use the restaurant app's access check and an unlaunched category needs staging", async () => {
  begin();
  assert.equal((await sa("POST", "/demo", { productId: "hospital" })).status, 409, "hospital is not launched and staging is off");
  const r = await sa("POST", "/demo", { productId: "restaurant" }); assert.equal(r.status, 201);
  const owner = r.body.accounts[0]; admin.authUsers.set("t-d", { uid: `uid-${owner.email}`, email: owner.email });
  const mine = (await call("GET", "/api/platform/me/businesses", "t-d")).body.businesses; assert.equal(mine.length, 1); assert.deepEqual([mine[0].role, mine[0].businessType], ["owner", "restaurant"]);
  const cook = r.body.accounts.find(a => a.role === "Kitchen"); admin.authUsers.set("t-k", { uid: `uid-${cook.email}`, email: cook.email });
  assert.equal((await call("GET", "/api/platform/me/businesses", "t-k")).body.businesses[0].role, "kitchen");
});
