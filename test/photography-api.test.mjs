import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7500, 250);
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

const B = "RST_PHOT_AAAA", API = `/api/photography/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", WAITER = "t-waiter", OTHER = "t-other";
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "Lens Studio", businessType: "photography", productId: "photography", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), gstNumber: "10ABVCS4198Q1ZC", ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER) => call("POST", API + path, body, token);
const get = path => admin.store.get(`restaurants/${B}/${path}`);
const locks = () => admin.readAll(`restaurants/${B}/photo_locks`);
async function setup() {
  const gold = (await post("/packages", { name: "Gold", price: 59000, gstPercent: 18 })).body.id;
  const basic = (await post("/packages", { name: "Basic", price: 11800, gstPercent: 18 })).body.id;
  const arjun = (await post("/team", { name: "Arjun" })).body.id;
  const meera = (await post("/team", { name: "Meera" })).body.id;
  return { gold, basic, arjun, meera };
}
const DAY = 40;
const book = (x, over = {}, t = CASHIER) => post("/bookings", { clientName: "Neha Rao", phone: "9876543210", eventType: "wedding", eventDate: ist(DAY), packageId: x.gold, photographerIds: [x.arjun], ...over }, t);
const pay = (id, amount, t = CASHIER, mode = "upi") => post(`/bookings/${id}/payments`, { amount, payment: { mode } }, t);

test("every photography route needs a signed-in user", async () => {
  reset();
  for (const p of ["/packages", "/team", "/bookings", "/bookings/x/confirm", "/bookings/x/reschedule", "/bookings/x/payments", "/bookings/x/status", "/bookings/x/cancel", "/bookings/x/invoice"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiter 403; cashier cannot manage packages, team or cancel; locked 402", async () => {
  reset();
  assert.equal((await post("/packages", { name: "Gold", price: 5 }, OTHER)).status, 404);
  assert.equal((await post("/bookings", {}, WAITER)).status, 403);
  assert.equal((await post("/packages", { name: "Gold", price: 5 }, CASHIER)).status, 403);
  assert.equal((await post("/team", { name: "Arjun" }, CASHIER)).status, 403);
  assert.equal((await post("/bookings/x/cancel", { reason: "xyz" }, CASHIER)).status, 403);
  reset({ businessType: "gym" });
  assert.equal((await post("/packages", { name: "Gold", price: 5 })).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await post("/packages", { name: "Gold", price: 5 })).status, 402);
});

test("packages and team: validate, create, update; sold prices are not changed by an edit", async () => {
  reset();
  assert.equal((await post("/packages", { name: "", price: 5 })).status, 400);
  assert.equal((await post("/team", { name: "A" })).status, 400);
  const x = await setup();
  const b = (await book(x)).body;
  assert.equal((await post("/packages", { id: x.gold, name: "Gold", price: 1, gstPercent: 18 })).status, 200);
  assert.equal(get(`photo_bookings/${b.id}`).total, 59000);
  assert.equal((await post("/packages", { id: "ghost", name: "Gold", price: 5 })).status, 404);
  assert.equal((await post("/team", { id: "ghost", name: "Arjun" })).status, 404);
});

test("a booking prices from the package, ignores client prices, and rejects bad input", async () => {
  reset();
  const x = await setup();
  const r = await book(x, { total: 1, price: 1, paid: 99999, status: "delivered" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const b = get(`photo_bookings/${r.body.id}`);
  assert.equal(b.total, 59000); assert.equal(b.totals.taxable, 50000); assert.equal(b.totals.cgst, 4500);
  assert.equal(b.paid, 0); assert.equal(b.status, "enquiry"); assert.deepEqual(b.photographerNames, ["Arjun"]);
  assert.equal((await book(x, { discountPercent: 20 })).status, 403, "cashier cap");
  const off = await book(x, { discountPercent: 20 }, OWNER);
  assert.equal(off.status, 201); assert.equal(off.body.total, 47200);
  assert.equal((await book(x, { eventDate: ist(-1) })).status, 400, "past");
  assert.equal((await book(x, { packageId: "ghost" })).status, 400);
  assert.equal((await book(x, { photographerIds: ["ghost"] })).status, 400);
  assert.equal((await book(x, { phone: "12" })).status, 400);
  assert.equal((await book(x, { discountPercent: 101 }, OWNER)).status, 400);
  await post("/packages", { id: x.basic, name: "Basic", price: 11800, active: false });
  assert.equal((await book(x, { packageId: x.basic })).status, 400, "switched-off package");
});

test("editing: an enquiry can change everything; a confirmed booking keeps package, discount, team and date; never below what is paid", async () => {
  reset();
  const x = await setup();
  const id = (await book(x)).body.id;
  assert.equal((await book(x, { id, packageId: x.basic, venue: "Grand Hotel" })).status, 200);
  assert.equal(get(`photo_bookings/${id}`).total, 11800); assert.equal(get(`photo_bookings/${id}`).venue, "Grand Hotel");
  assert.equal((await pay(id, 5000)).status, 201);
  assert.equal((await post("/bookings", { id, clientName: "Neha Rao", phone: "9876543210", eventType: "wedding", eventDate: ist(DAY), packageId: x.basic, photographerIds: [x.arjun], discountPercent: 70 }, OWNER)).status, 409, "total would fall below paid");
  assert.equal((await post(`/bookings/${id}/confirm`, {}, CASHIER)).status, 200);
  assert.equal((await book(x, { id, packageId: x.gold })).status, 409, "package fixed after confirm");
  assert.equal((await book(x, { id, packageId: x.basic, eventDate: ist(DAY + 1) })).status, 409, "date moves only by reschedule");
  assert.equal((await book(x, { id, packageId: x.basic, photographerIds: [x.meera] })).status, 409);
  assert.equal((await book(x, { id, packageId: x.basic, venue: "Beach resort", startTime: "09:30" })).status, 200);
  assert.equal(get(`photo_bookings/${id}`).venue, "Beach resort");
  assert.equal((await book(x, { id: "ghost" })).status, 404);
});

test("confirming reserves the photographers; a second booking on the same day is refused; managers may confirm without an advance", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id, b = (await book(x, { clientName: "Other Client", phone: "9811122233" })).body.id;
  assert.equal((await post(`/bookings/${a}/confirm`, {}, CASHIER)).status, 409, "needs an advance");
  assert.equal((await pay(a, 10000)).status, 201);
  assert.equal((await post(`/bookings/${a}/confirm`, {}, CASHIER)).status, 200);
  assert.equal(get(`photo_bookings/${a}`).status, "confirmed");
  assert.equal(locks().length, 1);
  const clash = await post(`/bookings/${b}/confirm`, {}, OWNER);
  assert.equal(clash.status, 409); assert.match(clash.body.error, /Arjun is already booked on/);
  assert.equal(get(`photo_bookings/${b}`).status, "enquiry", "a refused confirm changes nothing");
  assert.equal((await post(`/bookings/${a}/confirm`, {}, OWNER)).status, 409, "already confirmed");
  await post("/bookings", { id: b, clientName: "Other Client", phone: "9811122233", eventType: "wedding", eventDate: ist(DAY), packageId: x.gold, photographerIds: [x.meera] }, OWNER);
  assert.equal((await post(`/bookings/${b}/confirm`, {}, OWNER)).status, 200, "a different photographer is free that day");
  const none = (await book(x, { photographerIds: [], clientName: "No Team", phone: "9000000002" })).body.id;
  assert.equal((await post(`/bookings/${none}/confirm`, {}, OWNER)).status, 409);
  assert.equal((await post("/bookings/ghost/confirm", {}, OWNER)).status, 404);
});

test("reschedule re-checks every photographer, moves the locks, and refuses clashes and past dates", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id, b = (await book(x, { eventDate: ist(DAY + 5), clientName: "Second", phone: "9811122233" })).body.id;
  await pay(a, 1000); await pay(b, 1000);
  await post(`/bookings/${a}/confirm`, {}, CASHIER); await post(`/bookings/${b}/confirm`, {}, CASHIER);
  assert.equal(locks().length, 2);
  const clash = await post(`/bookings/${a}/reschedule`, { eventDate: ist(DAY + 5) }, CASHIER);
  assert.equal(clash.status, 409); assert.match(clash.body.error, /Arjun/);
  assert.equal(get(`photo_bookings/${a}`).eventDate, ist(DAY));
  assert.equal((await post(`/bookings/${a}/reschedule`, { eventDate: ist(DAY + 9) }, CASHIER)).status, 200);
  assert.deepEqual(locks().map(l => l.id).sort(), [`${x.arjun}_${ist(DAY + 5)}`, `${x.arjun}_${ist(DAY + 9)}`].sort(), "old day released, new day held");
  assert.equal(get(`photo_bookings/${a}`).rescheduledFrom, ist(DAY));
  assert.equal((await post(`/bookings/${b}/reschedule`, { eventDate: ist(DAY) }, CASHIER)).status, 200, "the freed day can be reused");
  assert.equal((await post(`/bookings/${a}/reschedule`, { eventDate: ist(DAY + 9) }, CASHIER)).status, 409, "same date");
  assert.equal((await post(`/bookings/${a}/reschedule`, { eventDate: ist(-2) }, CASHIER)).status, 400);
  assert.equal((await post(`/bookings/${a}/reschedule`, { eventDate: "nope" }, CASHIER)).status, 400);
  const e = (await book(x, { clientName: "Third", phone: "9000000003" })).body.id;
  assert.equal((await post(`/bookings/${e}/reschedule`, { eventDate: ist(DAY + 20) }, CASHIER)).status, 200, "an enquiry holds no lock");
  assert.equal(locks().length, 2);
});

test("payments: advance, instalment, final; receipt numbers; never above the balance; not on cancelled bookings", async () => {
  reset();
  const x = await setup();
  const id = (await book(x, { packageId: x.basic })).body.id;     // 11,800
  const r1 = await pay(id, 5000);
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.match(r1.body.receipt.receiptNo, /^PR\/20\d\d-\d\d\/00001$/);
  assert.equal(r1.body.receipt.balanceAfter, 6800);
  assert.equal(get(`photo_bookings/${id}`).paid, 5000);
  const over = await pay(id, 7000);
  assert.equal(over.status, 409); assert.match(over.body.error, /balance of ₹6800\.00/);
  assert.equal(get(`photo_bookings/${id}`).paid, 5000);
  assert.equal((await pay(id, 6800)).body.receipt.receiptNo.endsWith("/00002"), true);
  assert.equal((await pay(id, 1)).status, 409, "fully paid");
  assert.equal((await pay(id, 0)).status, 400); assert.equal((await pay(id, 1.234)).status, 400);
  assert.equal((await post(`/bookings/${id}/payments`, { amount: 1, payment: { mode: "credit" } })).status, 400);
  assert.equal((await pay("ghost", 5)).status, 404);
  const c = (await book(x, { clientName: "Cx", phone: "9000000004" })).body.id;
  await pay(c, 100); await post(`/bookings/${c}/cancel`, { reason: "client left" }, OWNER);
  assert.equal((await pay(c, 100)).status, 409, "cancelled");
});

test("progress: shot needs the event day, delivered needs the balance paid unless a manager overrides with a reason", async () => {
  reset();
  const x = await setup();
  const id = (await book(x, { packageId: x.basic })).body.id;
  assert.equal((await post(`/bookings/${id}/status`, { status: "shot" })).status, 409, "enquiry cannot be shot");
  await pay(id, 1000); await post(`/bookings/${id}/confirm`, {}, CASHIER);
  assert.equal((await post(`/bookings/${id}/status`, { status: "shot" }, CASHIER)).status, 409, "future event");
  admin.store.get(`restaurants/${B}/photo_bookings/${id}`).eventDate = ist(-1);
  assert.equal((await post(`/bookings/${id}/status`, { status: "delivered" }, CASHIER)).status, 409, "must be shot first");
  assert.equal((await post(`/bookings/${id}/status`, { status: "shot" }, CASHIER)).status, 200);
  const blocked = await post(`/bookings/${id}/status`, { status: "delivered" }, CASHIER);
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /10800\.00/);
  assert.equal((await post(`/bookings/${id}/status`, { status: "delivered" }, OWNER)).status, 400, "override needs a reason");
  assert.equal((await post(`/bookings/${id}/status`, { status: "delivered", reason: "client is a known partner" }, OWNER)).status, 200);
  assert.equal(get(`photo_bookings/${id}`).deliveredWithBalance, 10800);
  assert.equal((await post(`/bookings/${id}/status`, { status: "shot" })).status, 409, "delivered is final");
  assert.equal((await post(`/bookings/${id}/status`, { status: "enquiry" })).status, 400, "only shot or delivered can be requested");
  assert.equal((await pay(id, 10800)).status, 201, "the balance can still be collected after delivery");
});

test("cancel needs a reason, releases the photographers, records the refund due, and is refused after an invoice", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id, b = (await book(x, { clientName: "Second", phone: "9811122233" })).body.id;
  await pay(a, 20000); await post(`/bookings/${a}/confirm`, {}, CASHIER);
  assert.equal((await post(`/bookings/${a}/cancel`, { reason: "" }, OWNER)).status, 400);
  assert.equal((await post(`/bookings/${a}/cancel`, { reason: "client postponed" }, OWNER)).status, 200);
  assert.equal(locks().length, 0);
  assert.equal(get(`photo_bookings/${a}`).refundDue, 20000);
  assert.equal((await post(`/bookings/${a}/cancel`, { reason: "again" }, OWNER)).status, 409);
  await pay(b, 100); await post(`/bookings/${b}/confirm`, {}, CASHIER);
  assert.equal((await post(`/bookings/${b}/confirm`, {}, OWNER)).status, 409);
  await post(`/bookings/${b}/invoice`, {}, CASHIER);
  assert.equal((await post(`/bookings/${b}/cancel`, { reason: "oops" }, OWNER)).status, 409, "invoiced");
});

test("the GST invoice is issued once, numbered, only from confirmation on; asking again returns the same number", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id, b = (await book(x, { clientName: "Second", phone: "9811122233", photographerIds: [x.meera] })).body.id;
  assert.equal((await post(`/bookings/${a}/invoice`, {}, CASHIER)).status, 409, "enquiry");
  await post(`/bookings/${a}/confirm`, {}, OWNER); await post(`/bookings/${b}/confirm`, {}, OWNER);
  const i1 = await post(`/bookings/${a}/invoice`, {}, CASHIER);
  assert.match(i1.body.invoiceNo, /^PH\/20\d\d-\d\d\/00001$/);
  assert.equal((await post(`/bookings/${a}/invoice`, {}, CASHIER)).body.invoiceNo, i1.body.invoiceNo);
  assert.ok((await post(`/bookings/${b}/invoice`, {}, CASHIER)).body.invoiceNo.endsWith("/00002"));
  assert.equal(get(`photo_bookings/${a}`).invoiceGstin, "10ABVCS4198Q1ZC");
  assert.equal((await post("/bookings/ghost/invoice", {}, CASHIER)).status, 404);
});

test("bookings, payments, reschedules, cancellations and invoices are audited with the acting user", async () => {
  reset();
  const x = await setup();
  const id = (await book(x)).body.id;
  await pay(id, 500); await post(`/bookings/${id}/confirm`, {}, CASHIER);
  await post(`/bookings/${id}/reschedule`, { eventDate: ist(DAY + 3) }, CASHIER);
  await post(`/bookings/${id}/invoice`, {}, CASHIER);
  const c = (await book(x, { clientName: "Cx", phone: "9000000004" })).body.id;
  await post(`/bookings/${c}/cancel`, { reason: "client left" }, OWNER);
  const logs = admin.readAll("auditLogs");
  for (const a of ["package_created", "photographer_created", "booking_created", "booking_payment", "booking_confirmed", "booking_rescheduled", "booking_invoiced", "booking_cancelled"]) assert.ok(logs.some(l => l.data.action === a), a);
  assert.equal(logs.find(l => l.data.action === "booking_payment").data.performedByUid, "u-cashier");
});
