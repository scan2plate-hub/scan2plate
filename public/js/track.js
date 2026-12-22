import { db } from "./firebase.js?v=s2p-30c2bbfa808e";
import {
  doc,
  getDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { calculateOrderTotals, installAppSafety, withTimeout, registerCleanup, guardedAction } from "./common.js?v=s2p-30c2bbfa808e";
import { ownDocId, trackOrder } from "./public-orders.js?v=s2p-30c2bbfa808e";

installAppSafety({ pageName: "Track Order", stuckTimeoutMs: 15000 });

const searchInput = document.getElementById("searchInput");
const trackBtn = document.getElementById("trackBtn");
const resultWrap = document.getElementById("trackResult");
const stickyRefreshBtn = document.getElementById("stickyRefreshBtn");
const stickyHelpBtn = document.getElementById("stickyHelpBtn");

const POLL_MS = 15000;
const FINISHED = new Set(["completed", "served", "delivered", "cancelled", "rejected"]);

let unsubscribeOrder = null;
let pollTimer = null;
let trackingRun = 0;
let currentOrder = null;
let restaurantDetails = { id: null, name: "Restaurant", phone: "", taxPercent: 0 };

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function money(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
  }).format(Number(value || 0));
}

function formatDate(timestamp) {
  if (!timestamp) return "Waiting for an update";
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "Waiting for an update" : date.toLocaleString();
}

function preferredRestaurantContact(data = {}) {
  return String(
    data.restaurantHelpNumber ||
    data.restaurantPhone ||
    data.phone ||
    data.kitchenWhatsapp ||
    data.kitchenWhatsApp ||
    ""
  ).trim();
}

function normalStatus(value) {
  const status = String(value || "pending").toLowerCase();
  return status === "served" ? "completed" : status;
}

function statusLabel(order) {
  const status = normalStatus(order.status);
  const confirmation = String(order.restaurantConfirmationStatus || "").toLowerCase();
  if (confirmation === "pending_confirmation") return "Pending restaurant confirmation";
  if (status === "confirmed") return "Order confirmed";
  if (status === "scheduled") return "Scheduled for preparation";
  if (status === "ready_for_pickup") return "Ready for pickup";
  if (status === "ready_for_dispatch") return "Ready for dispatch";
  if (status === "out_for_delivery") return "Out for delivery";
  if (status === "delivered") return "Delivered";
  if (status === "customer_arrived") return "Customer arrived";
  const labels = {
    pending: "Order placed",
    accepted: "Order accepted",
    preparing: "Preparing your food",
    ready: "Order ready",
    completed: "Completed",
    cancelled: "Order cancelled",
    rejected: "Order rejected"
  };
  return labels[status] || "Order placed";
}

function etaMessage(order) {
  const status = normalStatus(order.status);
  const eta = Number(order.etaMinutes);

  if (status === "preparing") return "Your food is being prepared.";
  if (status === "ready") return "Please collect/receive your order.";
  if (status === "completed") return "Your order is complete. Thank you for dining with us.";
  if (status === "cancelled" || status === "rejected") return "Please contact the restaurant for help with this order.";
  if (Number.isFinite(eta) && eta > 0) return `Estimated time: about ${eta} minutes.`;
  return "Your order has been placed and is waiting for the restaurant.";
}

