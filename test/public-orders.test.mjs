import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.PORT = String(5300 + Math.floor(Math.random() * 300));
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
const { createLimiter, priceFromMenu, publicOrderView, tableVariants, totalsFor } = await import("../backend/public-orders.js");
await import("../backend/server.js");
await new Promise(resolve => setTimeout(resolve, 300));

const BASE = `http://127.0.0.1:${process.env.PORT}`;
let ip = 0;
const post = (path, body, { token, from } = {}) => fetch(`${BASE}${path}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "cf-connecting-ip": from || `10.0.0.${ip += 1}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body)
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const now = new Date();
function reset() {
  admin.resetStore();
  admin.authUsers.set("kitchen", { uid: "kitchen-uid", email: "kitchen@cafe.com" });
  admin.authUsers.set("stranger", { uid: "stranger-uid", email: "x@y.com" });
  admin.authUsers.set("fired", { uid: "fired-uid", email: "fired@cafe.com" });
  admin.seed("restaurants/RST1", { restaurantName: "Cafe One", adminUid: "owner-uid" });
  admin.seed("restaurants/RST1/settings/general", { restaurantName: "Cafe One", taxPercent: 5, kitchenWhatsApp: "+910000000000" });
  admin.seed("restaurants/RST1/users/k", { uid: "kitchen-uid", role: "kitchen", status: "active" });
  admin.seed("restaurants/RST1/users/f", { uid: "fired-uid", role: "manager", status: "inactive" });
  admin.seed("restaurants/RST1/menu/tea", { name: "Tea", price: 20 });
  admin.seed("restaurants/RST1/menu/rice", { name: "Rice", hasVariants: true, price: 0, variants: [{ name: "Half", price: 60 }, { name: "Full", price: 110 }] });
  admin.seed("restaurants/RST1/menu/gone", { name: "Fish", price: 200, available: false });
  admin.seed("orders/doc1", {
    orderId: "ORD100", restaurantId: "RST1", tableNo: "04", status: "preparing", paymentStatus: "unpaid",
    customerName: "Asha Devi", customerPhone: "+919876543210", customerEmail: "asha@x.com", note: "nut allergy",
    deliveryAddress: "12 Lane", coordinates: { lat: 1 }, items: [{ name: "Tea", price: 20, qty: 2, addedByPhone: "9876543210" }],
    itemsTotal: 40, grandTotal: 42, taxPercentSnapshot: 5, displayOrderNo: "7", createdAt: now, updatedAt: now
  });
  admin.seed("orders/doc2", { orderId: "ORD200", restaurantId: "RST2", tableNo: "04", status: "pending", customerPhone: "+919999999999", items: [], createdAt: now });
  admin.seed("orders/old", { orderId: "ORD001", restaurantId: "RST1", tableNo: "09", status: "completed", customerPhone: "+918888888888", items: [], createdAt: new Date(now - 3 * 86400000) });
}
const add = (extra = {}, options) => post("/api/public/orders/add-items", { restaurantId: "RST1", table: "4", phone: "9876543210", requestId: "ADDON12345678", items: [{ menuItemId: "tea", qty: 3 }], ...extra }, options);
const PERSONAL = /Asha|9876543210|asha@|nut allergy|12 Lane|coordinates|doc1/;

test("table status reports the open bill and never whose it is", async () => {
  reset();
  const res = await post("/api/public/orders/table-status", { restaurantId: "RST1", table: "4" });
  assert.equal(res.body.open, true);
  assert.deepEqual(res.body.order, { orderId: "ORD100", displayOrderNo: "7", status: "preparing", grandTotal: 42, itemCount: 2 });
  assert.equal(res.body.samePhone, null);
  assert.doesNotMatch(JSON.stringify(res.body), PERSONAL);
});

test("table status says whether this phone opened the bill", async () => {
  reset();
  const mine = await post("/api/public/orders/table-status", { restaurantId: "RST1", table: "04", phone: "+91 98765 43210" });
  assert.equal(mine.body.samePhone, true);
  const theirs = await post("/api/public/orders/table-status", { restaurantId: "RST1", table: "04", phone: "9000000000" });
  assert.equal(theirs.body.samePhone, false);
});

test("a free, paid or closed table has no open bill", async () => {
  reset();
  assert.equal((await post("/api/public/orders/table-status", { restaurantId: "RST1", table: "05" })).body.open, false);
  admin.store.get("orders/doc1").paymentStatus = "paid";
  assert.equal((await post("/api/public/orders/table-status", { restaurantId: "RST1", table: "04" })).body.open, false);
});

