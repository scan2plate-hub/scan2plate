import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(9700, 250);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
const call = (method, path, body, token, raw) => fetch(`${BASE}${path}`, {
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(raw?.headers || {}) },
  body: raw ? raw.body : body ? JSON.stringify(body) : undefined
}).then(async r => { const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { status: r.status, body: b, headers: r.headers }; });

const SUPER = "t-super", OWNER = "t-owner", OTHER = "t-other", MAIL = "t-mail", UNVERIFIED = "t-unverified";
const settings = { sac: "998314", rate: 18, prefix: "S2P", confirm: true };
function reset({ confirmed = true } = {}) {
  admin.resetStore();
  admin.authUsers.set(SUPER, { uid: "u-super", email: "s@example.com" });
  admin.authUsers.set(OWNER, { uid: "u-owner", email: "owner@example.com", email_verified: true });
  admin.authUsers.set(OTHER, { uid: "u-other", email: "other@example.com", email_verified: true });
  admin.authUsers.set(MAIL, { uid: "u-mail", email: "cafe@example.com", email_verified: true });
  admin.authUsers.set(UNVERIFIED, { uid: "u-fake", email: "cafe@example.com", email_verified: false });
  admin.seed("superAdmins/u-super", { status: "active" });
  admin.seed("restaurants/RST_A", { restaurantName: "Alpha Cafe", businessType: "restaurant", adminUid: "u-owner", ownerEmail: "owner@example.com", subscriptionStatus: "active", address: "1 MG Road", city: "Patna" });
  admin.seed("restaurants/RST_K", { restaurantName: "Karnataka Foods", businessType: "restaurant", adminUid: "u-other", billingDetails: { legalName: "Karnataka Foods Pvt Ltd", gstin: "29AABCU9603R1ZX", state: "Karnataka", address: "Bengaluru" } });
  if (confirmed) admin.seed("platformSettings/invoice", { sac: "998314", rate: 18, prefix: "S2P", confirmed: true, version: 1 });
}
const webhook = (paymentId, businessSub = "sub_A", amount = 49900, eventId = `evt_${paymentId}`) => {
  const body = JSON.stringify({ event: "subscription.charged", id: eventId, payload: { subscription: { entity: { id: businessSub, current_start: 1_780_000_000, current_end: 1_782_600_000 } }, payment: { entity: { id: paymentId, amount, subscription_id: businessSub, email: "x@example.com" } } } });
  const sig = crypto.createHmac("sha256", "whsec_stub").update(body).digest("hex");
  return call("POST", "/api/webhooks/razorpay", null, null, { body, headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": eventId } });
};
const seedSub = (id = "SUB_A", rzp = "sub_A", businessId = "RST_A") => admin.seed(`subscriptions/${id}`, { razorpaySubscriptionId: rzp, businessId, status: "active", billingCycle: "monthly", planId: "scan2plate-complete" });
const invoices = () => [...admin.store.entries?.() ?? []].filter(([k]) => k.startsWith("subscriptionInvoices/")).map(([, v]) => v);

test("a recurring payment becomes ONE invoice, numbered, with GST carved out of the inclusive 499", async () => {
  reset(); seedSub();
  assert.equal((await webhook("pay_1")).status, 200);
  const r = await call("GET", "/api/invoices/pay_1", null, OWNER);
  assert.equal(r.status, 200);
  const i = r.body.invoice;
  assert.match(i.number, /^S2P\/\d{4}-\d{2}\/00001$/);
  assert.equal(i.totalPaise, 49900); assert.equal(i.taxablePaise + i.taxPaise, 49900);
  assert.equal(i.taxablePaise, 42288); assert.equal(i.taxPaise, 7612);
  assert.equal(i.intraState, true); assert.equal(i.cgstPaise, 3806); assert.equal(i.sgstPaise, 3806); assert.equal(i.igstPaise, 0);
  assert.equal(i.supplier.gstin, "10ABVCS4198Q1ZC"); assert.equal(i.sac, "998314"); assert.equal(i.ratePercent, 18);
  assert.equal(i.totalInWords, "Four Hundred Ninety-Nine Rupees Only"); assert.equal(i.recipient.name, "Alpha Cafe");
});

test("a replayed webhook, and a second event for the same payment, never make a second invoice or burn a number", async () => {
  reset(); seedSub();
  await webhook("pay_1"); await webhook("pay_1");                       // same event id: duplicate
  await webhook("pay_1", "sub_A", 49900, "evt_other");                  // different event, same payment
  await webhook("pay_2");
  const list = (await call("GET", "/api/invoices/mine", null, OWNER)).body.invoices.map(i => i.number).sort();
  assert.equal(list.length, 2);
  assert.match(list[0], /00001$/); assert.match(list[1], /00002$/, "no gap in the numbers");
});

test("a customer in another state gets IGST, not CGST + SGST; a GSTIN is carried onto the invoice", async () => {
  reset(); seedSub("SUB_K", "sub_K", "RST_K");
  await webhook("pay_k", "sub_K");
  const i = (await call("GET", "/api/invoices/pay_k", null, OTHER)).body.invoice;
  assert.equal(i.intraState, false); assert.equal(i.igstPaise, 7612); assert.equal(i.cgstPaise + i.sgstPaise, 0);
  assert.equal(i.placeOfSupply.name, "Karnataka"); assert.equal(i.recipient.gstin, "29AABCU9603R1ZX"); assert.equal(i.recipient.name, "Karnataka Foods Pvt Ltd");
});

test("until the owner has confirmed the invoice settings NOTHING is issued, nothing is lost, and issuing later catches up in order", async () => {
  reset({ confirmed: false }); seedSub();
  assert.equal((await webhook("pay_1")).status, 200);
  assert.equal((await webhook("pay_2")).status, 200);
  assert.equal((await call("GET", "/api/invoices/pay_1", null, OWNER)).status, 404);
  assert.equal((await call("GET", "/api/superadmin/invoices/settings", null, SUPER)).body.pendingCount, 2);
  assert.equal((await call("POST", "/api/superadmin/invoices/issue-pending", {}, SUPER)).status, 409, "refused until settings are confirmed");
  assert.equal((await call("POST", "/api/superadmin/invoices/settings", { ...settings, confirm: false }, SUPER)).status, 400, "must tick the accountant box");
  assert.equal((await call("POST", "/api/superadmin/invoices/settings", { ...settings, sac: "x" }, SUPER)).status, 400);
  assert.equal((await call("POST", "/api/superadmin/invoices/settings", settings, SUPER)).status, 200);
  const r = await call("POST", "/api/superadmin/invoices/issue-pending", {}, SUPER);
  assert.equal(r.body.issued, 2); assert.equal(r.body.stillPending, 0);
  assert.equal((await call("POST", "/api/superadmin/invoices/issue-pending", {}, SUPER)).body.issued, 0, "running it again issues nothing");
  assert.equal((await call("GET", "/api/invoices/pay_1", null, OWNER)).status, 200);
});

test("the website signup payment is invoiced once, even if verify-payment is called twice", async () => {
  reset();
  admin.seed("subscriptionSignups/SG1", { restaurantName: "New Cafe", ownerName: "N", phone: "9999999999", email: "cafe@example.com", city: "Patna", amount: 49900, billingCycle: "monthly", razorpayOrderId: "order_1", status: "pending_payment" });
  const sig = crypto.createHmac("sha256", "secret_stub").update("order_1|pay_s1").digest("hex");
  const body = { razorpay_order_id: "order_1", razorpay_payment_id: "pay_s1", razorpay_signature: sig };
  assert.equal((await call("POST", "/api/subscriptions/verify-payment", body)).status, 200);
  assert.equal((await call("POST", "/api/subscriptions/verify-payment", body)).body.alreadyProcessed, true);
  const mine = (await call("GET", "/api/invoices/mine", null, MAIL)).body.invoices;
  assert.equal(mine.length, 1); assert.equal(mine[0].recipient.name, "New Cafe"); assert.equal(mine[0].totalPaise, 49900);
  assert.equal(mine[0].placeOfSupply.basis, "supplier's state (no recipient address on record)");
});

test("who may read an invoice: the owner; a VERIFIED matching e-mail; nobody else, and a stranger just sees 404", async () => {
  reset(); seedSub();
  admin.seed("subscriptionSignups/SG1", { restaurantName: "New Cafe", phone: "9999999999", email: "cafe@example.com", city: "Patna", amount: 49900, razorpayOrderId: "order_1", status: "pending_payment" });
  await webhook("pay_1");
  const sig = crypto.createHmac("sha256", "secret_stub").update("order_1|pay_s1").digest("hex");
  await call("POST", "/api/subscriptions/verify-payment", { razorpay_order_id: "order_1", razorpay_payment_id: "pay_s1", razorpay_signature: sig });
  assert.equal((await call("GET", "/api/invoices/pay_1", null, OWNER)).status, 200);
  assert.equal((await call("GET", "/api/invoices/pay_1", null, OTHER)).status, 404);
  assert.equal((await call("GET", "/api/invoices/pay_1")).status, 401);
  assert.equal((await call("GET", "/api/invoices/pay_s1", null, MAIL)).status, 200, "verified e-mail matches the signup");
  assert.equal((await call("GET", "/api/invoices/pay_s1", null, UNVERIFIED)).status, 404, "an unverified e-mail proves nothing");
  assert.equal((await call("GET", "/api/invoices/mine", null, UNVERIFIED)).body.invoices.length, 0);
  assert.equal((await call("GET", "/api/invoices/mine", null, OTHER)).body.invoices.length, 0);
  assert.equal((await call("GET", "/api/invoices/nope", null, OWNER)).status, 404);
});

test("billing details: owner only, validated, saved, audited, and used on the next invoice", async () => {
  reset(); seedSub();
  const url = "/api/invoices/business/RST_A/billing-details";
  assert.equal((await call("POST", url, { gstin: "bad" }, OWNER)).status, 400);
  assert.equal((await call("POST", url, { legalName: "X Ltd", gstin: "29AABCU9603R1ZX", state: "Bihar" }, OWNER)).status, 400, "GSTIN state must match");
  assert.equal((await call("POST", url, { legalName: "Alpha Cafe LLP", gstin: "10AABCU9603R1ZX", state: "Bihar" }, OTHER)).status, 404, "not a member");
  assert.equal((await call("POST", url, { legalName: "Alpha Cafe LLP", gstin: "10aabcu9603r1zx", state: "Bihar", address: "1 MG Road" }, OWNER)).status, 200);
  assert.equal((await call("GET", url, null, OWNER)).body.billingDetails.gstin, "10AABCU9603R1ZX");
  assert.ok([...admin.store.keys()].some(k => k.startsWith("auditLogs/")), "audit entry written");
  await webhook("pay_1");
  const i = (await call("GET", "/api/invoices/pay_1", null, OWNER)).body.invoice;
  assert.equal(i.recipient.name, "Alpha Cafe LLP"); assert.equal(i.recipient.gstin, "10AABCU9603R1ZX");
  // an issued invoice is a record: changing details later does not rewrite it
  await call("POST", url, { legalName: "Renamed Co" }, OWNER);
  assert.equal((await call("GET", "/api/invoices/pay_1", null, OWNER)).body.invoice.recipient.name, "Alpha Cafe LLP");
});

test("super admin: book of invoices, date filter and a CSV that cannot inject formulas", async () => {
  reset(); seedSub();
  admin.seed("restaurants/RST_A", { restaurantName: "=HYPERLINK(\"http://x\")", businessType: "restaurant", adminUid: "u-owner" });
  await webhook("pay_1"); await webhook("pay_2");
  const all = await call("GET", "/api/superadmin/invoices", null, SUPER);
  assert.equal(all.body.invoices.length, 2); assert.match(all.body.invoices[0].number, /00001$/);
  assert.equal((await call("GET", "/api/superadmin/invoices?from=2999-01-01", null, SUPER)).body.invoices.length, 0);
  assert.equal((await call("GET", "/api/superadmin/invoices?from=bad", null, SUPER)).status, 400);
  const csv = await call("GET", "/api/superadmin/invoices?format=csv", null, SUPER);
  assert.match(csv.headers.get("content-type"), /text\/csv/);
  assert.match(csv.body, /^Invoice no,Date,/); assert.match(csv.body, /422\.88,38\.06,38\.06,0\.00,499\.00/);
  assert.ok(!/(^|,)=HYPERLINK/.test(csv.body), "a leading = is neutralised");
});

test("the invoice prefix cannot change once invoices exist; ordinary users cannot touch settings or the book", async () => {
  reset(); seedSub(); await webhook("pay_1");
  assert.equal((await call("POST", "/api/superadmin/invoices/settings", { ...settings, prefix: "NEW" }, SUPER)).status, 409);
  assert.equal((await call("POST", "/api/superadmin/invoices/settings", { ...settings, rate: 18 }, SUPER)).status, 200, "same prefix is fine");
  for (const [m, p] of [["GET", "/settings"], ["POST", "/settings"], ["POST", "/issue-pending"], ["GET", ""]]) {
    assert.equal((await call(m, `/api/superadmin/invoices${p}`, m === "POST" ? {} : undefined)).status, 401);
    assert.equal((await call(m, `/api/superadmin/invoices${p}`, m === "POST" ? {} : undefined, OWNER)).status, 403);
  }
});

test("a charge that matches no business is kept in the queue, not invoiced to an anonymous customer, and uses no number", async () => {
  reset(); seedSub();
  assert.equal((await webhook("pay_x", "sub_unknown")).status, 200);
  assert.equal([...admin.store.keys()].filter(k => k.startsWith("subscriptionInvoices/")).length, 0);
  assert.equal(admin.store.get("invoiceQueue/pay_x").status, "pending");
  await webhook("pay_1");
  assert.match((await call("GET", "/api/invoices/pay_1", null, OWNER)).body.invoice.number, /00001$/, "the unmatched payment did not consume number 1");
  const r = await call("POST", "/api/superadmin/invoices/issue-pending", {}, SUPER);
  assert.equal(r.body.stillPending, 1);
});
