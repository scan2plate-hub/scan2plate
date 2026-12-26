import { auth } from "./firebase.js?v=s2p-8eea3849a4f8";
import {
  onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { PRODUCTS, getProduct, isLaunched, MONTHLY_PRICE_PAISE } from "./products-catalog.js?v=s2p-8eea3849a4f8";
import { dashboardRouteFor } from "./dashboard-routes.js?v=s2p-8eea3849a4f8";
import { getBackendBaseUrl } from "./common.js?v=s2p-8eea3849a4f8";
import { labSubscription } from "./lab-subscription-core.js?v=s2p-8eea3849a4f8";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const rupees = paise => `₹${(paise / 100).toLocaleString("en-IN")}`;

async function api(method, path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/platform${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function friendlyAuthError(error) {
  const code = String(error?.code || "");
  if (/invalid-credential|wrong-password|user-not-found/.test(code)) return "Incorrect email or password.";
  if (/email-already-in-use/.test(code)) return "An account with this email already exists. Sign in instead.";
  if (/weak-password/.test(code)) return "Use a password of at least 6 characters.";
  if (/invalid-email/.test(code)) return "Enter a valid email address.";
  if (/too-many-requests/.test(code)) return "Too many attempts. Please wait a few minutes and try again.";
  if (/network/.test(code)) return "Network problem. Check your connection and try again.";
  return error?.message || "Something went wrong. Please try again.";
}

/* ---------- subscription wording ---------- */
function labView(business) {
  const sub = labSubscription({ status: business.status, subscriptionStatus: business.subscriptionStatus, billingState: business.billingState, planExpiryDate: business.planExpiryDate, trialEndsOn: business.trialEndsOn });
  const labels = { suspended: ["Suspended", "bad"], awaiting_payment: ["Payment required", "warn"], lapsed: ["Ended (read-only)", "bad"], grace: ["Grace period", "warn"], renewal_due: ["Renew soon", "warn"], trial: ["Trial", "ok"], active: ["Active", "ok"] };
  const [label, tone] = labels[sub.state] || ["Active", "ok"];
  return { label, tone };
}
function subscriptionView(business) {
  // A laboratory keeps working through its grace period and can still read and export its records after the plan ends,
  // so it opens its own screen (which explains the state and offers renewal) instead of going straight to the renew page.
  if (String(business.businessType).toLowerCase() === "laboratory") return labView(business);
  if (business.billingState === "awaiting_first_payment") return { label: "Payment required", tone: "warn" };
  const status = String(business.subscriptionStatus || "").toLowerCase();
  const expiry = business.planExpiryDate ? new Date(business.planExpiryDate) : null;
  const lapsed = expiry && !Number.isNaN(expiry.getTime()) && expiry.getTime() + 86_399_000 < Date.now();
  if (["suspended"].includes(String(business.status).toLowerCase()) || status === "suspended") return { label: "Suspended", tone: "bad" };
  if (status === "expired" || lapsed) return { label: "Expired", tone: "bad" };
  if (["active", "trial"].includes(status)) return { label: status === "trial" ? "Trial" : "Active", tone: "ok" };
  return { label: status ? status[0].toUpperCase() + status.slice(1) : "Active", tone: status ? "warn" : "ok" };
}

/* ---------- opening a business ----------
   The existing dashboards read the active business from the same local
   session login.js writes. Writing it here, for the business the owner
   chose, is what lets one login open any of their businesses. The backend
   re-checks the caller's membership on every call regardless. */
const PAYMENT_LABELS = ["Payment required", "Expired", "Suspended"];
const needsPayment = business => PAYMENT_LABELS.includes(subscriptionView(business).label);

function openSession(business) {
  const user = auth.currentUser;
  const session = {
    uid: user.uid, email: user.email || "", name: "",
    // renew.html reads only restaurantId; "expired" keeps every other screen shut.
    role: needsPayment(business) ? "expired" : (business.role === "owner" ? "admin" : business.role),
    restaurantId: business.id, permissions: [], assignedSection: "", assignedTable: "", kitchenAccess: false
  };
  localStorage.setItem("scan2plate_user", JSON.stringify(session));
  localStorage.setItem("scan2serve_user", JSON.stringify(session));
  localStorage.setItem("scan2plate_last_restaurant_id", business.id);
}

function openDashboard(business) {
  openSession(business);
  window.location.assign(needsPayment(business) ? "./renew.html" : dashboardRouteFor(business.businessType, business.createdAsProduct ? business.productId : ""));
}

function manageSubscription(business) {
  openSession({ ...business, billingState: "awaiting_first_payment" });
  window.location.assign("./renew.html");
}

/* ---------- rendering ---------- */
let businesses = [];

function renderBusinesses() {
  const grid = $("businessGrid");
  if (!businesses.length) {
    grid.innerHTML = `<div class="mb-card" style="grid-column:1/-1;text-align:center">
      <h3>No business yet</h3>
      <p class="mb-meta">Add your first business application to get started. Each one is ${rupees(MONTHLY_PRICE_PAISE)}/month, inclusive of GST.</p>
      <button class="mb-btn" type="button" data-add>+ Add business</button></div>`;
    return;
  }
  grid.innerHTML = businesses.map(b => {
    const product = getProduct(b.productId);
    const sub = subscriptionView(b);
    const expiry = b.planExpiryDate ? new Date(b.planExpiryDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
    const canManage = b.role === "owner";
    return `<article class="mb-card" data-id="${esc(b.id)}">
      <h3>${esc(b.name)}</h3>
      <p class="mb-meta">${esc(product?.name || b.productId)}${b.city ? ` · ${esc(b.city)}` : ""}</p>
      <div class="mb-row"><span>Subscription</span><span class="mb-badge ${sub.tone}">${esc(sub.label)}</span></div>
      <div class="mb-row"><span>Valid until</span><strong>${esc(expiry)}</strong></div>
      <div class="mb-row"><span>Branches</span><strong>${b.branchCount}</strong></div>
      <div class="mb-row"><span>Your role</span><strong>${esc(b.role)}</strong></div>
      <div class="mb-actions">
        <button class="mb-btn" type="button" data-open>Open Dashboard</button>
        ${canManage ? `<button class="mb-btn ghost" type="button" data-subscribe>Manage Subscription</button>` : ""}
        ${canManage && !needsPayment(b) ? `<button class="mb-btn ghost" type="button" data-devices>Devices &amp; printers</button>` : ""}
      </div></article>`;
  }).join("");
}

async function loadBusinesses() {
  $("listMsg").textContent = "Loading your businesses…";
  try {
    businesses = (await api("GET", "/me/businesses")).businesses;
    $("listMsg").textContent = "";
    renderBusinesses();
  } catch (error) {
    // Existing restaurants and hotels can always open their panel through the original admin login,
    // which does not depend on this page's server route.
    const msg = $("listMsg");
    msg.textContent = `${error.message} The server may be starting up; please retry in a moment. `;
    const link = document.createElement("a");
    link.href = "/admin-login.html";
    link.textContent = "Open your restaurant or hotel panel with the admin login instead.";
    msg.appendChild(link);
  }
}

/* ---------- add business ---------- */
function fillProducts() {
  $("addProduct").innerHTML = PRODUCTS.map(p =>
    `<option value="${esc(p.id)}" ${isLaunched(p.id) ? "" : "disabled"}>${esc(p.name)}${isLaunched(p.id) ? "" : " — coming soon"}</option>`).join("");
  $("addProduct").value = PRODUCTS.find(p => isLaunched(p.id))?.id || "";
}

function openAdd() { $("addMsg").textContent = ""; $("addForm").reset(); fillProducts(); $("addModal").classList.add("open"); $("addName").focus(); }
function closeAdd() { $("addModal").classList.remove("open"); }

$("addBusinessBtn").addEventListener("click", openAdd);
$("addCancel").addEventListener("click", closeAdd);
$("addModal").addEventListener("click", event => { if (event.target === $("addModal")) closeAdd(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") closeAdd(); });
$("businessGrid").addEventListener("click", event => {
  if (event.target.closest("[data-add]")) return openAdd();
  const card = event.target.closest("[data-id]");
  const business = card && businesses.find(b => b.id === card.dataset.id);
  if (!business) return;
  if (event.target.closest("[data-open]")) openDashboard(business);
  if (event.target.closest("[data-subscribe]")) manageSubscription(business);
  if (event.target.closest("[data-devices]")) { openSession(business); window.location.assign("./devices.html"); }
});

$("addForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("addSubmit");
  $("addMsg").textContent = "";
  button.disabled = true; button.textContent = "Creating…";
  try {
    const result = await api("POST", "/businesses", {
      productId: $("addProduct").value, name: $("addName").value, city: $("addCity").value, phone: $("addPhone").value
    });
    closeAdd();
    await loadBusinesses();
    const created = businesses.find(b => b.id === result.business.id);
    if (created) manageSubscription(created);       // a new business starts at "buy the subscription"
  } catch (error) {
    $("addMsg").textContent = error.message;
  } finally {
    button.disabled = false; button.textContent = "Create business";
  }
});

/* ---------- sign in / up ---------- */
function authCredentials() {
  const email = $("authEmail").value.trim().toLowerCase(), password = $("authPassword").value;
  if (!email || !password) throw new Error("Enter your email and password.");
  return { email, password };
}
async function runAuth(action) {
  $("authMsg").className = "mb-msg"; $("authMsg").textContent = "";
  try { await action(); } catch (error) { $("authMsg").textContent = friendlyAuthError(error); }
}
$("authForm").addEventListener("submit", event => { event.preventDefault(); runAuth(async () => { const { email, password } = authCredentials(); await signInWithEmailAndPassword(auth, email, password); }); });
$("signUpBtn").addEventListener("click", () => runAuth(async () => { const { email, password } = authCredentials(); await createUserWithEmailAndPassword(auth, email, password); }));
$("resetBtn").addEventListener("click", () => runAuth(async () => {
  const email = $("authEmail").value.trim().toLowerCase();
  if (!email) throw new Error("Enter your email first, then choose Forgot password.");
  await sendPasswordResetEmail(auth, email);
  $("authMsg").className = "mb-msg ok"; $("authMsg").textContent = "Password reset link sent. Check your inbox.";
}));
$("signOutBtn").addEventListener("click", async () => {
  await signOut(auth);
  for (const key of ["scan2plate_user", "scan2serve_user", "scan2plate_last_restaurant_id"]) localStorage.removeItem(key);
});

onAuthStateChanged(auth, user => {
  $("authView").classList.toggle("hidden", Boolean(user));
  $("appView").classList.toggle("hidden", !user);
  $("userBar").classList.toggle("hidden", !user);
  if (user) { $("userEmail").textContent = user.email || ""; loadBusinesses(); }
  else { businesses = []; $("businessGrid").innerHTML = ""; }
});