function timelineHtml(order) {
  const type = String(order.orderType || order.orderMode || "").toLowerCase();
  const delivery = type === "delivery";
  const takeaway = type === "takeaway";
  const scheduled = ["preorder_dine_in", "preorder", "scheduled"].includes(type);
  const steps = delivery
    ? ["pending", "confirmed", "preparing", "ready_for_dispatch", "out_for_delivery", "delivered"]
    : takeaway
      ? ["pending", "confirmed", "preparing", "ready_for_pickup", "completed"]
      : scheduled
        ? ["pending", "confirmed", "scheduled", "preparing", "ready", "completed"]
        : ["pending", "accepted", "preparing", "ready", "completed"];
  const labels = delivery
    ? ["Pending", "Confirmed", "Preparing", "Dispatch", "On the way", "Delivered"]
    : takeaway
      ? ["Pending", "Confirmed", "Preparing", "Ready", "Picked Up"]
      : scheduled
        ? ["Pending", "Confirmed", "Scheduled", "Preparing", "Ready", "Completed"]
        : ["Order Placed", "Accepted", "Preparing", "Ready", "Completed"];
  const current = normalStatus(order.status);
  const currentIndex = steps.indexOf(current);
  const isException = current === "cancelled" || current === "rejected";

  return `
    <div class="status-timeline" aria-label="Order status timeline">
      ${steps.map((step, index) => {
        const state = !isException && index < currentIndex ? "done" :
          !isException && index === currentIndex ? "current" : "";
        return `<div class="timeline-step ${state}">
          <span class="timeline-dot">${index + 1}</span>
          <span>${labels[index]}</span>
        </div>`;
      }).join("")}
    </div>
    ${isException ? `<p class="status-note exception">${escapeHtml(statusLabel(order))}. ${escapeHtml(etaMessage(order))}</p>` : ""}
  `;
}

function paymentHtml(order) {
  const isPaid = String(order.paymentStatus || "unpaid").toLowerCase() === "paid";
  return `
    <section class="track-section">
      <div class="section-heading"><h2>Payment Status</h2><span class="payment-badge ${isPaid ? "paid" : "unpaid"}">${isPaid ? "Paid" : "Unpaid"}</span></div>
      ${isPaid
        ? "<p class=\"muted\">Payment has been received.</p>"
        : "<p class=\"muted\">Pay at Counter, or use online payment when it is available.</p><button class=\"btn btn-outline\" type=\"button\" disabled>Pay Online (coming soon)</button>"}
    </section>
  `;
}

function orderIsActiveForAddon(order = {}) {
  const status = String(order.status || "pending").toLowerCase();
  const payment = String(order.paymentStatus || "unpaid").toLowerCase();
  return payment !== "paid" && ["pending", "accepted", "preparing", "ready"].includes(status);
}

function orderMenuUrl(order = {}) {
  const params = new URLSearchParams();
  params.set("restaurantId", order.restaurantId || restaurantDetails.id || "");
  if (order.tableNo) params.set("table", order.tableNo);
  params.set("addToOrder", order.orderId || "");
  return `./index.html?${params.toString()}`;
}

