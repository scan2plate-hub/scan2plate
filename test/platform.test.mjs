import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.PORT = testPort(5600, 300);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
// Wait for the server to accept connections instead of guessing a delay: a slow machine used to fail whole files here.
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }

const call = (method, path, body, token) => fetch(`${BASE}${path}`, {
  method,
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

const OWNER = "tok-owner", OTHER = "tok-other", CASHIER = "tok-cashier", SUPER = "tok-super";

function reset() {
  admin.resetStore();
  admin.authUsers.set(OWNER, { uid: "u-owner", email: "owner@example.com" });
  admin.authUsers.set(OTHER, { uid: "u-other", email: "other@example.com" });
  admin.authUsers.set(CASHIER, { uid: "u-cashier", email: "cashier@example.com" });
  admin.authUsers.set(SUPER, { uid: "u-super", email: "boss@scan2plate.com" });
  admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  admin.knownAuthEmails.set("cashier@example.com", "u-cashier");
  admin.knownAuthEmails.set("owner@example.com", "u-owner");
}

const newBusiness = (over = {}) => ({ name: "Old Monk Cafe", productId: "restaurant", city: "Darbhanga", phone: "9876543210", ...over });

test("every platform route needs a signed-in user", async () => {
  reset();
  assert.equal((await call("GET", "/api/platform/me/businesses")).status, 401);
  assert.equal((await call("POST", "/api/platform/businesses", newBusiness())).status, 401);
  assert.equal((await call("GET", "/api/platform/businesses/X/branches")).status, 401);
});

test("an owner creates a restaurant and a hotel; each is separate and awaits its own subscription", async () => {
  reset();
  const a = await call("POST", "/api/platform/businesses", newBusiness(), OWNER);
  const b = await call("POST", "/api/platform/businesses", newBusiness({ name: "Grand Stay", productId: "hotel" }), OWNER);
  assert.equal(a.status, 201); assert.equal(b.status, 201);
  assert.notEqual(a.body.business.id, b.body.business.id);
  assert.match(a.body.business.id, /^RST_OLD_MONK_CAFE_[A-Z0-9]{4}$/);

  const list = await call("GET", "/api/platform/me/businesses", null, OWNER);
  assert.equal(list.body.businesses.length, 2);
  const hotel = list.body.businesses.find(x => x.productId === "hotel");
  assert.equal(hotel.businessType, "hotel");
  assert.equal(hotel.role, "owner");
  assert.equal(hotel.subscriptionStatus, "expired", "existing gates then send the owner to renew.html");
  assert.equal(hotel.billingState, "awaiting_first_payment");
  assert.equal(hotel.branchCount, 1);

  // Existing-system compatibility: the records the dashboards and rules rely on.
  const doc = admin.store.get(`restaurants/${a.body.business.id}`);
  assert.equal(doc.adminUid, "u-owner");
  assert.equal(doc.orderMode, "table");
  assert.ok(admin.store.get(`restaurants/${a.body.business.id}/users/owner_example_com`));
  assert.equal(admin.store.get(`memberships/u-owner_${a.body.business.id}`).role, "owner");
  assert.ok(admin.store.get(`restaurants/${a.body.business.id}/tables/10`));
  assert.equal(admin.store.get(`restaurants/${b.body.business.id}`).orderMode, "room");
  assert.equal(JSON.stringify(doc).includes("owner@example.com"), false, "public document holds no e-mail");
});

test("products that are not built yet cannot be created", async () => {
  reset();
  for (const productId of ["pharmacy", "hospital", "gym", "nonsense"]) {
    const res = await call("POST", "/api/platform/businesses", newBusiness({ productId }), OWNER);
    assert.ok([400, 409].includes(res.status), productId);
  }
  assert.equal([...admin.store.keys()].some(k => k.startsWith("restaurants/")), false, "nothing was written");
});

test("business creation validates its input", async () => {
  reset();
  assert.equal((await call("POST", "/api/platform/businesses", newBusiness({ name: "x" }), OWNER)).status, 400);
  assert.equal((await call("POST", "/api/platform/businesses", newBusiness({ phone: "123" }), OWNER)).status, 400);
});

test("businesses are isolated: another account cannot see or touch them, and gets a 404", async () => {
  reset();
  const { body } = await call("POST", "/api/platform/businesses", newBusiness(), OWNER);
  const id = body.business.id;
  assert.equal((await call("GET", "/api/platform/me/businesses", null, OTHER)).body.businesses.length, 0);
  for (const [method, path, payload] of [
    ["GET", `/api/platform/businesses/${id}/branches`],
    ["POST", `/api/platform/businesses/${id}/branches`, { name: "Hacked" }],
    ["GET", `/api/platform/businesses/${id}/members`],
    ["POST", `/api/platform/businesses/${id}/members`, { email: "cashier@example.com", role: "cashier" }]
  ]) {
    assert.equal((await call(method, path, payload, OTHER)).status, 404, `${method} ${path}`);
  }
  assert.equal((await call("GET", "/api/platform/businesses/DOES_NOT_EXIST/branches", null, OWNER)).status, 404);
});

test("owner adds a branch; a branch-limited member sees only theirs", async () => {
  reset();
  const id = (await call("POST", "/api/platform/businesses", newBusiness(), OWNER)).body.business.id;
  const branch = await call("POST", `/api/platform/businesses/${id}/branches`, { name: "Station Road" }, OWNER);
  assert.equal(branch.status, 201);
  const owner = await call("GET", `/api/platform/businesses/${id}/branches`, null, OWNER);
  assert.deepEqual(owner.body.branches.map(b => b.name).sort(), ["Main", "Station Road"]);

  const add = await call("POST", `/api/platform/businesses/${id}/members`, { email: "cashier@example.com", role: "cashier", branchIds: [branch.body.branch.id] }, OWNER);
  assert.equal(add.status, 201);
  const mine = await call("GET", `/api/platform/businesses/${id}/branches`, null, CASHIER);
  assert.deepEqual(mine.body.branches.map(b => b.name), ["Station Road"]);
});

test("a cashier can see the business but cannot manage branches or members", async () => {
  reset();
  const id = (await call("POST", "/api/platform/businesses", newBusiness(), OWNER)).body.business.id;
  await call("POST", `/api/platform/businesses/${id}/members`, { email: "cashier@example.com", role: "cashier" }, OWNER);
  const list = await call("GET", "/api/platform/me/businesses", null, CASHIER);
  assert.equal(list.body.businesses[0].role, "cashier");
  assert.equal((await call("POST", `/api/platform/businesses/${id}/branches`, { name: "Nope" }, CASHIER)).status, 403);
  assert.equal((await call("GET", `/api/platform/businesses/${id}/members`, null, CASHIER)).status, 403);
  assert.equal((await call("POST", `/api/platform/businesses/${id}/members`, { email: "other@example.com", role: "staff" }, CASHIER)).status, 403);
});

test("adding a member writes the legacy staff record so existing dashboards and rules recognise them", async () => {
  reset();
  const id = (await call("POST", "/api/platform/businesses", newBusiness(), OWNER)).body.business.id;
  await call("POST", `/api/platform/businesses/${id}/members`, { email: "cashier@example.com", role: "cashier" }, OWNER);
  const legacy = admin.store.get(`restaurants/${id}/users/cashier_example_com`);
  assert.equal(legacy.uid, "u-cashier"); assert.equal(legacy.role, "cashier"); assert.equal(legacy.status, "active");
});

test("member rules: unknown account, owner role, unknown branch, duplicate owner", async () => {
  reset();
  const id = (await call("POST", "/api/platform/businesses", newBusiness(), OWNER)).body.business.id;
  const url = `/api/platform/businesses/${id}/members`;
  assert.equal((await call("POST", url, { email: "ghost@example.com", role: "staff" }, OWNER)).status, 404);
  assert.equal((await call("POST", url, { email: "cashier@example.com", role: "owner" }, OWNER)).status, 400);
  assert.equal((await call("POST", url, { email: "cashier@example.com", role: "cashier", branchIds: ["nope"] }, OWNER)).status, 400);
  assert.equal((await call("POST", url, { email: "owner@example.com", role: "manager" }, OWNER)).status, 409);
});

test("removing a member revokes access everywhere; the owner cannot be removed", async () => {
  reset();
  const id = (await call("POST", "/api/platform/businesses", newBusiness(), OWNER)).body.business.id;
  await call("POST", `/api/platform/businesses/${id}/members`, { email: "cashier@example.com", role: "cashier" }, OWNER);
  assert.equal((await call("DELETE", `/api/platform/businesses/${id}/members/u-owner`, null, OWNER)).status, 409);
  assert.equal((await call("DELETE", `/api/platform/businesses/${id}/members/u-cashier`, null, OWNER)).status, 200);
  assert.equal((await call("GET", "/api/platform/me/businesses", null, CASHIER)).body.businesses.length, 0);
  assert.equal(admin.store.get(`restaurants/${id}/users/cashier_example_com`).status, "removed");
  assert.equal((await call("GET", `/api/platform/businesses/${id}/branches`, null, CASHIER)).status, 404);
});

test("an existing business with NO memberships is still found for its owner and legacy staff", async () => {
  reset();
  admin.seed("restaurants/RST006", { restaurantName: "Legacy Cafe", businessType: "Cafe", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: "2027-01-31" });
  admin.seed("restaurants/RST006/users/cashier_example_com", { uid: "u-cashier", role: "cashier", status: "active" });
  const owner = await call("GET", "/api/platform/me/businesses", null, OWNER);
  assert.equal(owner.body.businesses[0].name, "Legacy Cafe");
  assert.equal(owner.body.businesses[0].businessType, "cafe");
  assert.equal(owner.body.businesses[0].productId, "restaurant");
  assert.equal(owner.body.businesses[0].planExpiryDate, "2027-01-31T00:00:00.000Z");
  const staff = await call("GET", "/api/platform/me/businesses", null, CASHIER);
  assert.equal(staff.body.businesses[0].role, "cashier");
});

test("backfill is super-admin only, dry-run by default, additive and idempotent", async () => {
  reset();
  admin.seed("restaurants/RST006", { restaurantName: "Legacy Cafe", adminUid: "u-owner" });
  admin.seed("restaurants/RST006/users/cashier_example_com", { uid: "u-cashier", role: "manager", email: "cashier@example.com", status: "active" });
  assert.equal((await call("POST", "/api/platform/admin/backfill-memberships", {}, OWNER)).status, 403);

  const dry = await call("POST", "/api/platform/admin/backfill-memberships", {}, SUPER);
  assert.equal(dry.body.dryRun, true); assert.equal(dry.body.wouldCreate, 2);
  assert.equal([...admin.store.keys()].some(k => k.startsWith("memberships/")), false, "dry run writes nothing");

  const real = await call("POST", "/api/platform/admin/backfill-memberships", { dryRun: false }, SUPER);
  assert.equal(real.body.wouldCreate, 2);
  assert.equal(admin.store.get("memberships/u-owner_RST006").role, "owner");
  assert.equal(admin.store.get("memberships/u-cashier_RST006").role, "manager");

  admin.store.set("memberships/u-owner_RST006", { ...admin.store.get("memberships/u-owner_RST006"), role: "admin" });
  const again = await call("POST", "/api/platform/admin/backfill-memberships", { dryRun: false }, SUPER);
  assert.equal(again.body.wouldCreate, 0, "idempotent");
  assert.equal(admin.store.get("memberships/u-owner_RST006").role, "admin", "never overwrites");
});

test("me/businesses still lists a person's businesses when the collection-group index for legacy staff records is not deployed", async () => {
  admin.resetStore();
  admin.authUsers.set("tok-idx", { uid: "u-idx", email: "idx@example.com" });
  admin.seed("restaurants/RST_IDX_1", { restaurantName: "Index Cafe", businessType: "restaurant", status: "active", subscriptionStatus: "active", adminUid: "u-idx" });
  admin.seed("memberships/u-idx_RST_IDX_1", { uid: "u-idx", businessId: "RST_IDX_1", role: "owner", status: "active" });
  admin.failures.collectionGroup = true;
  try {
    const r = await fetch(`${BASE}/api/platform/me/businesses`, { headers: { Authorization: "Bearer tok-idx" } });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).businesses.map(b => b.id), ["RST_IDX_1"]);
  } finally { admin.failures.collectionGroup = false; }
});
