/* =========================================================
   PUBLIC ORDER ACCESS

   Customers are not signed in. Until now that meant the orders
   collection itself had to be world-readable, so any visitor could
   download every customer's name, phone and address from every
   business. These routes replace that: the browser asks one narrow
   question, and the answer carries no personal details.

     POST /api/public/orders/table-status   is this table's bill open?
     POST /api/public/orders/add-items      add to MY open bill
     POST /api/public/orders/track          where is my order?

   Prices for added items come from the menu in Firestore, never from
   the request, and payment status is never accepted from a customer.
========================================================= */
import express from "express";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const ACTIVE_STATUSES = ["pending", "accepted", "preparing", "ready"];
const PHONE_LOOKUP_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_LINES = 60;
const MAX_QTY = 99;

export class PublicError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export function normalizePhone(value = "") {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  while (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.slice(-10);
}

const text = (value, max) => String(value ?? "").trim().slice(0, max);
const numberOr = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/** An id used to build a document path must not be able to escape it. */
function pathId(value, label) {
  const id = text(value, 120);
  if (!id || id.includes("/") || id === "." || id === ".." || /^__.*__$/.test(id)) {
    throw new PublicError(400, "bad_request", `${label} is missing or not valid.`);
  }
  return id;
}

export function toMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function isOpenBill(order = {}) {
  if (order.billClosed === true || String(order.paymentStatus || "unpaid").toLowerCase() === "paid") return false;
  return ACTIVE_STATUSES.includes(String(order.status || "pending").toLowerCase());
}

/** "1", "01" and 1 have all been stored for the same table. */
export function tableVariants(value) {
  const raw = text(value, 40);
  if (!raw) return [];
  const variants = new Set([raw, raw.padStart(2, "0")]);
  if (/^\d+$/.test(raw)) { variants.add(String(Number(raw))); variants.add(Number(raw)); }
  return [...variants];
}

// An allow-list, not a block-list: a personal field added to orders later is
// private by default instead of leaking until somebody remembers it.
const PUBLIC_ORDER_FIELDS = [
  "orderId", "restaurantId", "restaurantName", "status", "restaurantConfirmationStatus",
  "orderType", "orderMode", "tableNo", "tableNumber", "tokenNo", "tokenNumber",
  "displayOrderNo", "dailyOrderNo", "billSerialNumber", "billSerial", "billNo",
  "itemsTotal", "subtotal", "discountType", "discountValue", "discountAmount",
  "taxableAmount", "tax", "taxPercentSnapshot", "deliveryFee", "grandTotal",
  "amountPaid", "paidAmount", "remainingAmount", "paymentStatus", "paymentMethod",
  "billClosed", "etaMinutes", "expectedArrivalTime", "source", "isManualBill"
];

export function publicOrderView(order = {}) {
  const view = {};
  for (const field of PUBLIC_ORDER_FIELDS) if (order[field] !== undefined) view[field] = order[field];
  view.items = (Array.isArray(order.items) ? order.items : []).map(item => ({
    name: item?.name || "Item",
    variantName: item?.variantName || "",
    qty: numberOr(item?.qty ?? item?.quantity, 0),
    price: numberOr(item?.price, 0)
  }));
  view.createdAtMs = toMillis(order.createdAt);
  view.updatedAtMs = toMillis(order.updatedAt);
  return view;
}

/** Same arithmetic as the customer page, so the bill does not jump. */
export function totalsFor(items = [], order = {}, taxPercent = 0) {
  const itemsTotal = items.reduce((sum, item) => sum + numberOr(item.price) * numberOr(item.qty ?? item.quantity), 0);
  const type = String(order.discountType || "").toLowerCase();
  const value = Math.max(0, numberOr(order.discountValue));
  let discountAmount = numberOr(order.discountAmount);
  if (type === "flat") discountAmount = value;
  if (type === "percent") discountAmount = itemsTotal * Math.min(100, value) / 100;
  discountAmount = Math.min(itemsTotal, Math.max(0, discountAmount));
  const taxableAmount = Math.max(0, itemsTotal - discountAmount);
  const snapshot = order.taxPercentSnapshot;
  const percent = snapshot !== undefined && snapshot !== null && Number.isFinite(Number(snapshot)) ? Number(snapshot) : numberOr(taxPercent);
  const tax = taxableAmount * percent / 100;
  return { itemsTotal, subtotal: itemsTotal, discountAmount, taxableAmount, tax, grandTotal: taxableAmount + tax, taxPercentSnapshot: percent };
}

/** The price the menu charges for this line. The browser's price is ignored. */
export function priceFromMenu(menuItem, variantName = "") {
  if (!menuItem || menuItem.available === false) return null;
  const variants = menuItem.hasVariants === true && Array.isArray(menuItem.variants)
    ? menuItem.variants.filter(v => String(v?.name || "").trim() && Number(v?.price) > 0) : [];
  if (variants.length) {
    const chosen = variants.find(v => String(v.name).trim() === String(variantName || "").trim());
    return chosen ? Number(chosen.price) : null;
  }
  const price = Number(menuItem.price);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

/* ---------- rate limiting ----------
   A whole restaurant shares one Wi-Fi address, so the overall ceiling is
   generous. What is tight is the number of WRONG guesses, because that is
   what separates a scraper walking order ids from a room full of diners. */
export function createLimiter({ windowMs, max, now = Date.now }) {
  const hits = new Map();
  return {
    blocked(key) {
      const entry = hits.get(key);
      return Boolean(entry && entry.resetAt > now() && entry.count >= max);
    },
    hit(key) {
      const time = now();
      if (hits.size > 20000) for (const [k, v] of hits) if (v.resetAt <= time) hits.delete(k);
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= time) hits.set(key, { count: 1, resetAt: time + windowMs });
      else entry.count += 1;
      return hits.get(key).count <= max;
    }
  };
}

export function clientKey(req) {
  // Behind the host's proxy req.ip is the proxy itself, which would put every
  // customer in the country in one bucket.
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return String(req.headers["cf-connecting-ip"] || forwarded || req.ip || "unknown");
}

async function findOpenTableBill(reader, db, restaurantId, table) {
  const variants = tableVariants(table);
  if (!variants.length) throw new PublicError(400, "bad_request", "Table number is missing.");
  // Filtering by status keeps this to the few open bills. Without it the read
  // grows with every order the table has ever had.
  const query = db.collection("orders")
    .where("restaurantId", "==", restaurantId)
    .where("status", "in", ACTIVE_STATUSES)
    .where("tableNo", "in", variants);
  const snap = await reader(query);
  return snap.docs
    .filter(docSnap => isOpenBill(docSnap.data()))
    .sort((a, b) => (toMillis(b.data().updatedAt) || toMillis(b.data().createdAt)) - (toMillis(a.data().updatedAt) || toMillis(a.data().createdAt)))[0] || null;
}

function openBillSummary(order) {
  return {
    orderId: order.orderId || "",
    displayOrderNo: String(order.displayOrderNo || order.dailyOrderNo || ""),
    status: order.status || "pending",
    grandTotal: numberOr(order.grandTotal),
    itemCount: (order.items || []).reduce((sum, item) => sum + numberOr(item.qty ?? item.quantity), 0)
  };
}

const LOCATION_FIELDS = ["customerLat", "customerLng", "customerLocationAccuracy", "customerDistanceMeters"];

export function createPublicOrdersRouter({ isReady = () => true, notReadyMessage = () => "Service unavailable" } = {}) {
  const router = express.Router();
  const overall = createLimiter({ windowMs: 60_000, max: 600 });
  const misses = createLimiter({ windowMs: 10 * 60_000, max: 60 });

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!isReady()) return res.status(503).json({ ok: false, code: "not_ready", error: notReadyMessage() });
    const key = clientKey(req);
    if (!overall.hit(key) || misses.blocked(key)) {
      return res.status(429).json({ ok: false, code: "slow_down", error: "Too many requests. Please wait a few minutes or ask the staff." });
    }
    next();
  });

  const route = handler => async (req, res) => {
    try {
      res.json({ ok: true, ...(await handler(req.body || {}, req)) });
    } catch (error) {
      if (error instanceof PublicError) {
        if (error.status === 404) misses.hit(clientKey(req));
        return res.status(error.status).json({ ok: false, code: error.code, error: error.message });
      }
      console.error("public orders route failed:", error.message);
      res.status(500).json({ ok: false, code: "failed", error: "Something went wrong. Please try again or ask the staff." });
    }
  };

  router.post("/table-status", route(async body => {
    const db = getFirestore();
    const restaurantId = pathId(body.restaurantId, "Restaurant");
    const found = await findOpenTableBill(query => query.get(), db, restaurantId, body.table);
    if (!found) return { open: false };
    const order = found.data();
    const storedPhone = normalizePhone(order.customerPhone);
    const phone = normalizePhone(body.phone);
    return {
      open: true,
      order: openBillSummary(order),
      staffOnly: !storedPhone,
      // Only answered for a complete number, and only yes or no.
      samePhone: phone.length === 10 ? phone === storedPhone : null
    };
  }));

  router.post("/add-items", route(async body => {
    const db = getFirestore();
    const restaurantId = pathId(body.restaurantId, "Restaurant");
    const phone = normalizePhone(body.phone);
    if (phone.length !== 10) throw new PublicError(400, "bad_phone", "Please enter a valid 10 digit phone number.");
    const requestId = text(body.requestId, 60);
    if (!/^[\w-]{8,60}$/.test(requestId)) throw new PublicError(400, "bad_request", "Please refresh the page and try again.");
    const lines = Array.isArray(body.items) ? body.items : [];
    if (!lines.length || lines.length > MAX_LINES) throw new PublicError(400, "bad_items", "Please add at least one item.");

    const addedAt = new Date().toISOString();
    const addonItems = await Promise.all(lines.map(async line => {
      const menuItemId = pathId(line?.menuItemId, "Menu item");
      const qty = Number(line?.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) throw new PublicError(400, "bad_items", "One of the quantities is not valid.");
      const variantName = text(line?.variantName, 80);
      const snap = await db.doc(`restaurants/${restaurantId}/menu/${menuItemId}`).get();
      const menuItem = snap.exists ? snap.data() : null;
      const price = priceFromMenu(menuItem, variantName);
      if (price === null) throw new PublicError(409, "item_unavailable", `${menuItem?.name || "An item"} is no longer available. Please refresh the menu.`);
      return {
        id: menuItemId, menuItemId, itemId: menuItemId,
        name: menuItem.name || "Item", itemName: menuItem.itemName || menuItem.name || "Item",
        price, unitPrice: price, qty, quantity: qty, total: price * qty,
        variantName, variantPrice: variantName ? price : null, hasVariants: Boolean(variantName),
        isAddon: true, isNewAddon: true, addonBatchId: requestId,
        seenByKitchen: false, kotPrinted: false, kotPrintedAt: null,
        addedAt, addedFrom: "customer", addedByPhone: phone
      };
    }));
    const settings = await db.doc(`restaurants/${restaurantId}/settings/general`).get();
    const taxPercent = settings.exists ? numberOr(settings.data()?.taxPercent) : 0;

    return db.runTransaction(async tx => {
      const found = await findOpenTableBill(query => tx.get(query), db, restaurantId, body.table);
      if (!found) throw new PublicError(409, "bill_closed", "This bill is already closed. Please place a new order.");
      const order = found.data();
      const storedPhone = normalizePhone(order.customerPhone);
      if (!storedPhone) throw new PublicError(403, "staff_only", "This table has an open bill. Please contact staff to add more items.");
      if (storedPhone !== phone) throw new PublicError(403, "other_customer", "This table already has an open bill. Please choose another table or contact staff.");

      const existing = Array.isArray(order.items) ? order.items : [];
      // A retry after a dropped connection must not cook the food twice.
      if (existing.some(item => item?.addonBatchId === requestId)) return { duplicate: true, order: openBillSummary(order) };

      const items = [...existing, ...addonItems];
      const totals = totalsFor(items, order, taxPercent);
      const location = {};
      for (const field of LOCATION_FIELDS) if (typeof body.location?.[field] === "number" && Number.isFinite(body.location[field])) location[field] = body.location[field];
      const note = text(body.note, 500);
      const update = {
        items, ...totals,
        ...(note ? { note } : {}),
        ...location,
        hasNewItems: true,
        newlyAddedItems: addonItems,
        newlyAddedItemsText: addonItems.map(i => `${i.name}${i.variantName ? ` ${i.variantName}` : ""} x${i.qty}`).join(", "),
        newlyAddedNote: "Add on order received",
        kitchenAlertAt: FieldValue.serverTimestamp(),
        lastAddedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      };
      if (order.remainingAmount !== undefined) {
        update.remainingAmount = Math.max(0, totals.grandTotal + numberOr(order.deliveryFee) - numberOr(order.amountPaid ?? order.paidAmount));
      }
      tx.update(found.ref, update);
      return { order: openBillSummary({ ...order, ...update }) };
    });
  }));

  router.post("/track", route(async body => {
    const db = getFirestore();
    const search = text(body.search, 60);
    let docs = [];
    if (/^ORD[\w-]+$/i.test(search)) {
      docs = (await db.collection("orders").where("orderId", "==", search).limit(5).get()).docs;
    } else {
      const phone = normalizePhone(search);
      if (phone.length !== 10) throw new PublicError(400, "bad_request", "Enter an Order ID or a 10 digit phone number.");
      const snap = await db.collection("orders").where("customerPhone", "in", [phone, `91${phone}`, `+91${phone}`]).get();
      // A phone number is not a secret, so it only finds a current order.
      docs = snap.docs.filter(docSnap => Date.now() - toMillis(docSnap.data().createdAt) < PHONE_LOOKUP_WINDOW_MS);
    }
    const latest = docs.sort((a, b) => toMillis(b.data().createdAt) - toMillis(a.data().createdAt))[0];
    if (!latest) throw new PublicError(404, "not_found", "Order not found. Check the Order ID or phone number and try again.");
    return { order: publicOrderView(latest.data()) };
  }));

  return router;
}
