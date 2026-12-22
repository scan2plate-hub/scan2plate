import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.PORT = testPort(6400, 300);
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

const B = "RST_STYLE_AAAA", API = `/api/retail/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", WAITER = "t-waiter", OTHER = "t-other";
const inDays = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed(`restaurants/${B}`, { restaurantName: "Style House", businessType: "retail", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: inDays(200), gstNumber: "10ABVCS4198Q1ZC", ...over });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const product = id => admin.store.get(`restaurants/${B}/retail_products/${id}`);
const stock = (id, sku) => product(id).variants.find(v => v.sku === sku).stock;

const shirt = (over = {}) => ({ name: "Slim Shirt", gstPercent: 5, hsn: "6205", variants: [{ sku: "SS-M", size: "M", color: "Blue", price: 800, cost: 400, barcode: "890001" }, { sku: "SS-L", size: "L", color: "Blue", price: 800, cost: 400 }], ...over });
async function addProduct(over = {}, token = OWNER) {
  const r = await call("POST", `${API}/products`, shirt(over), token);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}
const receive = (productId, lines, token = OWNER) => call("POST", `${API}/purchases`, { invoiceNo: "S1", lines: lines.map(l => ({ productId, cost: 400, ...l })) }, token);
const sell = (body, token = OWNER) => call("POST", `${API}/sales`, body, token);

async function stocked(qty = 10) {
  const id = await addProduct();
  assert.equal((await receive(id, [{ sku: "SS-M", qty }, { sku: "SS-L", qty }])).status, 201);
  return id;
}

test("every retail route needs a signed-in user", async () => {
  reset();
  for (const p of ["/products", "/purchases", "/adjustments", "/sales", "/sales/x/void", "/sales/x/return", "/suppliers"]) assert.equal((await call("POST", API + p, {})).status, 401, p);
});

test("outsiders and other business types get 404; waiters 403; locked subscriptions 402", async () => {
  reset();
  assert.equal((await call("POST", `${API}/products`, shirt(), OTHER)).status, 404);
  assert.equal((await call("POST", `${API}/products`, shirt(), WAITER)).status, 403);
  reset({ businessType: "pharmacy" });
  assert.equal((await call("POST", `${API}/products`, shirt(), OWNER)).status, 404);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await call("POST", `${API}/products`, shirt(), OWNER)).status, 402);
});

test("catalogue: SKU and barcode are unique store-wide; stock can't be set from the request; variants with stock can't be dropped", async () => {
  reset();
  const id = await addProduct();
  assert.equal((await call("POST", `${API}/products`, shirt({ name: "Other", variants: [{ sku: "SS-M", price: 5 }] }), OWNER)).status, 409, "SKU reuse");
  assert.equal((await call("POST", `${API}/products`, shirt({ name: "Other", variants: [{ sku: "ZZ-1", price: 5, barcode: "890001" }] }), OWNER)).status, 409, "barcode reuse");
  await receive(id, [{ sku: "SS-M", qty: 4 }]);
  const edit = await call("POST", `${API}/products`, shirt({ id, name: "Slim Shirt v2", variants: [{ sku: "SS-M", price: 850, stock: 9999, barcode: "890001" }, { sku: "SS-L", price: 850 }] }), OWNER);
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(stock(id, "SS-M"), 4);
  assert.equal(product(id).variants.find(v => v.sku === "SS-M").price, 850);
  assert.equal(product(id).totalStock, 4);
  const drop = await call("POST", `${API}/products`, shirt({ id, variants: [{ sku: "SS-L", price: 850 }] }), OWNER);
  assert.equal(drop.status, 409);
  assert.match(drop.body.error, /SS-M/);
  assert.equal((await call("POST", `${API}/products`, shirt({ id: "ghost", variants: [{ sku: "GH-1", price: 5 }] }), OWNER)).status, 404);
  assert.equal((await call("POST", `${API}/products`, shirt({ name: "" }), OWNER)).status, 400);
});

test("purchases raise variant stock and latest cost; one bad line writes nothing", async () => {
  reset();
  const id = await addProduct();
  const bad = await receive(id, [{ sku: "SS-M", qty: 5 }, { sku: "NOPE", qty: 1 }]);
  assert.equal(bad.status, 400);
  assert.equal(stock(id, "SS-M"), 0, "nothing was written");
  assert.equal((await receive(id, [{ sku: "SS-M", qty: 5, cost: 450 }, { sku: "SS-M", qty: 2, cost: 460 }, { sku: "SS-L", qty: 3 }])).status, 201);
  assert.equal(stock(id, "SS-M"), 7);
  assert.equal(product(id).totalStock, 10);
  assert.equal((await receive("ghost", [{ sku: "SS-M", qty: 1 }])).status, 400);
  assert.equal((await receive(id, [{ sku: "SS-M", qty: 1 }], CASHIER)).status, 403);
  assert.equal(admin.readAll(`restaurants/${B}/retail_purchases`)[0].data.total, 5 * 450 + 2 * 460 + 3 * 400);
});

test("a sale prices from the database, ignores client prices, deducts the right variant, and numbers the invoice", async () => {
  reset();
  const id = await stocked();
  const r = await sell({ lines: [{ productId: id, sku: "ss-m", qty: 2, price: 1 }], payment: { mode: "upi" } }, CASHIER);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.sale.invoiceNo, /^RT\/20\d\d-\d\d\/00001$/);
  assert.equal(r.body.sale.totals.total, 1600);
  assert.equal(r.body.sale.lines[0].name, "Slim Shirt - M / Blue");
  assert.equal(stock(id, "SS-M"), 8);
  assert.equal(stock(id, "SS-L"), 10, "other variants untouched");
  assert.equal(r.body.sale.costTotal, 800);
  assert.match((await sell({ lines: [{ productId: id, sku: "SS-L", qty: 1 }] })).body.sale.invoiceNo, /00002$/);
});

test("overselling, unknown variants and bad input are refused without side effects", async () => {
  reset();
  const id = await stocked(3);
  const over = await sell({ lines: [{ productId: id, sku: "SS-M", qty: 2 }, { productId: id, sku: "SS-L", qty: 4 }] });
  assert.equal(over.status, 409);
  assert.match(over.body.error, /Available: 3/);
  assert.equal(stock(id, "SS-M"), 3, "the first line was not deducted either");
  assert.equal(admin.readAll(`restaurants/${B}/retail_sales`).length, 0);
  for (const body of [{ lines: [] }, { lines: [{ productId: id, sku: "SS-M", qty: 0 }] }, { lines: [{ productId: id, sku: "SS-M", qty: 1.5 }] },
    { lines: [{ productId: id, sku: "XX", qty: 1 }] }, { lines: [{ productId: "ghost", sku: "SS-M", qty: 1 }] },
    { lines: [{ productId: id, sku: "SS-M", qty: 1 }], billDiscountPercent: 101 }, { lines: [{ productId: id, sku: "SS-M", qty: 1 }], payment: { mode: "barter" } },
    { lines: [{ productId: id, sku: "SS-M", qty: 1 }], payment: { mode: "credit" } }]) {
    assert.equal((await sell(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await sell({ lines: [{ productId: id, sku: "SS-M", qty: 1 }], billDiscountPercent: 15 }, CASHIER)).status, 403);
  assert.equal((await sell({ lines: [{ productId: id, sku: "SS-M", qty: 1 }], billDiscountPercent: 15 }, OWNER)).status, 201);
  assert.equal((await sell({ lines: [{ productId: id, sku: "SS-M", qty: 1 }, { productId: id, sku: "SS-M", qty: 1 }] })).body.sale.lines.length, 1, "repeated lines merge");
});

test("an inactive product cannot be sold", async () => {
  reset();
  const id = await stocked();
  await call("POST", `${API}/products`, shirt({ id, active: false }), OWNER);
  assert.equal((await sell({ lines: [{ productId: id, sku: "SS-M", qty: 1 }] })).status, 400);
});

test("void restores stock once and is manager-only", async () => {
  reset();
  const id = await stocked();
  const s = (await sell({ lines: [{ productId: id, sku: "SS-M", qty: 3 }] })).body;
  assert.equal((await call("POST", `${API}/sales/${s.id}/void`, { reason: "wrong size" }, CASHIER)).status, 403);
  assert.equal((await call("POST", `${API}/sales/${s.id}/void`, { reason: "" }, OWNER)).status, 400);
  assert.equal((await call("POST", `${API}/sales/${s.id}/void`, { reason: "wrong size" }, OWNER)).status, 200);
  assert.equal(stock(id, "SS-M"), 10);
  assert.equal((await call("POST", `${API}/sales/${s.id}/void`, { reason: "again" }, OWNER)).status, 409);
  assert.equal(stock(id, "SS-M"), 10);
});

test("returns: partial, restocking, credit note, cumulative limit, no void afterwards", async () => {
  reset();
  const id = await stocked();
  const s = (await sell({ lines: [{ productId: id, sku: "SS-M", qty: 3 }, { productId: id, sku: "SS-L", qty: 1 }], billDiscountPercent: 10 })).body;
  const paid = s.sale.totals.total;
  const ret = (body, t = OWNER) => call("POST", `${API}/sales/${s.id}/return`, { reason: "does not fit", ...body }, t);
  assert.equal((await ret({ lines: [{ sku: "SS-M", qty: 1 }] }, CASHIER)).status, 403);
  assert.equal((await ret({ lines: [] })).status, 400);
  assert.equal((await ret({ lines: [{ sku: "ZZ", qty: 1 }] })).status, 400);
  assert.equal((await ret({ lines: [{ sku: "SS-M", qty: 4 }] })).status, 409);
  const first = await ret({ lines: [{ sku: "SS-M", qty: 2 }] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.match(first.body.creditNote.creditNoteNo, /^CN\/20\d\d-\d\d\/00001$/);
  assert.equal(first.body.creditNote.refund, 2 * 800 * 0.9, "refund = what was actually paid per unit");
  assert.equal(stock(id, "SS-M"), 10 - 3 + 2);
  assert.equal((await ret({ lines: [{ sku: "SS-M", qty: 2 }] })).status, 409, "only 1 left to return");
  const rest = await ret({ lines: [{ sku: "SS-M", qty: 1 }, { sku: "SS-L", qty: 1 }], restock: false });
  assert.equal(rest.status, 201);
  assert.equal(stock(id, "SS-M"), 9, "restock:false leaves stock alone");
  assert.equal(stock(id, "SS-L"), 9);
  const saleDoc = admin.store.get(`restaurants/${B}/retail_sales/${s.id}`);
  assert.equal(saleDoc.returnedTotal, paid, "everything refunded adds up to exactly what was paid");
  assert.equal((await call("POST", `${API}/sales/${s.id}/void`, { reason: "late" }, OWNER)).status, 409);
});

test("returns are refused outside the window and for void bills", async () => {
  reset();
  const id = await stocked();
  const s = (await sell({ lines: [{ productId: id, sku: "SS-M", qty: 1 }] })).body;
  admin.store.get(`restaurants/${B}/retail_sales/${s.id}`).date = inDays(-45);
  assert.equal((await call("POST", `${API}/sales/${s.id}/return`, { reason: "late", lines: [{ sku: "SS-M", qty: 1 }] }, OWNER)).status, 409);
  const t = (await sell({ lines: [{ productId: id, sku: "SS-M", qty: 1 }] })).body;
  await call("POST", `${API}/sales/${t.id}/void`, { reason: "oops" }, OWNER);
  assert.equal((await call("POST", `${API}/sales/${t.id}/return`, { reason: "late", lines: [{ sku: "SS-M", qty: 1 }] }, OWNER)).status, 409);
  assert.equal((await call("POST", `${API}/sales/nope/return`, { reason: "late", lines: [{ sku: "SS-M", qty: 1 }] }, OWNER)).status, 404);
});

test("stock adjustments need a reason, can't go below zero, and are audited", async () => {
  reset();
  const id = await stocked(5);
  const adj = (body, t = OWNER) => call("POST", `${API}/adjustments`, { productId: id, sku: "SS-M", ...body }, t);
  assert.equal((await adj({ delta: 0, reason: "x y z" })).status, 400);
  assert.equal((await adj({ delta: 1.5, reason: "x y z" })).status, 400);
  assert.equal((await adj({ delta: -1, reason: "" })).status, 400);
  assert.equal((await adj({ delta: -6, reason: "damaged" })).status, 409);
  assert.equal((await adj({ delta: -2, reason: "moth damage" }, CASHIER)).status, 403);
  assert.equal((await adj({ delta: -2, reason: "moth damage" })).status, 200);
  assert.equal(stock(id, "SS-M"), 3);
  assert.equal(product(id).totalStock, 8);
  assert.ok(admin.readAll("auditLogs").some(x => x.data.action === "stock_adjusted" && x.data.details.delta === -2));
});

test("sales, returns and purchases are all audited with the acting user", async () => {
  reset();
  const id = await stocked();
  const s = (await sell({ lines: [{ productId: id, sku: "SS-M", qty: 2 }] }, CASHIER)).body;
  await call("POST", `${API}/sales/${s.id}/return`, { reason: "colour", lines: [{ sku: "SS-M", qty: 1 }] }, OWNER);
  const actions = admin.readAll("auditLogs").map(x => x.data.action);
  for (const a of ["product_created", "purchase_received", "sale_created", "sale_returned"]) assert.ok(actions.includes(a), a);
  assert.equal(admin.readAll("auditLogs").find(x => x.data.action === "sale_created").data.performedByUid, "u-cashier");
});
