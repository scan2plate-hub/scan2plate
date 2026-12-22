/* =========================================================
   PUBLIC ORDER LOOKUP

   Customers are not signed in, yet two of their screens need to find an
   order: the tracking page (by Order ID or phone) and the table QR page
   (is a bill already open on this table?). Both used to LIST the `orders`
   collection straight from the browser, which meant Firestore rules had to
   let anyone list every order of every restaurant.

   These endpoints do the same lookups server-side with the Admin SDK, so the
   rules can close `list` on orders. They return the minimum the screens need:

     - the lookup returns only the document id and restaurantId; the tracking
       page then reads that single document by id, as before
     - the table lookup returns the open order WITHOUT the customer's name,
       phone or e-mail. Whether the submitted phone matches the one on file is
       decided here and sent back as a boolean.

   They are rate limited by the caller (see server.js).
========================================================= */
import express from "express";

const ACTIVE_STATUSES = new Set(["pending", "accepted", "preparing", "ready"]);
const PRIVATE_FIELDS = ["customerPhone", "customerName", "customerEmail"];
const RECENT_ORDER_LIMIT = 200;

export function normalizePhone(value = "") {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  while (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.slice(-10);
}

export function isActiveUnpaid(order = {}) {
  const status = String(order.status || "pending").toLowerCase();
  const payment = String(order.paymentStatus || "unpaid").toLowerCase();
  if (order.billClosed === true || payment === "paid") return false;
  return ACTIVE_STATUSES.has(status);
}

const padTable = value => String(value ?? "").padStart(2, "0");

function seconds(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return Math.floor(value.toMillis() / 1000);
  if (typeof value.seconds === "number") return value.seconds;
  if (typeof value._seconds === "number") return value._seconds;
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  return 0;
}

const recency = order => seconds(order.updatedAt) || seconds(order.createdAt);

// Firestore Timestamps become {seconds}, the shape the browser code reads.
function plain(value) {
  if (value == null || typeof value !== "object") return value;
  if (typeof value.toMillis === "function" || value instanceof Date || typeof value._seconds === "number") {
    return { seconds: seconds(value) };
  }
  if (Array.isArray(value)) return value.map(plain);
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plain(inner)]));
}

export function publicOrderView(id, data, submittedPhone = "") {
  const onFile = normalizePhone(data.customerPhone);
  const view = plain(data);
  PRIVATE_FIELDS.forEach(field => delete view[field]);
  return {
    id,
    ...view,
    phoneOnFile: Boolean(onFile),
    phoneMatches: Boolean(onFile) && Boolean(submittedPhone) && onFile === submittedPhone
  };
}

async function recentOrders(db, restaurantId) {
  const base = db.collection("orders").where("restaurantId", "==", restaurantId);
  let snap;
  try {
    snap = await base.orderBy("createdAt", "desc").limit(RECENT_ORDER_LIMIT).get();
  } catch {
    // Composite index missing: same fallback the browser used.
    snap = await base.get();
  }
  return snap.docs.map(doc => ({ id: doc.id, data: doc.data() }))
    .sort((a, b) => recency(b.data) - recency(a.data))
    .slice(0, RECENT_ORDER_LIMIT);
}

export function createPublicOrdersRouter({ getFirestore, isReady, limiter }) {
  const router = express.Router();
  const guard = [limiter, (_req, res, next) => (isReady() ? next() : res.status(503).json({ success: false, error: "Service temporarily unavailable." }))];

  // Resolve an Order ID (ORD...) or a phone number to the latest matching order.
  router.post("/orders/lookup", ...guard, async (req, res) => {
    try {
      const value = String(req.body?.query || "").trim().slice(0, 40);
      if (!value) return res.status(400).json({ success: false, error: "Enter an Order ID or phone number." });
      const orders = getFirestore().collection("orders");
      let docs;
      if (/^ORD/i.test(value)) {
        docs = (await orders.where("orderId", "==", value).limit(5).get()).docs;
      } else {
        const phone = normalizePhone(value);
        if (phone.length < 10) return res.json({ success: true, found: false });
        const variants = [...new Set([value, phone, `91${phone}`, `+91${phone}`])];
        docs = (await orders.where("customerPhone", "in", variants).limit(20).get()).docs;
      }
      const latest = docs.map(doc => ({ id: doc.id, data: doc.data() }))
        .sort((a, b) => seconds(b.data.createdAt) - seconds(a.data.createdAt))[0];
      if (!latest) return res.json({ success: true, found: false });
      res.json({ success: true, found: true, id: latest.id, restaurantId: latest.data.restaurantId || "" });
    } catch (error) {
      console.error("public order lookup failed:", error.message);
      res.status(500).json({ success: false, error: "Could not look up the order. Please try again." });
    }
  });

  // The open (unpaid) order on a table, or a specific order by its public id,
  // for the QR ordering page.
  router.post("/restaurants/:restaurantId/table-order", ...guard, async (req, res) => {
    try {
      const restaurantId = String(req.params.restaurantId || "").trim();
      if (!restaurantId || restaurantId.includes("/")) return res.status(400).json({ success: false, error: "Invalid restaurant." });
      const db = getFirestore();
      const restaurant = await db.doc(`restaurants/${restaurantId}`).get();
      if (!restaurant.exists) return res.status(404).json({ success: false, error: "Restaurant not found." });

      const { tableNo = "", phone = "", orderId = "" } = req.body || {};
      const submittedPhone = normalizePhone(phone);
      const rows = await recentOrders(db, restaurantId);

      let match = null;
      const publicId = String(orderId || "").trim();
      if (publicId) {
        match = rows.find(row => row.id === publicId || String(row.data.orderId || "") === publicId) || null;
      } else if (String(tableNo).trim()) {
        match = rows.find(row =>
          padTable(row.data.tableNo || row.data.tableNumber) === padTable(tableNo) && isActiveUnpaid(row.data)) || null;
      }
      res.json({ success: true, order: match ? publicOrderView(match.id, match.data, submittedPhone) : null });
    } catch (error) {
      console.error("public table-order lookup failed:", error.message);
      res.status(500).json({ success: false, error: "Could not check the table. Please try again." });
    }
  });

  return router;
}
