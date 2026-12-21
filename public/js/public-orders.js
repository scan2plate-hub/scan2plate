/* =========================================================
   CUSTOMER ORDER ACCESS

   A customer's browser no longer queries the orders collection.
   It holds a reference to the order it placed itself, and asks the
   backend for anything else. The answers carry no names or phones.
========================================================= */
import { DEFAULT_BACKEND_URL } from "./common.js?v=s2p-3a1f39ae1dea";

const BASE = `${DEFAULT_BACKEND_URL}/api/public/orders`;
const OWN_ORDERS_KEY = "scan2plate_my_orders";
const KEEP_MS = 24 * 60 * 60 * 1000;

export class OrderServiceError extends Error {
  constructor(message, { code = "failed", status = 0, unreachable = false } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    // True when we got no answer at all, as opposed to an answer of "no".
    // Callers may carry on without the check for the first, never the second.
    this.unreachable = unreachable;
  }
}

async function ask(path, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${BASE}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const data = await response.json().catch(() => null);
    if (response.ok && data?.ok) return data;
    throw new OrderServiceError(data?.error || "The order service is not responding. Please try again.", {
      code: data?.code || "failed",
      status: response.status,
      unreachable: !data?.code || response.status >= 500
    });
  } catch (error) {
    if (error instanceof OrderServiceError) throw error;
    throw new OrderServiceError("The order service is not responding. Please try again.", { unreachable: true });
  } finally {
    clearTimeout(timer);
  }
}

/** The host sleeps when idle, so start it while the customer reads the menu. */
export function wakeOrderService() {
  fetch(`${DEFAULT_BACKEND_URL}/health`, { cache: "no-store" }).catch(() => {});
}

export const tableStatus = (details, timeoutMs = 12000) => ask("table-status", details, timeoutMs);
export const addItemsToBill = (details, timeoutMs = 60000) => ask("add-items", details, timeoutMs);
export async function trackOrder(search, timeoutMs = 60000) {
  const { order } = await ask("track", { search }, timeoutMs);
  return hydrateOrder(order);
}

/** Dates cross the network as numbers; the pages expect Firestore's shape. */
export function hydrateOrder(order = {}) {
  const stamp = ms => (ms ? { seconds: Math.floor(ms / 1000), toDate: () => new Date(ms) } : null);
  return { ...order, createdAt: stamp(order.createdAtMs), updatedAt: stamp(order.updatedAtMs) };
}

/* ---------- the orders placed from this phone ---------- */
function readOwn() {
  try {
    const list = JSON.parse(localStorage.getItem(OWN_ORDERS_KEY) || "[]");
    return Array.isArray(list) ? list.filter(entry => entry?.orderId && entry?.docId && Date.now() - entry.at < KEEP_MS) : [];
  } catch { return []; }
}

export function rememberOrder(orderId, docId) {
  try { localStorage.setItem(OWN_ORDERS_KEY, JSON.stringify([{ orderId, docId, at: Date.now() }, ...readOwn().filter(entry => entry.orderId !== orderId)].slice(0, 20))); }
  catch { /* private browsing: tracking falls back to the order service */ }
}

export function ownDocId(orderId) {
  return readOwn().find(entry => entry.orderId === orderId)?.docId || "";
}