function render(order) {
  const totals = calculateOrderTotals(order.items || [], restaurantDetails, order);
  order = { ...order, ...totals, taxPercentSnapshot: order.taxPercentSnapshot ?? totals.taxPercent };
  currentOrder = order;
  const items = Array.isArray(order.items) ? order.items : [];
  const status = normalStatus(order.status);
  const restaurantName = order.restaurantName || restaurantDetails.name;
  const contact = restaurantDetails.phone
    ? `<a href="tel:${encodeURIComponent(restaurantDetails.phone)}">${escapeHtml(restaurantDetails.phone)}</a>`
    : "Contact restaurant staff";

  resultWrap.innerHTML = `
    <article class="track-card card">
      <div class="order-title-row">
        <div>
          <p class="eyebrow">Live order tracking</p>
          <h1>Order ${escapeHtml(order.orderId || "")}</h1>
          <p class="muted">${escapeHtml(restaurantName)} · Table ${escapeHtml(order.tableNo || "-")}</p>
        </div>
        <span class="live-indicator"><i></i> Live</span>
      </div>

      <section class="track-section live-status">
        <p class="eyebrow">Live Status</p>
        <div class="status-display ${escapeHtml(status)}">${escapeHtml(statusLabel(order))}</div>
        <p class="status-note">${escapeHtml(etaMessage(order))}</p>
        ${timelineHtml(order)}
      </section>

      <div class="track-grid">
        <section class="track-section">
          <h2>Order Summary</h2>
          <dl class="summary-list">
            ${order.customerName ? `<div><dt>Customer</dt><dd>${escapeHtml(order.customerName)}</dd></div>` : ""}
            <div><dt>Order type</dt><dd>${escapeHtml(String(order.orderType || order.orderMode || "dine_in").replaceAll("_", " "))}</dd></div>
            <div><dt>Confirmation</dt><dd>${escapeHtml(String(order.restaurantConfirmationStatus || "pending").replaceAll("_", " "))}</dd></div>
            ${order.expectedArrivalTime ? `<div><dt>Expected time</dt><dd>${escapeHtml(order.expectedArrivalTime)}</dd></div>` : ""}
            ${order.tableNumber || order.tableNo ? `<div><dt>Table</dt><dd>${escapeHtml(order.tableNumber || order.tableNo)}</dd></div>` : ""}
            <div><dt>Order placed</dt><dd>${escapeHtml(formatDate(order.createdAt))}</dd></div>
            <div><dt>Last updated</dt><dd>${escapeHtml(formatDate(order.updatedAt))}</dd></div>
          </dl>
        </section>
        ${paymentHtml(order)}
      </div>

      <div class="track-grid">
        <section class="track-section">
          <h2>Items Ordered</h2>
          <div class="items-list">${items.length ? items.map(item => `
            <div class="item-row"><span>${escapeHtml(item.name || "Item")} <small>×${Number(item.qty || 1)}</small></span><strong>${money(Number(item.price || 0) * Number(item.qty || 1))}</strong></div>
          `).join("") : "<p class=\"muted\">No item details available.</p>"}</div>
        </section>
        <section class="track-section">
          <h2>Bill Summary</h2>
          <dl class="summary-list bill-list">
            <div><dt>Items total</dt><dd>${money(order.itemsTotal)}</dd></div>
            <div><dt>Tax</dt><dd>${money(order.tax)}</dd></div>
            ${Number(order.deliveryFee || 0) ? `<div><dt>Delivery fee</dt><dd>${money(order.deliveryFee)}</dd></div>` : ""}
            <div><dt>Amount paid</dt><dd>${money(order.amountPaid || order.paidAmount || 0)}</dd></div>
            <div><dt>Remaining</dt><dd>${money(order.remainingAmount || 0)}</dd></div>
            <div class="grand-total"><dt>Grand total</dt><dd>${money(order.grandTotal)}</dd></div>
          </dl>
        </section>
      </div>

      <section class="track-section help-section">
        <h2>Help / Restaurant Contact</h2>
        <p>${contact}</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
          ${orderIsActiveForAddon(order) ? `<a class="btn btn-primary" href="${escapeHtml(orderMenuUrl(order))}">Add More Items</a>` : ""}
          <a class="btn btn-outline" href="./bill.html?orderId=${encodeURIComponent(order.orderId || "")}${order.id ? `&docId=${encodeURIComponent(order.id)}` : ""}">View Bill</a>
          ${restaurantDetails.phone ? `<a class="btn btn-outline" href="tel:${encodeURIComponent(restaurantDetails.phone)}">Call Staff</a>` : ""}
        </div>
      </section>
    </article>
  `;
}

function showLoading(message = "Finding your order…") {
  resultWrap.innerHTML = `<div class="track-message loading"><span class="loading-spinner"></span>${escapeHtml(message)}</div>`;
}

function showError(message) {
  resultWrap.innerHTML = `<div class="track-message error">${escapeHtml(message)}</div>`;
}

function stopTracking() {
  trackingRun += 1;
  clearTimeout(pollTimer);
  pollTimer = null;
  if (unsubscribeOrder) {
    unsubscribeOrder();
    unsubscribeOrder = null;
  }
  currentOrder = null;
}

