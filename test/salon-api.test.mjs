import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(6700, 250);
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
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

const B = "RST_GLOW_AAAA", API = `/api/salon/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", WAITER = "t-waiter", OTHER = "t-other";
const inDays = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const D1 = () => inDays(1), D2 = () => inDays(2);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "Glow Salon", businessType: "salon", productId: "salon", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: inDays(200), gstNumber: "10ABVCS4198Q1ZC", ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER) => call("POST", API + path, body, token);
async function setup() {
  const cut = (await post("/services", { name: "Haircut", durationMin: 30, price: 590, gstPercent: 18 })).body.id;
  const colour = (await post("/services", { name: "Hair colour", durationMin: 90, price: 2360, gstPercent: 18 })).body.id;
  const asha = (await post("/stylists", { name: "Asha", commissionPercent: 20 })).body.id;
  const ravi = (await post("/stylists", { name: "Ravi", commissionPercent: 10 })).body.id;
  return { cut, colour, asha, ravi };
}
const book = (x, over = {}, token = CASHIER) => post("/appointments", { customer: { name: "Meena", phone: "9876543210" }, stylistId: x.asha, date: D1(), start: "11:00", serviceIds: [x.cut], ...over }, token);

test("every salon route needs a signed-in user", async () => {
  reset();
  for (const p of ["/services", "/stylists", "/settings", "/appointments", "/appointments/x/cancel", "/appointments/x/reschedule", "/appointments/x/no-show", "/checkout", "/sales/x/void"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiters 403; locked subscriptions 402; cashiers cannot manage the catalogue", async () => {
  reset();
  assert.equal((await post("/services", { name: "Cut", durationMin: 30, price: 100 }, OTHER)).status, 404);
  assert.equal((await post("/services", { name: "Cut", durationMin: 30, price: 100 }, WAITER)).status, 403);
  assert.equal((await post("/services", { name: "Cut", durationMin: 30, price: 100 }, CASHIER)).status, 403);
  assert.equal((await post("/stylists", { name: "Asha" }, CASHIER)).status, 403);
  assert.equal((await post("/settings", { open: "09:00", close: "21:00" }, CASHIER)).status, 403);
  reset({ businessType: "retail" });
  assert.equal((await post("/services", { name: "Cut", durationMin: 30, price: 100 })).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await post("/services", { name: "Cut", durationMin: 30, price: 100 })).status, 402);
});

test("catalogue: validation, create and update", async () => {
  reset();
  assert.equal((await post("/services", { name: "", durationMin: 30, price: 1 })).status, 400);
  assert.equal((await post("/services", { name: "Cut", durationMin: 33, price: 1 })).status, 400);
  const id = (await post("/services", { name: "Cut", durationMin: 30, price: 100, gstPercent: 18 })).body.id;
  assert.equal((await post("/services", { id, name: "Cut & style", durationMin: 45, price: 150, gstPercent: 18 })).status, 200);
  assert.equal(admin.store.get(`restaurants/${B}/salon_services/${id}`).durationMin, 45);
  assert.equal((await post("/services", { id: "ghost", name: "Cut", durationMin: 30, price: 100 })).status, 404);
  assert.equal((await post("/stylists", { name: "Asha", commissionPercent: 150 })).status, 400);
  assert.equal((await post("/settings", { open: "10:00", close: "10:30" })).status, 400);
  assert.equal((await post("/settings", { open: "09:00", close: "21:00" })).status, 200);
});

test("booking: stores the span, refuses double booking, allows back-to-back, and other stylists are independent", async () => {
  reset();
  const x = await setup();
  const first = await book(x, { serviceIds: [x.cut, x.colour] });             // 11:00 + 120 min = 13:00
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const doc = admin.store.get(`restaurants/${B}/salon_appointments/${first.body.id}`);
  assert.equal(doc.end, "13:00"); assert.equal(doc.durationMin, 120); assert.equal(doc.status, "booked"); assert.equal(doc.stylistName, "Asha");
  const clash = await book(x, { start: "12:30" });
  assert.equal(clash.status, 409); assert.match(clash.body.error, /already booked 11:00-13:00/);
  assert.equal((await book(x, { start: "13:00" })).status, 201, "starts exactly when the other ends");
  assert.equal((await book(x, { start: "10:30" })).status, 201, "10:30-11:00 ends exactly when the first starts");
  assert.equal((await book(x, { stylistId: x.ravi, start: "11:00" })).status, 201, "a different stylist is free");
  assert.equal((await book(x, { date: D2(), start: "11:00" })).status, 201, "another day is free");
});

test("booking validation: hours, past dates, inactive stylists and services, customer details", async () => {
  reset();
  const x = await setup();
  assert.equal((await book(x, { start: "09:30" })).status, 409, "before opening");
  assert.equal((await book(x, { start: "19:45", serviceIds: [x.colour] })).status, 409, "runs past closing");
  assert.equal((await book(x, { date: inDays(-1) })).status, 400, "yesterday");
  assert.equal((await book(x, { date: "2026-02-30" })).status, 400);
  assert.equal((await book(x, { start: "25:00" })).status, 400);
  assert.equal((await book(x, { serviceIds: [] })).status, 400);
  assert.equal((await book(x, { serviceIds: ["ghost"] })).status, 400);
  assert.equal((await book(x, { stylistId: "ghost" })).status, 400);
  assert.equal((await book(x, { customer: { name: "Meena" } })).status, 400, "phone required");
  assert.equal((await book(x, { customer: { name: "M", phone: "9876543210" } })).status, 400, "name too short");
  await post("/stylists", { id: x.ravi, name: "Ravi", active: false });
  assert.equal((await book(x, { stylistId: x.ravi })).status, 400, "inactive stylist");
  await post("/services", { id: x.cut, name: "Haircut", durationMin: 30, price: 590, active: false });
  assert.equal((await book(x)).status, 400, "switched-off service");
  await post("/settings", { open: "08:00", close: "22:00" });
  assert.equal((await book(x, { serviceIds: [x.colour], start: "20:30" })).status, 201, "new hours apply");
});

test("reschedule re-checks conflicts, ignores itself, and only moves booked appointments", async () => {
  reset();
  const x = await setup();
  const a = (await book(x, { start: "11:00" })).body.id;
  const b = (await book(x, { start: "12:00" })).body.id;
  const move = (id, body, t = CASHIER) => post(`/appointments/${id}/reschedule`, body, t);
  assert.equal((await move(b, { start: "11:15" })).status, 409);
  assert.equal((await move(a, { start: "11:15" })).status, 200, "may overlap its own old slot");
  assert.equal(admin.store.get(`restaurants/${B}/salon_appointments/${a}`).end, "11:45");
  assert.equal((await move(b, { stylistId: x.ravi, start: "11:00" })).status, 200);
  assert.equal(admin.store.get(`restaurants/${B}/salon_appointments/${b}`).stylistName, "Ravi");
  assert.equal((await move(a, { date: D2() })).status, 200);
  assert.equal((await move("ghost", { start: "12:00" })).status, 404);
  await post(`/appointments/${a}/cancel`, { reason: "customer called" });
  assert.equal((await move(a, { start: "15:00" })).status, 409, "cancelled bookings stay cancelled");
});

test("cancelling and no-shows free the slot and cannot be repeated", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id;
  assert.equal((await post(`/appointments/${a}/cancel`, { reason: "" }, CASHIER)).status, 400);
  assert.equal((await post(`/appointments/${a}/cancel`, { reason: "customer called" }, CASHIER)).status, 200);
  assert.equal((await post(`/appointments/${a}/cancel`, { reason: "again" }, CASHIER)).status, 409);
  const again = await book(x);
  assert.equal(again.status, 201, "the slot is free again");
  assert.equal((await post(`/appointments/${again.body.id}/no-show`, {}, CASHIER)).status, 200);
  assert.equal((await book(x)).status, 201, "no-show frees the slot too");
});

test("checkout bills an appointment from the database prices, computes GST and commission, and completes it", async () => {
  reset();
  const x = await setup();
  const a = (await book(x, { serviceIds: [x.cut, x.colour] })).body.id;
  const r = await post("/checkout", { appointmentId: a, payment: { mode: "upi" }, lines: [{ serviceId: x.cut, stylistId: x.asha, price: 1 }] , customer: {} }, CASHIER);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const sale = r.body.sale;
  assert.match(sale.invoiceNo, /^SL\/20\d\d-\d\d\/00001$/);
  assert.equal(sale.totals.total, 590, "client price ignored; only the haircut was billed");
  assert.equal(sale.lines[0].taxable, 500);
  assert.equal(sale.lines[0].commission, 100, "20% of the 500 taxable value");
  assert.equal(sale.commissionTotal, 100);
  assert.equal(sale.customer.name, "Meena", "the booking's customer is kept when checkout gives none");
  const appt = admin.store.get(`restaurants/${B}/salon_appointments/${a}`);
  assert.equal(appt.status, "completed"); assert.equal(appt.saleId, r.body.id);
  assert.equal((await post("/checkout", { appointmentId: a, lines: [] }, CASHIER)).status, 409, "an appointment is billed once");
});

test("checkout defaults to the appointment's services and stylist, and keeps the customer from the booking", async () => {
  reset();
  const x = await setup();
  const a = (await book(x, { serviceIds: [x.cut, x.colour] })).body.id;
  const r = await post("/checkout", { appointmentId: a }, OWNER);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.sale.lines.length, 2);
  assert.equal(r.body.sale.totals.total, 590 + 2360);
  assert.equal(r.body.sale.customer.phone, "9876543210");
  assert.equal(r.body.sale.lines[1].commission, 400, "2000 taxable x 20%");
});

test("walk-in checkout: stylist per line, mixed stylists, discounts and the cashier cap", async () => {
  reset();
  const x = await setup();
  const walk = (body, t = CASHIER) => post("/checkout", body, t);
  assert.equal((await walk({ lines: [] })).status, 400);
  assert.equal((await walk({ lines: [{ serviceId: x.cut }] })).status, 400, "stylist required for a walk-in");
  assert.equal((await walk({ lines: [{ serviceId: "ghost", stylistId: x.asha }] })).status, 400);
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: "ghost" }] })).status, 400);
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha, qty: 0 }] })).status, 400);
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha }], payment: { mode: "barter" } })).status, 400);
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha }], payment: { mode: "credit" } })).status, 400, "credit needs a customer");
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha }], billDiscountPercent: 15 })).status, 403);
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha, discountPercent: 15 }] })).status, 403);
  const ok = await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha }, { serviceId: x.cut, stylistId: x.ravi, qty: 2 }], billDiscountPercent: 10 });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.sale.totals.total, Math.round(590 * 3 * 0.9));
  assert.deepEqual(ok.body.sale.lines.map(l => l.stylistName), ["Asha", "Ravi"]);
  assert.ok(ok.body.sale.lines[1].commission < ok.body.sale.lines[1].taxable, "commission is a share, never more than the base");
  assert.equal((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha }], billDiscountPercent: 40 }, OWNER)).status, 201);
  assert.match((await walk({ lines: [{ serviceId: x.cut, stylistId: x.asha }] })).body.sale.invoiceNo, /00003$/, "sequential numbering");
});

test("void reverses a bill, reopens its appointment, and is manager-only and once-only", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id;
  const s = (await post("/checkout", { appointmentId: a }, CASHIER)).body;
  assert.equal((await post(`/sales/${s.id}/void`, { reason: "wrong bill" }, CASHIER)).status, 403);
  assert.equal((await post(`/sales/${s.id}/void`, { reason: "" })).status, 400);
  assert.equal((await post(`/sales/${s.id}/void`, { reason: "wrong bill" })).status, 200);
  assert.equal(admin.store.get(`restaurants/${B}/salon_sales/${s.id}`).status, "void");
  assert.equal(admin.store.get(`restaurants/${B}/salon_appointments/${a}`).status, "booked");
  assert.equal((await post(`/sales/${s.id}/void`, { reason: "again" })).status, 409);
  assert.equal((await post("/sales/nope/void", { reason: "xyz" })).status, 404);
  assert.equal((await post("/checkout", { appointmentId: a }, CASHIER)).status, 201, "the visit can be billed again");
});

test("bookings, checkouts and voids are audited with the acting user", async () => {
  reset();
  const x = await setup();
  const a = (await book(x)).body.id;
  const s = (await post("/checkout", { appointmentId: a }, CASHIER)).body;
  await post(`/sales/${s.id}/void`, { reason: "oops" });
  const logs = admin.readAll("auditLogs");
  for (const action of ["service_created", "stylist_created", "appointment_booked", "sale_created", "sale_voided"]) assert.ok(logs.some(l => l.data.action === action), action);
  assert.equal(logs.find(l => l.data.action === "appointment_booked").data.performedByUid, "u-cashier");
});
