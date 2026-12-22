import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// Boot the REAL backend with firebase-admin stubbed, as backend-subscriptions does.
process.env.PORT = testPort(5200, 300);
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

const post = (path, body) => fetch(`${BASE}${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
}).then(async r => ({ status: r.status, body: await r.json() }));

function reset() {
  admin.resetStore();
  admin.seed("restaurants/R1", { restaurantName: "One" });
  admin.seed("restaurants/R2", { restaurantName: "Two" });
  admin.seed("orders/doc-old", { restaurantId: "R1", orderId: "ORD100", tableNo: "03", status: "pending", paymentStatus: "unpaid", customerPhone: "+919876543210", customerName: "Asha", grandTotal: 100, items: [{ name: "Tea", qty: 1 }], createdAt: { seconds: 100 } });
  admin.seed("orders/doc-new", { restaurantId: "R1", orderId: "ORD101", tableNo: "3", status: "preparing", paymentStatus: "unpaid", customerPhone: "9876543210", customerName: "Asha", grandTotal: 250, createdAt: { seconds: 200 } });
  admin.seed("orders/doc-paid", { restaurantId: "R1", orderId: "ORD102", tableNo: "04", status: "completed", paymentStatus: "paid", customerPhone: "9000000001", createdAt: { seconds: 300 } });
  admin.seed("orders/doc-other", { restaurantId: "R2", orderId: "ORD900", tableNo: "03", status: "pending", paymentStatus: "unpaid", customerPhone: "9111111111", createdAt: { seconds: 400 } });
}

test("lookup by Order ID returns only the document id and restaurant", async () => {
  reset();
  const { status, body } = await post("/api/public/orders/lookup", { query: "ORD100" });
  assert.equal(status, 200);
  assert.deepEqual(body, { success: true, found: true, id: "doc-old", restaurantId: "R1" });
});

test("lookup by phone matches any stored format and returns the newest order", async () => {
  reset();
  for (const q of ["9876543210", "+91 98765 43210", "919876543210"]) {
    const { body } = await post("/api/public/orders/lookup", { query: q });
    assert.equal(body.found, true, q);
    assert.equal(body.id, "doc-new", `newest order for ${q}`);
  }
});

test("lookup misses cleanly, rejects empty and too-short phone input", async () => {
  reset();
  assert.equal((await post("/api/public/orders/lookup", { query: "ORD404" })).body.found, false);
  assert.equal((await post("/api/public/orders/lookup", { query: "12345" })).body.found, false);
  assert.equal((await post("/api/public/orders/lookup", { query: "  " })).status, 400);
});

test("table lookup returns the open order for that table without the customer's name or phone", async () => {
  reset();
  const { status, body } = await post("/api/public/restaurants/R1/table-order", { tableNo: "03" });
  assert.equal(status, 200);
  assert.equal(body.order.id, "doc-new", "newest open order on table 03 (3 and 03 are the same table)");
  assert.equal(body.order.grandTotal, 250);
  assert.equal("customerPhone" in body.order, false);
  assert.equal("customerName" in body.order, false);
  assert.doesNotMatch(JSON.stringify(body), /9876543210|Asha/);
  assert.equal(body.order.phoneOnFile, true);
  assert.equal(body.order.phoneMatches, false, "no phone submitted");
});

test("table lookup says whether the submitted phone matches, in any format", async () => {
  reset();
  const same = await post("/api/public/restaurants/R1/table-order", { tableNo: "03", phone: "+91 98765-43210" });
  assert.equal(same.body.order.phoneMatches, true);
  const different = await post("/api/public/restaurants/R1/table-order", { tableNo: "03", phone: "9000000009" });
  assert.equal(different.body.order.phoneMatches, false);
});

test("table lookup ignores paid orders and other restaurants' orders", async () => {
  reset();
  assert.equal((await post("/api/public/restaurants/R1/table-order", { tableNo: "04" })).body.order, null, "paid order is not open");
  const other = await post("/api/public/restaurants/R2/table-order", { tableNo: "03" });
  assert.equal(other.body.order.id, "doc-other");
  assert.equal((await post("/api/public/restaurants/R2/table-order", { orderId: "ORD100" })).body.order, null, "cannot reach R1's order through R2");
});

test("table lookup by public order id finds it by id or orderId", async () => {
  reset();
  assert.equal((await post("/api/public/restaurants/R1/table-order", { orderId: "ORD101" })).body.order.id, "doc-new");
  assert.equal((await post("/api/public/restaurants/R1/table-order", { orderId: "doc-old" })).body.order.id, "doc-old");
});

test("table lookup 404s for an unknown restaurant and never returns an order without a table or id", async () => {
  reset();
  assert.equal((await post("/api/public/restaurants/NOPE/table-order", { tableNo: "03" })).status, 404);
  assert.equal((await post("/api/public/restaurants/R1/table-order", {})).body.order, null);
});

test("the public lookup routes are rate limited", async () => {
  reset();
  let limited = 0;
  for (let i = 0; i < 70; i++) {
    const { status } = await post("/api/public/orders/lookup", { query: "ORD100" });
    if (status === 429) limited++;
  }
  assert.ok(limited > 0, "a burst of 70 requests must hit the limiter");
});
