// The website's one-time Razorpay Standard Checkout: create order, then verify the signature on the server.
// Razorpay itself is a stub; the signature maths and the server's decisions are the real code.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(13300, 100);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
const rz = await import("./stubs/razorpay-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
const call = (path, body) => fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, text: await r.text() })).then(r => ({ ...r, body: JSON.parse(r.text) }));
const FORM = { restaurantName: "Test Cafe", ownerName: "Test Owner", phone: "9876543210", email: "cafe@example.com", city: "Patna" };
const sign = (order, pay, secret = "secret_stub") => crypto.createHmac("sha256", secret).update(`${order}|${pay}`).digest("hex");
const signups = () => admin.readAll("subscriptionSignups");
const reset = () => { admin.resetStore(); rz.resetCalls(); };

test("create order: the amount is set by the server (never the browser), the receipt links the signup, only the public key id is returned", async () => {
  reset();
  const r = await call("/api/subscriptions/create-order", { ...FORM, amount: 1, planId: "scan2plate-complete", billingCycle: "monthly" });
  assert.equal(r.status, 200); assert.equal(r.body.success, true);
  assert.deepEqual([r.body.currency, r.body.publicKeyId, typeof r.body.razorpayOrderId], ["INR", "rzp_test_stub", "string"]);
  assert.ok(r.body.amount >= 100, "at least 100 paise"); assert.notEqual(r.body.amount, 1, "a client-sent amount is ignored");
  assert.equal(rz.calls.orders[0].amount, r.body.amount); assert.ok(rz.calls.orders[0].receipt);
  assert.equal(r.text.includes("secret_stub"), false, "the secret never leaves the server");
  assert.equal(signups().length, 1); assert.equal(signups()[0].data.status, "pending_payment");
});

test("create order: bad input is a 400, an unknown plan is a 400, nothing reaches Razorpay", async () => {
  reset();
  assert.equal((await call("/api/subscriptions/create-order", { ...FORM, phone: "12" })).status, 400);
  assert.equal((await call("/api/subscriptions/create-order", { ...FORM, email: "" })).status, 400);
  assert.equal((await call("/api/subscriptions/create-order", { ...FORM, planId: "no-such-plan" })).status, 400);
  assert.equal(rz.calls.orders.length, 0); assert.equal(signups().length, 0);
});

test("create order: Razorpay rejecting the server's keys is a 401 with a plain message; any other Razorpay failure is a 500", async () => {
  reset();
  rz.failure.orders = Object.assign(new Error("Authentication failed"), { statusCode: 401 });
  const auth = await call("/api/subscriptions/create-order", FORM);
  assert.equal(auth.status, 401); assert.equal(auth.body.success, false); assert.equal(auth.text.includes("rzp_"), false);
  rz.failure.orders = Object.assign(new Error("gateway down"), { statusCode: 502 });
  assert.equal((await call("/api/subscriptions/create-order", FORM)).status, 500);
  assert.equal(signups().length, 0, "no signup is kept when the order could not be made");
});

test("verify payment: missing fields 400; a wrong signature is 400 and never marks it paid; a right one marks it paid once", async () => {
  reset();
  const order = (await call("/api/subscriptions/create-order", FORM)).body.razorpayOrderId, id = signups()[0].id;
  for (const body of [{}, { razorpay_order_id: order }, { razorpay_order_id: order, razorpay_payment_id: "pay_1" }]) assert.equal((await call("/api/subscriptions/verify-payment", body)).status, 400);
  const forged = await call("/api/subscriptions/verify-payment", { razorpay_order_id: order, razorpay_payment_id: "pay_1", razorpay_signature: sign(order, "pay_1", "wrong-secret") });
  assert.equal(forged.status, 400); assert.equal(forged.body.success, false);
  const after = admin.store.get(`subscriptionSignups/${id}`); assert.notEqual(after.status, "paid"); assert.equal(after.signatureVerified, false);
  assert.equal((await call("/api/subscriptions/verify-payment", { razorpay_order_id: "order_unknown", razorpay_payment_id: "pay_1", razorpay_signature: sign("order_unknown", "pay_1") })).status, 404);
  const good = await call("/api/subscriptions/verify-payment", { razorpay_order_id: order, razorpay_payment_id: "pay_1", razorpay_signature: sign(order, "pay_1") });
  assert.equal(good.status, 200); assert.equal(good.body.success, true);
  const paid = admin.store.get(`subscriptionSignups/${id}`); assert.deepEqual([paid.status, paid.signatureVerified, paid.razorpayPaymentId], ["paid", true, "pay_1"]);
  assert.equal((await call("/api/subscriptions/verify-payment", { razorpay_order_id: order, razorpay_payment_id: "pay_1", razorpay_signature: sign(order, "pay_1") })).body.alreadyProcessed, true, "a repeat is harmless");
});