async function loadRestaurantDetails(restaurantId) {
  if (!restaurantId || restaurantDetails.id === restaurantId) return;
  restaurantDetails = { id: restaurantId, name: "Restaurant", phone: "", taxPercent: 0 };
  try {
    const settings = await withTimeout(getDoc(doc(db, "restaurants", restaurantId, "settings", "general")), 12000, "Restaurant settings timed out.");
    const root = await withTimeout(getDoc(doc(db, "restaurants", restaurantId)), 12000, "Restaurant details timed out.");
    const rootData = root.exists() ? root.data() : {};
    if (settings.exists()) {
      const data = settings.data();
      restaurantDetails.name = data.restaurantName || rootData.restaurantName || restaurantDetails.name;
      restaurantDetails.phone = preferredRestaurantContact(data) || preferredRestaurantContact(rootData);
      restaurantDetails.taxPercent = Number(data.taxPercent || 0);
    } else {
      restaurantDetails.name = rootData.restaurantName || restaurantDetails.name;
      restaurantDetails.phone = preferredRestaurantContact(rootData);
      restaurantDetails.taxPercent = Number(rootData.taxPercent || 0);
    }
  } catch (error) {
    console.warn("Restaurant contact could not load:", error);
  }
}

/* The phone that placed the order holds its document reference, so it gets
   true live updates and works without the order service. */
function followOwnOrder(docId, run) {
  return new Promise(resolve => {
    unsubscribeOrder = registerCleanup(onSnapshot(doc(db, "orders", docId), async snapshot => {
      if (run !== trackingRun) return;
      if (!snapshot.exists()) { resolve(false); return; }
      const order = { id: snapshot.id, ...snapshot.data() };
      await loadRestaurantDetails(order.restaurantId);
      if (run !== trackingRun) return;
      render(order);
      resolve(true);
    }, error => {
      console.warn("Live tracking unavailable:", error?.code || error);
      resolve(false);
    }));
  });
}

/* Everybody else sees the same order without the customer's details. */
async function followByLookup(value, run) {
  const order = await trackOrder(value);
  if (run !== trackingRun) return;
  await loadRestaurantDetails(order.restaurantId);
  if (run !== trackingRun) return;
  render(order);
  scheduleLookup(order.orderId || value, run, order.status);
}

function scheduleLookup(value, run, status) {
  if (FINISHED.has(String(status || "").toLowerCase())) return;
  pollTimer = setTimeout(async () => {
    if (run !== trackingRun) return;
    if (document.hidden) { scheduleLookup(value, run, status); return; }
    try {
      const order = await trackOrder(value);
      if (run !== trackingRun) return;
      render(order);
      scheduleLookup(value, run, order.status);
    } catch (error) {
      // One missed refresh is not worth replacing a readable order with an error.
      console.warn("Order refresh skipped:", error.message);
      scheduleLookup(value, run, status);
    }
  }, POLL_MS);
}

async function beginTracking(searchTerm) {
  const value = String(searchTerm || "").trim();
  if (!value) {
    showError("Enter an Order ID or phone number to track an order.");
    return;
  }

  stopTracking();
  const run = trackingRun;
  showLoading("Finding your order… The first search can take up to a minute.");
  trackBtn.disabled = true;

  try {
    const docId = ownDocId(value);
    if (docId && await followOwnOrder(docId, run)) return;
    if (run !== trackingRun) return;
    await followByLookup(value, run);
  } catch (error) {
    if (run !== trackingRun) return;
    showError(error?.message || "Unable to find this order right now. Please try again.");
  } finally {
    trackBtn.disabled = false;
  }
}

trackBtn.addEventListener("click", () => guardedAction(trackBtn, () => beginTracking(searchInput.value), {
  loadingText: "Tracking...",
  timeoutMs: 75000,
  errorMessage: false
}));
searchInput.addEventListener("keydown", event => {
  if (event.key === "Enter") guardedAction(trackBtn, () => beginTracking(searchInput.value), {
    loadingText: "Tracking...",
    timeoutMs: 75000,
    errorMessage: false
  });
});

stickyRefreshBtn?.addEventListener("click", () => {
  if (currentOrder) render(currentOrder);
  else beginTracking(searchInput.value);
});

stickyHelpBtn?.addEventListener("click", () => {
  document.querySelector(".help-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
});

window.addEventListener("beforeunload", stopTracking);

const orderIdFromUrl = new URLSearchParams(window.location.search).get("orderId");
if (orderIdFromUrl) {
  searchInput.value = orderIdFromUrl;
  beginTracking(orderIdFromUrl);
}