test("adding items uses the menu's price, not the browser's", async () => {
  reset();
  const res = await add({ items: [{ menuItemId: "tea", qty: 3, price: 1 }, { menuItemId: "rice", variantName: "Full", qty: 1, price: 0 }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const order = admin.store.get("orders/doc1");
  assert.equal(order.itemsTotal, 40 + 60 + 110);
  assert.equal(order.grandTotal, 210 * 1.05);
  assert.equal(order.items.length, 3);
  assert.equal(order.items[1].isNewAddon, true);
  assert.equal(order.items[1].seenByKitchen, false);
  assert.equal(order.newlyAddedItemsText, "Tea x3, Rice Full x1");
  assert.equal(order.hasNewItems, true);
  assert.equal(order.customerName, "Asha Devi", "the customer's details are untouched");
  assert.equal(order.note, "nut allergy", "an empty note must not erase an allergy");
});

test("re-sending the same request does not cook the food twice", async () => {
  reset();
  await add(); const again = await add();
  assert.equal(again.body.duplicate, true);
  assert.equal(admin.store.get("orders/doc1").items.length, 2);
});

test("only the phone that opened the bill can add to it", async () => {
  reset();
  assert.equal((await add({ phone: "9000000000" })).status, 403);
  assert.equal((await add({ phone: "98765" })).status, 400);
  assert.equal(admin.store.get("orders/doc1").items.length, 1);
});

test("a customer cannot set payment, status or discount while adding items", async () => {
  reset();
  await add({ paymentStatus: "paid", status: "completed", discountValue: 100, discountType: "percent", location: { customerLat: 1, paymentStatus: "paid" } });
  const order = admin.store.get("orders/doc1");
  assert.equal(order.paymentStatus, "unpaid");
  assert.equal(order.status, "preparing");
  assert.equal(order.discountType, undefined);
  assert.equal(order.customerLat, 1);
});

test("unavailable items, bad quantities and odd ids are refused", async () => {
  reset();
  assert.equal((await add({ items: [{ menuItemId: "gone", qty: 1 }] })).status, 409);
  assert.equal((await add({ items: [{ menuItemId: "rice", qty: 1 }] })).status, 409, "a portion must be chosen");
  for (const qty of [0, -5, 1.5, 1000, "x"]) assert.equal((await add({ items: [{ menuItemId: "tea", qty }] })).status, 400);
  assert.equal((await add({ items: [{ menuItemId: "../../users/k", qty: 1 }] })).status, 400);
  assert.equal((await add({ restaurantId: "RST1/users/k" })).status, 400);
  assert.equal((await add({ items: [] })).status, 400);
});

test("tracking an order hides every personal field", async () => {
  reset();
  const res = await post("/api/public/orders/track", { search: "ORD100" });
  assert.equal(res.body.order.status, "preparing");
  assert.equal(res.body.order.items[0].name, "Tea");
  assert.doesNotMatch(JSON.stringify(res.body), PERSONAL);
});

test("a phone number finds today's order but not an old one", async () => {
  reset();
  assert.equal((await post("/api/public/orders/track", { search: "9876543210" })).body.order.orderId, "ORD100");
  assert.equal((await post("/api/public/orders/track", { search: "8888888888" })).status, 404);
  assert.equal((await post("/api/public/orders/track", { search: "hello" })).status, 400);
});

test("guessing order ids is cut off, without affecting anyone else", async () => {
  reset();
  let last;
  for (let i = 0; i < 61; i += 1) last = await post("/api/public/orders/track", { search: `ORD9${i}` }, { from: "6.6.6.6" });
  assert.equal(last.status, 429);
  assert.equal((await post("/api/public/orders/track", { search: "ORD100" }, { from: "7.7.7.7" })).status, 200);
});

test("WhatsApp updates need a login at that business, and ignore the browser's recipients", async () => {
  reset();
  const body = { restaurantId: "RST1", orderId: "ORD100", customerPhone: "+911111111111", status: "ready" };
  assert.equal((await post("/notify-order", body)).status, 401);
  assert.equal((await post("/notify-order", body, { token: "stranger" })).status, 403);
  assert.equal((await post("/notify-order", body, { token: "fired" })).status, 403);
  assert.equal((await post("/notify-order", { ...body, orderId: "ORD200" }, { token: "kitchen" })).status, 404, "another business's order");
  assert.equal((await post("/notify-order", body, { token: "kitchen" })).status, 200, "a kitchen login is enough");
});

test("AI help needs a login at that business", async () => {
  reset();
  const body = { restaurantId: "RST1", userMessage: "printer not working" };
  assert.equal((await post("/api/ai/help", body)).status, 401);
  assert.equal((await post("/api/ai/help", body, { token: "stranger" })).status, 403);
  assert.equal((await post("/api/ai/help", body, { token: "kitchen" })).status, 200);
});

test("helpers", () => {
  assert.deepEqual(tableVariants("4"), ["4", "04", 4]);
  assert.deepEqual(tableVariants("Roof"), ["Roof"]);
  assert.equal(priceFromMenu({ price: 10, available: false }), null);
  assert.equal(totalsFor([{ price: 100, qty: 1 }], { discountType: "flat", discountValue: 500 }, 5).grandTotal, 0);
  assert.equal(totalsFor([{ price: 100, qty: 1 }], { taxPercentSnapshot: 0 }, 5).tax, 0, "a stored 0% is respected");
  assert.equal(publicOrderView({ customerName: "A", futurePrivateField: "B" }).futurePrivateField, undefined);
  let clock = 0; const limiter = createLimiter({ windowMs: 10, max: 2, now: () => clock });
  assert.equal(limiter.hit("a"), true); assert.equal(limiter.hit("a"), true); assert.equal(limiter.hit("a"), false);
  clock = 11; assert.equal(limiter.hit("a"), true);
});

test("no customer page queries the orders collection any more", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of ["public/index.html", "public/js/track.js", "public/js/bill.js", "public/js/customer-order.js"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /getDocs\([^;]*["']orders["']/, `${file} must not list orders`);
  }
  const preorder = readFileSync(new URL("../public/js/customer-order.js", import.meta.url), "utf8");
  assert.doesNotMatch(preorder, /paymentStatus:\s*[^"\n]*\?/, "a browser never decides that an order is paid");
});
