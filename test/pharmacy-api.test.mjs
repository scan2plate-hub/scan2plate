import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.PORT = testPort(6000, 300);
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

const B = "RST_PHARMA_AAAA", API = `/api/pharmacy/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", WAITER = "t-waiter", OTHER = "t-other", SUSPENDED = "t-susp";
const inDays = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [WAITER, "u-waiter"], [OTHER, "u-other"], [SUSPENDED, "u-susp"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "Jeevan Pharmacy", businessType: "pharmacy", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: inDays(200), gstNumber: "10ABVCS4198Q1ZC", drugLicenceNo: "DL-123", ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
  admin.seed("memberships/u-susp_" + B, { uid: "u-susp", businessId: B, role: "manager", status: "suspended" });
}
const meds = () => admin.readAll(`restaurants/${B}/pharmacy_medicines`);
const batches = () => admin.readAll(`restaurants/${B}/pharmacy_batches`);
const stockOf = id => admin.store.get(`restaurants/${B}/pharmacy_medicines/${id}`).totalStock;

async function addMedicine(over = {}, token = OWNER) {
  const r = await call("POST", `${API}/medicines`, { name: "Paracetamol 500", mrp: 112, gstPercent: 12, schedule: "OTC", reorderLevel: 10, ...over }, token);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}
const receive = (medicineId, lines, token = OWNER) => call("POST", `${API}/purchases`, { invoiceNo: "S-1", lines: lines.map(l => ({ medicineId, purchasePrice: 60, mrp: 112, ...l })) }, token);

test("every pharmacy route needs a signed-in user", async () => {
  reset();
  for (const [m, p] of [["POST", "/medicines"], ["POST", "/purchases"], ["POST", "/sales"], ["POST", "/sales/x/void"], ["POST", "/suppliers"], ["POST", "/customers"]]) {
    assert.equal((await call(m, API + p, {})).status, 401, p);
  }
});

test("outsiders, suspended members and other business types get 404, not a hint the business exists", async () => {
  reset();
  assert.equal((await call("POST", `${API}/medicines`, { name: "Abc", mrp: 5 }, OTHER)).status, 404);
  assert.equal((await call("POST", `${API}/medicines`, { name: "Abc", mrp: 5 }, SUSPENDED)).status, 404);
  reset({ businessType: "restaurant" });
  assert.equal((await call("POST", `${API}/medicines`, { name: "Abc", mrp: 5 }, OWNER)).status, 404, "a restaurant is not a pharmacy");
});

test("roles: a cashier can sell but not manage stock or void; a waiter can do nothing here", async () => {
  reset();
  const id = await addMedicine();
  assert.equal((await receive(id, [{ batchNo: "B1", expiry: inDays(400), qty: 20 }])).status, 201);
  assert.equal((await call("POST", `${API}/medicines`, { name: "New", mrp: 5 }, CASHIER)).status, 403);
  assert.equal((await receive(id, [{ batchNo: "B2", expiry: inDays(400), qty: 5 }], CASHIER)).status, 403);
  const sale = await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 1 }] }, CASHIER);
  assert.equal(sale.status, 201);
  assert.equal((await call("POST", `${API}/sales/${sale.body.id}/void`, { reason: "wrong item" }, CASHIER)).status, 403);
  assert.equal((await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 1 }] }, WAITER)).status, 403);
});

test("a locked subscription stops writes with 402 and changes nothing", async () => {
  reset({ subscriptionStatus: "expired" });
  const r = await call("POST", `${API}/medicines`, { name: "Abc", mrp: 5 }, OWNER);
  assert.equal(r.status, 402);
  assert.equal(meds().length, 0);
  reset({ planExpiryDate: inDays(-3) });
  assert.equal((await call("POST", `${API}/medicines`, { name: "Abc", mrp: 5 }, OWNER)).status, 402, "lapsed date locks even if the status says active");
});

test("medicine: validation, duplicate barcode, update never touches stock", async () => {
  reset();
  assert.equal((await call("POST", `${API}/medicines`, { name: "", mrp: 5 }, OWNER)).status, 400);
  const id = await addMedicine({ barcode: "8901234567890" });
  assert.equal((await call("POST", `${API}/medicines`, { name: "Other", mrp: 9, barcode: "8901234567890" }, OWNER)).status, 409);
  await receive(id, [{ batchNo: "B1", expiry: inDays(300), qty: 12 }]);
  const upd = await call("POST", `${API}/medicines`, { id, name: "Paracetamol 650", mrp: 120, gstPercent: 12, totalStock: 99999 }, OWNER);
  assert.equal(upd.status, 200);
  assert.equal(stockOf(id), 12, "stock cannot be edited through the catalogue");
  assert.equal(admin.store.get(`restaurants/${B}/pharmacy_medicines/${id}`).name, "Paracetamol 650");
});

test("purchase creates batches and raises stock; expired or malformed batches are refused whole", async () => {
  reset();
  const id = await addMedicine();
  const bad = await receive(id, [{ batchNo: "OK", expiry: inDays(300), qty: 5 }, { batchNo: "OLD", expiry: inDays(-5), qty: 5 }]);
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Line 2/);
  assert.equal(batches().length, 0, "nothing was written");
  assert.equal(stockOf(id), 0);
  const ok = await receive(id, [{ batchNo: "B1", expiry: inDays(300), qty: 5 }, { batchNo: "B2", expiry: inDays(500), qty: 7 }]);
  assert.equal(ok.status, 201);
  assert.equal(batches().length, 2);
  assert.equal(stockOf(id), 12);
  assert.equal((await receive("no-such", [{ batchNo: "X", expiry: inDays(300), qty: 1 }])).status, 400);
});

test("a sale prices from the database, deducts earliest-expiry stock first, and numbers the invoice", async () => {
  reset();
  const id = await addMedicine({ mrp: 112, gstPercent: 12 });
  await receive(id, [{ batchNo: "LATE", expiry: inDays(600), qty: 10, purchasePrice: 70 }, { batchNo: "EARLY", expiry: inDays(120), qty: 3, purchasePrice: 60 }]);
  // The browser claims a price of ₹1; it must be ignored.
  const r = await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 5, mrp: 1 }], payment: { mode: "upi" } }, CASHIER);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const sale = r.body.sale;
  assert.match(sale.invoiceNo, /^PH\/20\d\d-\d\d\/00001$/);
  assert.equal(sale.totals.total, 560);                                   // 5 × ₹112
  assert.equal(sale.totals.taxable + sale.totals.cgst + sale.totals.sgst + sale.totals.roundOff, 560);
  assert.deepEqual(sale.lines[0].batches.map(b => [b.batchNo, b.qty]), [["EARLY", 3], ["LATE", 2]]);
  assert.equal(sale.costTotal, 3 * 60 + 2 * 70);
  assert.equal(stockOf(id), 8);
  const left = Object.fromEntries(batches().map(b => [b.data.batchNo, b.data.qty]));
  assert.deepEqual(left, { EARLY: 0, LATE: 8 });
  assert.equal(sale.gstin, "10ABVCS4198Q1ZC");
  const second = await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 1 }] }, OWNER);
  assert.match(second.body.sale.invoiceNo, /00002$/, "sequential, no gaps");
});

test("a sale never uses expired stock and refuses to oversell", async () => {
  reset();
  const id = await addMedicine();
  await receive(id, [{ batchNo: "GOOD", expiry: inDays(90), qty: 4 }]);
  // An expired batch slipped in some other way (e.g. time passing): seed directly.
  admin.seed(`restaurants/${B}/pharmacy_batches/old`, { medicineId: id, batchNo: "OLD", expiry: inDays(-1), qty: 50, purchasePrice: 1 });
  admin.store.get(`restaurants/${B}/pharmacy_medicines/${id}`).totalStock = 54;
  const over = await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 5 }] }, OWNER);
  assert.equal(over.status, 409);
  assert.match(over.body.error, /Available: 4/);
  assert.equal(stockOf(id), 54, "a refused sale changes nothing");
  assert.equal(admin.readAll(`restaurants/${B}/pharmacy_sales`).length, 0);
  assert.equal((await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 4 }] }, OWNER)).status, 201);
});

test("sale input is validated: empty bill, bad quantities, unknown medicine, discount limits, credit needs a customer", async () => {
  reset();
  const id = await addMedicine();
  await receive(id, [{ batchNo: "B", expiry: inDays(300), qty: 100 }]);
  const sell = (body, t = OWNER) => call("POST", `${API}/sales`, body, t);
  assert.equal((await sell({ lines: [] })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 0 }] })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1.5 }] })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: "ghost", qty: 1 }] })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], billDiscountPercent: 150 })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], payment: { mode: "bitcoin" } })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], payment: { mode: "credit" } })).status, 400);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], payment: { mode: "credit" }, customer: { name: "Ravi", phone: "9876543210" } })).status, 201);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], discountPercent: 50, billDiscountPercent: 15 }, CASHIER)).status, 403, "cashier discount cap");
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], billDiscountPercent: 10 }, CASHIER)).status, 201);
  assert.equal((await sell({ lines: [{ medicineId: id, qty: 1 }], billDiscountPercent: 40 }, OWNER)).status, 201);
  // Repeated medicine lines are merged and the stock check applies to the sum.
  const merged = await sell({ lines: [{ medicineId: id, qty: 30 }, { medicineId: id, qty: 30 }] });
  assert.equal(merged.body.sale.lines.length, 1);
  assert.equal(merged.body.sale.lines[0].qty, 60);
});

test("prescription medicines need patient and doctor on the bill", async () => {
  reset();
  const rx = await addMedicine({ name: "Amoxicillin 500", schedule: "H", mrp: 90, gstPercent: 12 });
  await receive(rx, [{ batchNo: "R1", expiry: inDays(300), qty: 20 }]);
  const refused = await call("POST", `${API}/sales`, { lines: [{ medicineId: rx, qty: 1 }] }, OWNER);
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /prescription/i);
  assert.equal(stockOf(rx), 20);
  const ok = await call("POST", `${API}/sales`, { lines: [{ medicineId: rx, qty: 1 }], prescription: { patientName: "Sita Devi", doctorName: "Dr. Jha", registrationNo: "BMC-1" } }, OWNER);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.sale.prescription.doctorName, "Dr. Jha");
});

test("voiding restores stock to the same batches once, and only for managers and owners", async () => {
  reset();
  const id = await addMedicine();
  await receive(id, [{ batchNo: "E", expiry: inDays(100), qty: 2 }, { batchNo: "L", expiry: inDays(500), qty: 10 }]);
  const sale = (await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 5 }] }, OWNER)).body;
  assert.equal(stockOf(id), 7);
  assert.equal((await call("POST", `${API}/sales/${sale.id}/void`, { reason: "" }, OWNER)).status, 400);
  assert.equal((await call("POST", `${API}/sales/${sale.id}/void`, { reason: "customer returned" }, OWNER)).status, 200);
  assert.equal(stockOf(id), 12);
  assert.deepEqual(Object.fromEntries(batches().map(b => [b.data.batchNo, b.data.qty])), { E: 2, L: 10 });
  assert.equal(admin.store.get(`restaurants/${B}/pharmacy_sales/${sale.id}`).status, "void");
  assert.equal((await call("POST", `${API}/sales/${sale.id}/void`, { reason: "again" }, OWNER)).status, 409, "no double restore");
  assert.equal(stockOf(id), 12);
  assert.equal((await call("POST", `${API}/sales/nope/void`, { reason: "x y z" }, OWNER)).status, 404);
});

test("every stock-changing action is written to the audit log with who did it", async () => {
  reset();
  const id = await addMedicine();
  await receive(id, [{ batchNo: "B", expiry: inDays(300), qty: 5 }]);
  await call("POST", `${API}/sales`, { lines: [{ medicineId: id, qty: 1 }] }, CASHIER);
  const actions = admin.readAll("auditLogs").map(x => x.data.action).sort();
  assert.deepEqual(actions, ["medicine_created", "purchase_received", "sale_created"]);
  const sale = admin.readAll("auditLogs").find(x => x.data.action === "sale_created").data;
  assert.equal(sale.performedByUid, "u-cashier");
  assert.equal(sale.restaurantId, B);
});

test("suppliers and customers: validated and permissioned", async () => {
  reset();
  assert.equal((await call("POST", `${API}/suppliers`, { name: "A" }, OWNER)).status, 400);
  assert.equal((await call("POST", `${API}/suppliers`, { name: "Bihar Pharma", phone: "123" }, OWNER)).status, 400);
  assert.equal((await call("POST", `${API}/suppliers`, { name: "Bihar Pharma", phone: "98765 43210", gstin: "10AAAAA0000A1Z5" }, OWNER)).status, 201);
  assert.equal((await call("POST", `${API}/suppliers`, { name: "Bihar Pharma" }, CASHIER)).status, 403);
  assert.equal((await call("POST", `${API}/customers`, { name: "Ravi Kumar", phone: "9876543210" }, CASHIER)).status, 201);
});
