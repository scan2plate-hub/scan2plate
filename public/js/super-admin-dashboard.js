import { auth, db } from "./firebase.js?v=s2p-446523fef143";
import { mergeRestaurantProfile, ownerEmailOf, ownerNameOf } from "./restaurant-private.js?v=s2p-446523fef143";
import { signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, getDocs, getDoc, updateDoc, setDoc, doc, addDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { escapeHtml, fmtCurrency } from "./common.js?v=s2p-446523fef143";
import { mountSafeReset } from "./safe-reset.js?v=s2p-446523fef143";

const $ = selector => document.querySelector(selector);
const logoutBtn = $("#logoutBtn");
const restaurantRows = $("#restaurantRows");
const recentRestaurants = $("#recentRestaurants");
const planSummary = $("#planSummary");
const onboardingRows = $("#onboardingRows");
const summaryCards = $("#summaryCards");
const adminAlerts = $("#adminAlerts");
const modal = $("#restaurantModal");
const modalBody = $("#restaurantModalBody");
const renewalModal = $("#renewalModal");
let renewingRestaurant = null;
// The real plan catalogue. Everything below used to price from three hardcoded
// tiers in localStorage, so the Plans page, the renewal modal and the pricing
// a customer actually paid could all disagree.
let subscriptionPlans = [];
let subscriptionRows = [];
const storageKey = "scan2plate_super_settings";
const legacyStorageKey = "scan2plate_super_admin_settings";
const defaultSuperSettings = { companyName:"Scan2Plate", supportPhone:"", supportEmail:"", aiHelpEnabled:"true", aiProvider:"openai", aiModel:"gpt-4o-mini", dailyAiLimitBasic:20, dailyAiLimitAdvanced:100 };
let superSettings = { ...defaultSuperSettings };
let restaurants = [];
let orders = [];
let supportTickets = [];
let superResetMountedFor = "";

const session = (() => {
  try {
    return JSON.parse(localStorage.getItem("scan2serve_super_admin") || localStorage.getItem("scan2plate_super_admin") || "{}");
  } catch {
    return {};
  }
})();
if (session.role !== "super_admin") window.location.href = "./admin-login.html";
$("#superAdminName").textContent = session.name || session.email || "Super Admin";

// The one price the platform actually charges: Rs 499 per business per month, inclusive of GST
// (the backend charges 49,900 paise). It is the fallback only; a plan in the
// Subscription Plans catalogue, when one matches, takes precedence. The old
// Basic/Advance/Enterprise prices that used to live here were never charged.
const PLATFORM_MONTHLY_PRICE = 499;
const normalizePlan = value => ({ pro: "advance", premium: "enterprise" }[String(value || "").toLowerCase()] || String(value || "basic").toLowerCase());
const dateFrom = value => { if (!value) return null; if (value.toDate) return value.toDate(); if (typeof value.seconds === "number") return new Date(value.seconds * 1000); const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date; };
const dateLabel = value => { const date = dateFrom(value); return date ? date.toLocaleDateString("en-IN") : "—"; };
// Expiry reads BOTH date fields. The Razorpay webhook writes planExpiryDate
// and expiryDate together, but older records and the manual Renew modal have
// only ever kept one reliably, so trusting a single field made a paid
// business look expired here while Subscriptions showed it active.
const isExpired = restaurant => { const expiry = dateFrom(restaurant.expiryDate || restaurant.planExpiryDate); return !!expiry && expiry.setHours(23,59,59,999) < Date.now(); };
// A live subscription outranks a stale date. This page predates the Razorpay
// system and looked only at `status` and a date, so a business the webhook had
// just marked subscriptionStatus "active" still showed as Expired — the two
// Super Admin screens disagreed about the same business. Where the webhook has
// spoken, its word wins; everything else falls back to the old fields exactly
// as before, so businesses that never used Razorpay are unaffected.
const effectiveStatus = restaurant => {
  const subscription = String(restaurant.subscriptionStatus || "").toLowerCase();
  if (["active", "trial"].includes(subscription) && !isExpired(restaurant)) return "active";
  if (["cancelled", "halted", "payment_failed", "paused"].includes(subscription) && !isExpired(restaurant)) return subscription === "payment_failed" ? "payment failed" : subscription;
  if (subscription === "expired") return "expired";
  return isExpired(restaurant) ? "expired" : String(restaurant.status || "active").toLowerCase();
};
const orderStats = restaurantId => { const matching = orders.filter(order => String(order.restaurantId || "") === restaurantId); return { count: matching.length, revenue: matching.filter(order => String(order.paymentStatus || "").toLowerCase() === "paid").reduce((sum, order) => sum + Number(order.grandTotal || 0), 0) }; };
// Legacy documents deliberately receive defaults in memory only.  This keeps the
// existing `restaurants` collection and every old restaurant document untouched.
const businessTypeOf = business => business.businessType || business.restaurantType || "Restaurant";
const orderModeOf = business => business.orderMode || "Table";
const panelTypeOf = business => business.panelType || "RestaurantAdmin";
const panelRouteFor = business => {
  const type = String(businessTypeOf(business)).toLowerCase();
  const routes = {
    cafe: "./cafe-token-panel.html",
    "street vendor": "./vendor-panel.html",
    hotel: "./hotel-room-panel.html",
    "cloud kitchen": "./cloud-kitchen-panel.html",
    "food court": "./food-court-panel.html",
    bakery: "./cafe-token-panel.html",
    "sweet shop": "./cafe-token-panel.html",
    dhaba: "./cafe-token-panel.html",
    "fast food": "./cafe-token-panel.html",
    "juice shop": "./cafe-token-panel.html",
    "tea stall": "./cafe-token-panel.html"
  };
  // The id MUST ride in the link. Without it the panel falls back to
  // whatever business this browser last signed into, so every row in the
  // table opened the same one — and a super admin's session clears the staff
  // session, so that fallback is never the business that was clicked.
  return `${routes[type] || "./admin-dashboard.html"}?restaurantId=${encodeURIComponent(business.id)}`;
};
const businessTypes = ["Restaurant","Cafe","Street Vendor","Hotel","Cloud Kitchen","Food Court","Bakery","Sweet Shop","Dhaba","Fast Food","Juice Shop","Tea Stall"];
function renderSuperReset() {
  const select = $("#superResetRestaurant"); const host = document.getElementById("superResetHost");
  if (!select || !host) return;
  const chosen = select.value || restaurants[0]?.id || "";
  select.innerHTML = restaurants.map(restaurant => `<option value="${escapeHtml(restaurant.id)}">${escapeHtml(restaurant.name || restaurant.restaurantName || restaurant.id)} (${escapeHtml(restaurant.id)})</option>`).join("");
  if (chosen) select.value = chosen;
  if (!select.dataset.bound) { select.dataset.bound = "true"; select.addEventListener("change", () => { superResetMountedFor = ""; host.innerHTML = ""; renderSuperReset(); }); }
  if (chosen && superResetMountedFor !== chosen) { host.innerHTML = ""; superResetMountedFor = chosen; mountSafeReset({ restaurantId: chosen, role: session.role, host, panelName: "Super Admin", defaultTokenReset: true, defaultTableReset: true }); }
}
function businessTypeConfig(value) {
  const type = String(value || "Restaurant").toLowerCase();
  const tokenTypes = ["cafe","street vendor","food court","bakery","sweet shop","dhaba","fast food","juice shop","tea stall"];
  const orderMode = tokenTypes.includes(type) ? "token" : type === "hotel" ? "room" : type === "cloud kitchen" ? "delivery" : "Table";
  const panelType = ({ cafe:"CafeToken", "street vendor":"VendorMobile", hotel:"HotelRoom", "cloud kitchen":"CloudKitchen", "food court":"FoodCourtToken", bakery:"CafeToken", "sweet shop":"CafeToken", dhaba:"CafeToken", "fast food":"CafeToken", "juice shop":"CafeToken", "tea stall":"CafeToken" })[type] || "RestaurantAdmin";
  return { businessType: value || "Restaurant", orderMode, panelType, qrMode: orderMode === "Table" ? "table" : orderMode === "room" ? "room" : "single", tokenEnabled: orderMode === "token" };
}

function renewalExpiry(months) { const date = new Date(); date.setMonth(date.getMonth() + Number(months || 1)); return date.toISOString().slice(0, 10); }
/** The plans a given business may be put on: its own type, plus any global plan. */
function renewalPlansFor(business) {
  const type = String(businessTypeOf(business) || "").trim().toLowerCase().replace(/\s+/g, "_");
  return subscriptionPlans.filter(plan => {
    if (plan.active === false) return false;
    const planType = String(plan.businessType || "").trim().toLowerCase();
    if (planType === "all" || planType === "") {
      const subset = Array.isArray(plan.businessTypes) ? plan.businessTypes.map(v => String(v).toLowerCase()) : [];
      return subset.length ? subset.includes(type) : true;
    }
    return planType === type;
  });
}

function renewalPriceFor(planId) {
  const plan = subscriptionPlans.find(item => item.id === planId);
  // No catalogue plan matches (a record on the old basic/advance/enterprise
  // vocabulary): bill the one real platform price, not an invented tier price.
  if (!plan) return PLATFORM_MONTHLY_PRICE;
  return Number(plan.monthlyPrice) || Math.round(Number(plan.yearlyPrice || 0) / 12);
}

function updateRenewalPreview() {
  const planId = $("#renewalPlan")?.value || "";
  const months = Number($("#renewalDuration")?.value || 1);
  if ($("#renewalExpiry")) $("#renewalExpiry").value = renewalExpiry(months);
  if ($("#renewalAmount")) $("#renewalAmount").value = fmtCurrency(renewalPriceFor(planId) * months);
}
function openRenewalModal(restaurant) {
  renewingRestaurant = restaurant;
  $("#renewalRestaurantInfo").innerHTML = `<div><strong>${escapeHtml(restaurant.name || restaurant.id)}</strong><span class="sa-sub">${escapeHtml(restaurant.id)} · ${escapeHtml(businessTypeOf(restaurant))} · Current plan: ${escapeHtml(restaurant.subscriptionPlanId ? (subscriptionPlans.find(p=>p.id===restaurant.subscriptionPlanId)?.name || restaurant.subscriptionPlanId) : normalizePlan(restaurant.plan))} · Expiry: ${escapeHtml(restaurant.expiryDate || restaurant.planExpiryDate || "—")}</span></div>`;
  // The dropdown used to be three fixed tiers regardless of business type, so a
  // hostel could be renewed onto a restaurant's price. It now lists the real
  // plans this business type is actually sold.
  const select = $("#renewalPlan");
  const available = renewalPlansFor(restaurant);
  if (select) {
    select.innerHTML = available.length
      ? available.map(plan => `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.name || plan.id)} — ${fmtCurrency(renewalPriceFor(plan.id))}/mo</option>`).join("")
      : `<option value="${escapeHtml(normalizePlan(restaurant.plan))}">${escapeHtml(normalizePlan(restaurant.plan))} (legacy)</option>`;
    const current = restaurant.subscriptionPlanId && available.some(plan => plan.id === restaurant.subscriptionPlanId)
      ? restaurant.subscriptionPlanId : (available[0]?.id || normalizePlan(restaurant.plan));
    select.value = current;
  }
  $("#renewalDuration").value = "1";
  updateRenewalPreview();
  renewalModal?.classList.add("open");
}
async function confirmRenewal() { if (!renewingRestaurant) return; const selectedPlan = $("#renewalPlan").value; const durationMonths = Number($("#renewalDuration").value || 1); const newExpiryDate = renewalExpiry(durationMonths); const amount = renewalPriceFor(selectedPlan) * durationMonths; const catalogued = subscriptionPlans.find(item => item.id === selectedPlan); const button = $("#confirmRenewalBtn"); const sourceCollection = renewingRestaurant.sourceCollection || "restaurants"; try { button.disabled=true; button.textContent="Renewing…"; await updateDoc(doc(db,sourceCollection,renewingRestaurant.id),{plan:catalogued?(renewingRestaurant.plan||"advance"):selectedPlan,subscriptionPlanId:catalogued?selectedPlan:(renewingRestaurant.subscriptionPlanId||""),subscriptionPlanName:catalogued?.name||"",status:"active",subscriptionStatus:"active",planStartDate:new Date().toISOString().slice(0,10),planExpiryDate:newExpiryDate,expiryDate:newExpiryDate,renewedAt:serverTimestamp(),updatedAt:serverTimestamp()}); await addDoc(collection(db,"restaurants",renewingRestaurant.id,"renewal_logs"),{restaurantId:renewingRestaurant.id,restaurantName:renewingRestaurant.name || renewingRestaurant.id,oldPlan:normalizePlan(renewingRestaurant.plan),newPlan:selectedPlan,oldExpiryDate:renewingRestaurant.planExpiryDate || renewingRestaurant.expiryDate || "",newExpiryDate,durationMonths,amount,renewedAt:serverTimestamp(),renewedBy:session.email || session.uid || "super_admin"}); renewalModal.classList.remove("open"); renewingRestaurant=null; await loadData(); alert("Plan renewed successfully"); } catch(error) { console.error("Renewal failed",error); alert("Could not renew plan: " + error.message); } finally { button.disabled=false; button.textContent="Confirm Renewal"; } }

logoutBtn?.addEventListener("click", async () => { localStorage.removeItem("scan2serve_super_admin"); localStorage.removeItem("scan2plate_super_admin"); await signOut(auth); window.location.href = "./admin-login.html"; });

function switchSection(name) {
  document.querySelectorAll(".sa-section").forEach(section => section.classList.toggle("active", section.id === `section-${name}`));
  document.querySelectorAll("[data-section-target]").forEach(button => button.classList.toggle("active", button.dataset.sectionTarget === name));
  const titles = { dashboard:["Dashboard","A clear view of your Scan2Plate business."], restaurants:["Businesses","Manage every business account in one place."], add:["Add Business","Create a new business with the existing onboarding flow."], qr:["QR Generator","Create print-ready QR links."], onboarding:["Onboarding Sheet","Review business setup details."], plans:["Plans","Plan performance and subscription mix."], reports:["Reports","Revenue and business performance."], support:["Support Tickets","Track AI Help tickets from restaurant owners."], settings:["Settings","Company-level display preferences."] };
  $("#pageTitle").textContent = titles[name]?.[0] || "Dashboard"; $("#pageSubtitle").textContent = titles[name]?.[1] || "";
}
document.querySelectorAll("[data-section-target]").forEach(button => button.addEventListener("click", () => switchSection(button.dataset.sectionTarget)));

function renderSummary() {
  const active = restaurants.filter(restaurant => effectiveStatus(restaurant) === "active");
  const inactive = restaurants.filter(restaurant => ["suspended", "expired"].includes(effectiveStatus(restaurant)));
  // Estimated recurring revenue: paying businesses only (not trials or staging), priced from the
  // plan catalogue when the business is on one, else the real Rs 499.
  const isPaying = r => String(r.subscriptionStatus || "").toLowerCase() === "active" && !r.staging && r.billingState !== "staging";
  const monthlyRevenue = active.filter(isPaying).reduce((sum, r) => sum + renewalPriceFor(r.subscriptionPlanId || r.planId || ""), 0);
  const trialing = restaurants.filter(r => String(r.subscriptionStatus || "").toLowerCase() === "trial" || r.staging || r.billingState === "staging").length;
  const failed = restaurants.filter(r => effectiveStatus(r) === "payment failed").length;
  const totalOrders = orders.length;
  const openTickets = supportTickets.filter(ticket => ["open", "in_progress"].includes(String(ticket.status || "open").toLowerCase())).length;
  const cards = [["Total Businesses",restaurants.length,"fa-store","totalRestaurants"],["Active Businesses",active.length,"fa-circle-check","activeRestaurants"],["Suspended / Expired",inactive.length,"fa-triangle-exclamation","inactiveRestaurants"],["Open Tickets",openTickets,"fa-headset","openTickets"],["Est. monthly revenue (incl. GST)",fmtCurrency(monthlyRevenue),"fa-indian-rupee-sign","monthlyRevenue"],["Trial / staging",trialing,"fa-flask","trialBusinesses"],["Payment failed",failed,"fa-circle-exclamation","paymentFailed"],["Total Orders",totalOrders,"fa-receipt","totalOrders"]];
  summaryCards.innerHTML = cards.map(([label,value,icon,id]) => `<div class="sa-stat"><div class="sa-stat-top"><span>${label}</span><span class="sa-stat-icon"><i class="fa-solid ${icon}"></i></span></div><b id="${id}">${value}</b><small>Across all businesses</small></div>`).join("");
}

function renderAlerts() {
  const expired = restaurants.filter(restaurant => effectiveStatus(restaurant) === "expired");
  const suspended = restaurants.filter(restaurant => effectiveStatus(restaurant) === "suspended");
  const trials = restaurants.filter(restaurant => { const expiry = dateFrom(restaurant.expiryDate); return String(restaurant.plan || "").toLowerCase() === "trial" && expiry && expiry - Date.now() < 7 * 86400000 && expiry > Date.now(); });
  const noMenu = restaurants.filter(restaurant => restaurant.menuItemCount === 0);
  const messages = [...expired.map(x => `Expired plan: ${x.name || x.id}`), ...trials.map(x => `Trial ending soon: ${x.name || x.id}`), ...suspended.map(x => `Suspended restaurant: ${x.name || x.id}`), ...noMenu.map(x => `No menu items: ${x.name || x.id}`)];
  adminAlerts.innerHTML = messages.length ? messages.slice(0,8).map(message => `<div class="sa-alert"><i class="fa-solid fa-bell"></i><span>${escapeHtml(message)}</span></div>`).join("") : `<div class="sa-empty"><i class="fa-solid fa-circle-check"></i>No expired plans, trials ending soon, or suspended restaurants.</div>`;
}

function renderRecent() { recentRestaurants.innerHTML = restaurants.length ? restaurants.slice(0,6).map(restaurant => { const stats=orderStats(restaurant.id); return `<div class="sa-report-row"><div><strong>${escapeHtml(restaurant.name || restaurant.id)}</strong><span class="sa-sub">${escapeHtml(restaurant.id)}</span></div><div style="text-align:right"><span class="sa-badge ${effectiveStatus(restaurant)}">${effectiveStatus(restaurant)}</span><span class="sa-sub">${stats.count} orders · ${fmtCurrency(stats.revenue)}</span></div></div>`; }).join("") : `<div class="sa-empty"><i class="fa-solid fa-store-slash"></i>No restaurants found.</div>`; }

function filteredRestaurants() {
  const text = $("#restaurantSearch")?.value.trim().toLowerCase() || ""; const plan = $("#planFilter")?.value || "all"; const status = $("#statusFilter")?.value || "all"; const sort = $("#restaurantSort")?.value || "newest";
  const list = restaurants.filter(restaurant => { const haystack = `${restaurant.name || ""} ${restaurant.id} ${ownerEmailOf(restaurant)}`.toLowerCase(); return (!text || haystack.includes(text)) && (plan === "all" || normalizePlan(restaurant.plan) === plan) && (status === "all" || effectiveStatus(restaurant) === status); });
  return list.sort((a,b) => sort === "name" ? String(a.name || a.id).localeCompare(String(b.name || b.id)) : sort === "revenue" ? orderStats(b.id).revenue - orderStats(a.id).revenue : (dateFrom(b.createdAt)?.getTime() || 0) - (dateFrom(a.createdAt)?.getTime() || 0));
}

function renderRestaurants() {
  const list = filteredRestaurants();
  const tableHeader = restaurantRows?.closest("table")?.querySelector("thead");
  if (tableHeader) tableHeader.innerHTML = "<tr><th>Restaurant ID</th><th>Restaurant Name</th><th>Owner Email</th><th>Plan</th><th>Status</th><th>Expiry Date</th><th>Business Type</th><th>Actions</th></tr>";
  restaurantRows.innerHTML = list.length ? list.map(business => { const plan = normalizePlan(business.plan); const status = effectiveStatus(business); const ownerEmail = ownerEmailOf(business) || "—"; const toggleAction = status === "suspended" ? "activate" : "suspend"; const toggleLabel = status === "suspended" ? "Enable" : "Disable"; return `<tr><td><span class="sa-id">${escapeHtml(business.id)}</span></td><td><span class="sa-restaurant">${escapeHtml(business.name || business.restaurantName || business.businessName || business.id)}</span></td><td>${escapeHtml(ownerEmail)}</td><td><span class="sa-badge ${plan}">${escapeHtml(plan)}</span></td><td><span class="sa-badge ${status}">${escapeHtml(status)}</span></td><td>${dateLabel(business.expiryDate || business.planExpiryDate)}</td><td>${escapeHtml(businessTypeOf(business))}</td><td><div class="sa-actions"><button class="sa-btn ghost" data-action="admin" data-id="${escapeHtml(business.id)}">Open Admin</button><button class="sa-btn ghost" data-action="renew" data-id="${escapeHtml(business.id)}">Renew</button><button class="sa-btn ghost" data-action="${toggleAction}" data-id="${escapeHtml(business.id)}">${toggleLabel}</button><button class="sa-btn ghost" data-action="qr" data-id="${escapeHtml(business.id)}">View QR</button><button class="sa-btn ghost" data-action="view" data-id="${escapeHtml(business.id)}">View</button></div></td></tr>`; }).join("") : `<tr><td colspan="8"><div class="sa-empty"><i class="fa-solid fa-magnifying-glass"></i>No restaurants found.</div></td></tr>`;
  restaurantRows.querySelectorAll("[data-action]").forEach(button => button.addEventListener("click", () => handleRestaurantAction(button.dataset.action, button.dataset.id)));
}

function renderOnboarding() { onboardingRows.innerHTML = restaurants.length ? restaurants.map(restaurant => `<tr><td><strong>${escapeHtml(restaurant.name || restaurant.id)}</strong><span class="sa-sub">${escapeHtml(restaurant.id)}</span></td><td>${escapeHtml(ownerNameOf(restaurant) || "—")}</td><td>${escapeHtml(restaurant.phone || "—")}</td><td>${escapeHtml(ownerEmailOf(restaurant) || "—")}</td><td>${escapeHtml(restaurant.address || "—")}</td><td>${escapeHtml(normalizePlan(restaurant.plan))}</td><td>${escapeHtml(restaurant.upiId || "—")}</td><td>${escapeHtml(restaurant.gstNumber || "—")}</td><td><span class="sa-badge ${effectiveStatus(restaurant)}">${effectiveStatus(restaurant)}</span></td></tr>`).join("") : `<tr><td colspan="9"><div class="sa-empty">No restaurants found.</div></td></tr>`; }

/**
 * Plan performance, read from the REAL catalogue.
 *
 * This page used to render three hardcoded tiers (Basic / Advance /
 * Enterprise) priced from localStorage, so a plan created in Subscription
 * Plans never appeared here and the prices shown were whatever happened to be
 * in that browser. It now reads `subscriptionPlans` — the same documents the
 * checkout charges against — grouped by business type, because the whole point
 * of the plan system is that a hostel and a tea stall are not priced alike.
 */
function renderPlans() {
  if (!planSummary) return;
  if (!subscriptionPlans.length) {
    planSummary.innerHTML = `<div class="sa-empty" style="grid-column:1/-1">
      No subscription plans yet. Create them in <strong>Subscription Plans</strong> — that is where pricing lives,
      and what both this page and the customer's checkout read.</div>`;
    return;
  }

  const subscribersFor = planId => subscriptionRows.filter(row => String(row.planId || "") === String(planId));
  const groups = new Map();
  subscriptionPlans.forEach(plan => {
    const key = String(plan.businessType || "all").toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(plan);
  });

  planSummary.innerHTML = [...groups.entries()].map(([type, plans]) => {
    const heading = type === "all" ? "All business types" : type.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    const cards = plans.map(plan => {
      const subscribers = subscribersFor(plan.id);
      // Only a subscription that is actually live counts as revenue. A
      // cancelled or expired one still has an amount on it.
      const live = subscribers.filter(row => ["active", "trial"].includes(String(row.status || "").toLowerCase()));
      const monthly = live.reduce((sum, row) => {
        const amount = Number(row.amount || 0);
        return sum + (String(row.billingCycle) === "yearly" ? amount / 12 : amount);
      }, 0);
      const features = Object.entries(plan.features || {}).filter(([, on]) => on !== false).slice(0, 4).map(([key]) => key);
      const prices = [
        Number(plan.monthlyPrice) > 0 ? `${fmtCurrency(plan.monthlyPrice)}<small style="font-size:12px;color:var(--sa-muted)"> / month</small>` : "",
        Number(plan.yearlyPrice) > 0 ? `<div class="sa-sub" style="margin-top:2px">${fmtCurrency(plan.yearlyPrice)} / year</div>` : ""
      ].filter(Boolean).join("");
      return `<article class="sa-plan ${plan.featured ? "featured" : ""}">
        <h3>${escapeHtml(plan.name || plan.id)}${plan.active === false ? ' <span class="sa-badge expired">Inactive</span>' : ""}</h3>
        <div class="sa-plan-price">${prices || "<small>No price set</small>"}</div>
        ${plan.description ? `<p class="sa-sub" style="margin:4px 0 0">${escapeHtml(plan.description)}</p>` : ""}
        <ul>${features.length ? features.map(f => `<li>${escapeHtml(PLAN_FEATURE_LABELS[f] || f)}</li>`).join("") : "<li>All features</li>"}</ul>
        <div class="sa-plan-meta"><span>${live.length} subscribed</span><strong>${fmtCurrency(Math.round(monthly))} / mo</strong></div>
      </article>`;
    }).join("");
    return `<div style="grid-column:1/-1;margin:14px 0 2px"><strong style="font-size:15px">${escapeHtml(heading)}</strong></div>${cards}`;
  }).join("");
}

const PLAN_FEATURE_LABELS = {
  qrOrdering: "QR Ordering", tableManagement: "Table Management", kitchen: "Kitchen Display",
  kot: "KOT / Kitchen", inventory: "Inventory", reports: "Reports", onlineOrders: "Online Orders",
  preOrder: "Pre-Orders", whatsapp: "WhatsApp Alerts", advancedReports: "Advanced Reports",
  hotelRooms: "Rooms", appointments: "Appointments"
};

function reportRows(entries) { return entries.length ? entries.map(([label,value]) => `<div class="sa-report-row"><span>${escapeHtml(label)}</span><strong>${fmtCurrency(value)}</strong></div>`).join("") : `<div class="sa-empty">No revenue yet.</div>`; }
function renderReports() { const thisMonth = new Date().toISOString().slice(0,7); const monthly = new Map(); orders.filter(order => String(order.paymentStatus || "").toLowerCase()==="paid").forEach(order => { const date=dateFrom(order.createdAt); if (!date) return; const key=date.toISOString().slice(0,7); monthly.set(key,(monthly.get(key)||0)+Number(order.grandTotal||0)); }); const byPlan = new Map(); restaurants.forEach(restaurant => { const plan=normalizePlan(restaurant.plan); byPlan.set(plan,(byPlan.get(plan)||0)+orderStats(restaurant.id).revenue); }); const byRestaurant = restaurants.map(restaurant => [restaurant.name || restaurant.id, orderStats(restaurant.id).revenue]).filter(([,value])=>value>0).sort((a,b)=>b[1]-a[1]).slice(0,10); $("#monthlyRevenueReport").innerHTML = reportRows([...monthly.entries()].sort((a,b)=>b[0].localeCompare(a[0])).slice(0,6)); $("#planRevenueReport").innerHTML = reportRows([...byPlan.entries()]); $("#restaurantRevenueReport").innerHTML = reportRows(byRestaurant); }

function ticketDateLabel(ticket) { return dateLabel(ticket.createdAt) === "—" ? dateLabel(ticket.updatedAt) : dateLabel(ticket.createdAt); }
function filteredSupportTickets() {
  const status = $("#ticketStatusFilter")?.value || "all";
  const priority = $("#ticketPriorityFilter")?.value || "all";
  return supportTickets.filter(ticket => {
    const ticketStatus = String(ticket.status || "open").toLowerCase();
    const ticketPriority = String(ticket.priority || "normal").toLowerCase();
    return (status === "all" || ticketStatus === status) && (priority === "all" || ticketPriority === priority);
  });
}
function renderSupportTickets() {
  const rows = $("#supportTicketRows");
  if (!rows) return;
  const list = filteredSupportTickets();
  rows.innerHTML = list.length ? list.map(ticket => `<tr><td><span class="sa-id">${escapeHtml(ticket.id)}</span></td><td><strong>${escapeHtml(ticket.restaurantName || ticket.restaurantId || "—")}</strong><span class="sa-sub">${escapeHtml(ticket.restaurantId || "—")}</span></td><td>${escapeHtml(String(ticket.problemText || "").slice(0, 90))}</td><td>${escapeHtml(ticket.pageName || "—")}</td><td><span class="sa-badge ${escapeHtml(ticket.status || "open")}">${escapeHtml(ticket.status || "open")}</span></td><td><span class="sa-badge ${escapeHtml(ticket.priority || "normal")}">${escapeHtml(ticket.priority || "normal")}</span></td><td>${ticketDateLabel(ticket)}</td><td><button class="sa-btn ghost" data-ticket-view="${escapeHtml(ticket.id)}">View details</button></td></tr>`).join("") : `<tr><td colspan="8"><div class="sa-empty"><i class="fa-solid fa-headset"></i>No support tickets found.</div></td></tr>`;
  rows.querySelectorAll("[data-ticket-view]").forEach(button => button.addEventListener("click", () => openSupportTicket(button.dataset.ticketView)));
}
function diagnosticRows(diagnostics = {}) {
  const backend = diagnostics.backendHealth || {};
  const rows = [
    ["Backend connected", backend.ok === true ? "Yes" : backend.ok === false ? "No" : "Not checked"],
    ["Restaurant ID found", diagnostics.currentRestaurantIdFound ? "Yes" : "No"],
    ["Internet", diagnostics.browserOnline ? "Online" : "Offline"],
    ["OCR key configured", backend.ocrKeyConfigured === true ? "Yes" : backend.ocrKeyConfigured === false ? "No" : "Not checked"],
    ["Page", diagnostics.currentPage || "—"]
  ];
  return rows.map(([label, value]) => `<div class="sa-report-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join("");
}
function openSupportTicket(ticketId) {
  const ticket = supportTickets.find(item => item.id === ticketId);
  const modal = $("#supportTicketModal");
  const body = $("#supportTicketModalBody");
  if (!ticket || !modal || !body) return;
  body.innerHTML = `<div class="sa-form-grid"><div><strong>${escapeHtml(ticket.restaurantName || ticket.restaurantId || "Restaurant")}</strong><p class="sa-sub">${escapeHtml(ticket.id)} · ${escapeHtml(ticket.pageName || "Unknown page")}</p><p><strong>Problem</strong></p><p>${escapeHtml(ticket.problemText || "—")}</p><p><strong>AI Answer</strong></p><p style="white-space:pre-wrap">${escapeHtml(ticket.aiAnswer || "—")}</p><p><strong>Diagnostics</strong></p>${diagnosticRows(ticket.diagnostics || {})}</div><div><label class="sa-sub">Status</label><select id="ticketStatusEdit" class="sa-select" style="width:100%"><option value="open">Open</option><option value="in_progress">In Progress</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select><label class="sa-sub" style="display:block;margin-top:12px">Priority</label><select id="ticketPriorityEdit" class="sa-select" style="width:100%"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select><label class="sa-sub" style="display:block;margin-top:12px">Internal note</label><textarea id="ticketInternalNote" class="sa-input" style="width:100%;height:120px;padding-top:10px">${escapeHtml(ticket.internalNote || "")}</textarea><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button id="saveTicketBtn" class="sa-btn" type="button">Save ticket</button><button id="resolveTicketBtn" class="sa-btn ghost" type="button">Mark resolved</button></div><p class="sa-sub">Owner: ${escapeHtml(ticket.ownerPhone || ticket.ownerEmail || "—")}</p></div></div>`;
  $("#ticketStatusEdit").value = ticket.status || "open";
  $("#ticketPriorityEdit").value = ticket.priority || "normal";
  $("#saveTicketBtn").onclick = () => updateSupportTicket(ticket.id, { status: $("#ticketStatusEdit").value, priority: $("#ticketPriorityEdit").value, internalNote: $("#ticketInternalNote").value });
  $("#resolveTicketBtn").onclick = () => updateSupportTicket(ticket.id, { status: "resolved", internalNote: $("#ticketInternalNote").value });
  modal.classList.add("open");
}
async function updateSupportTicket(ticketId, payload) {
  try {
    await updateDoc(doc(db, "supportTickets", ticketId), { ...payload, updatedAt: serverTimestamp(), updatedBy: session.email || session.uid || "super_admin" });
    $("#supportTicketModal")?.classList.remove("open");
    await loadData();
  } catch (error) {
    alert("Could not update support ticket: " + error.message);
  }
}

async function handleRestaurantAction(action, id) { const restaurant = restaurants.find(item => item.id === id); if (!restaurant) return; if (action === "view" || action === "plan") { modal.classList.add("open"); modalBody.innerHTML = `<div class="sa-form-grid"><div><strong>${escapeHtml(restaurant.name || id)}</strong><p class="sa-sub">${escapeHtml(id)} · ${escapeHtml(restaurant.adminEmail || restaurant.email || "No email")}</p><p>Business type: ${escapeHtml(businessTypeOf(restaurant))}</p><p>Panel: ${escapeHtml(panelTypeOf(restaurant))}</p><p>Owner: ${escapeHtml(restaurant.ownerName || "—")}</p><p>Orders: ${orderStats(id).count} · Revenue: ${fmtCurrency(orderStats(id).revenue)}</p></div><div><label class="sa-sub">Change plan</label><select id="modalPlan" class="sa-select" style="width:100%"><option value="basic">Basic</option><option value="advance">Advance</option><option value="enterprise">Enterprise</option></select><button id="saveModalPlan" class="sa-btn" style="margin-top:10px">Save plan</button><label class="sa-sub" style="display:block;margin-top:16px">Business type</label><select id="modalBusinessType" class="sa-select" style="width:100%">${businessTypes.map(type=>`<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join("")}</select><button id="saveModalBusinessType" class="sa-btn ghost" style="margin-top:10px">Save business type</button></div></div>`; $("#modalPlan").value = normalizePlan(restaurant.plan); $("#modalBusinessType").value = businessTypeOf(restaurant); $("#saveModalPlan").onclick = () => updateRestaurant(id,{plan:$("#modalPlan").value}); $("#saveModalBusinessType").onclick = () => { const next=$("#modalBusinessType").value; if (!confirm("You are changing this business type. This may change login panel and QR mode. Continue?")) return; updateRestaurant(id,businessTypeConfig(next)); }; return; } if (action === "admin") { window.open(panelRouteFor(restaurant), "_blank", "noopener"); return; } if (action === "qr") { $("#qrRestaurant").value=id; switchSection("qr"); return; } if (action === "renew") { openRenewalModal(restaurant); return; } if (action === "activate") return updateRestaurant(id,{status:"active",subscriptionStatus:"active"}); if (action === "suspend" && confirm(`Suspend ${restaurant.name || id}?`)) return updateRestaurant(id,{status:"suspended",subscriptionStatus:"suspended"}); }
/*
  The owner's dashboard reads restaurants/{id}/settings/general spread OVER the
  business document, so a business type saved here alone never reached the
  owner: this console showed Restaurant while their dashboard hid tables and
  offered Street Vendor plans. The business document stays authoritative — the
  dashboard now resolves the type from it — but the sub-document is written
  too, so the stored data stops drifting apart on every save.
*/
const PANEL_SHAPE_FIELDS = ["businessType","orderMode","panelType","qrMode","tokenEnabled"];
async function updateRestaurant(id,payload) { const restaurant = restaurants.find(item => item.id === id); const sourceCollection = restaurant?.sourceCollection || "restaurants"; try { await updateDoc(doc(db,sourceCollection,id),{...payload,updatedAt:serverTimestamp()}); const mirrored = Object.fromEntries(PANEL_SHAPE_FIELDS.filter(field => field in payload).map(field => [field,payload[field]])); if (Object.keys(mirrored).length) { try { await setDoc(doc(db,"restaurants",id,"settings","general"),{...mirrored,updatedAt:serverTimestamp()},{merge:true}); } catch(error) { console.warn("Could not mirror business type into settings/general",error); } } await loadData(); modal.classList.remove("open"); } catch(error) { console.error(error); alert("Could not update restaurant: " + error.message); } }

function populateQrRestaurants() { const select=$("#qrRestaurant"); select.innerHTML=restaurants.length ? restaurants.map(restaurant=>`<option value="${escapeHtml(restaurant.id)}">${escapeHtml(restaurant.name || restaurant.id)} (${escapeHtml(restaurant.id)})</option>`).join("") : `<option value="">No restaurants available</option>`; }
$("#openQrGenerator")?.addEventListener("click", () => { const id=$("#qrRestaurant").value; if(!id) return alert("Select a restaurant first."); const start=Math.max(1,Number($("#qrStart").value||1)); const end=Math.max(start,Number($("#qrEnd").value||start)); window.location.href=`./qr-generator.html?restaurantId=${encodeURIComponent(id)}&start=${start}&end=${end}`; });
$("#closeRestaurantModal")?.addEventListener("click",()=>modal.classList.remove("open")); modal?.addEventListener("click",event=>{if(event.target===modal) modal.classList.remove("open")});
$("#closeSupportTicketModal")?.addEventListener("click",()=>$("#supportTicketModal")?.classList.remove("open")); $("#supportTicketModal")?.addEventListener("click",event=>{if(event.target===$("#supportTicketModal")) $("#supportTicketModal")?.classList.remove("open")});
$("#renewalPlan")?.addEventListener("change",updateRenewalPreview); $("#renewalDuration")?.addEventListener("change",updateRenewalPreview); $("#closeRenewalModal")?.addEventListener("click",()=>renewalModal?.classList.remove("open")); $("#cancelRenewalBtn")?.addEventListener("click",()=>renewalModal?.classList.remove("open")); $("#confirmRenewalBtn")?.addEventListener("click",confirmRenewal); renewalModal?.addEventListener("click",event=>{if(event.target===renewalModal) renewalModal.classList.remove("open")});
["#restaurantSearch","#planFilter","#statusFilter","#restaurantSort"].forEach(selector => $(selector)?.addEventListener(selector==="#restaurantSearch"?"input":"change",renderRestaurants));
["#ticketStatusFilter","#ticketPriorityFilter"].forEach(selector => $(selector)?.addEventListener("change",renderSupportTickets));
$("#refreshTicketsBtn")?.addEventListener("click",loadData);
$("#exportCsvBtn")?.addEventListener("click",()=>{const header=["Restaurant","ID","Plan","Status","Owner","Email","Orders","Revenue","Expiry"];const rows=restaurants.map(restaurant=>{const stats=orderStats(restaurant.id);return [restaurant.name||"",restaurant.id,normalizePlan(restaurant.plan),effectiveStatus(restaurant),restaurant.ownerName||"",restaurant.adminEmail||restaurant.email||"",stats.count,stats.revenue,restaurant.expiryDate||""]});const csv=[header,...rows].map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(",")).join("\n");const link=document.createElement("a");link.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));link.download="scan2plate-saas-report.csv";link.click();URL.revokeObjectURL(link.href);});

function loadSettings(){try{const raw=localStorage.getItem(storageKey) || localStorage.getItem(legacyStorageKey) || "{}"; superSettings={...defaultSuperSettings,...JSON.parse(raw)}; localStorage.setItem(storageKey,JSON.stringify(superSettings)); ["companyName","supportPhone","supportEmail","aiHelpEnabled","aiProvider","aiModel","dailyAiLimitBasic","dailyAiLimitAdvanced"].forEach(id=>{if($("#"+id)) $("#"+id).value=superSettings[id] ?? defaultSuperSettings[id];});}catch{superSettings={...defaultSuperSettings};}} $("#saveCompanySettings")?.addEventListener("click",()=>{const settings={};["companyName","supportPhone","supportEmail","aiHelpEnabled","aiProvider","aiModel","dailyAiLimitBasic","dailyAiLimitAdvanced"].forEach(id=>settings[id]=$("#"+id)?.value||"");superSettings={...defaultSuperSettings,...settings,dailyAiLimitBasic:Number(settings.dailyAiLimitBasic)||20,dailyAiLimitAdvanced:Number(settings.dailyAiLimitAdvanced)||100};localStorage.setItem(storageKey,JSON.stringify(superSettings));renderSummary();renderPlans();renderRestaurants();alert("Settings saved. Plan prices are updated everywhere immediately.");});

async function loadBusinessCollection(collectionName) { try { const snapshot = await getDocs(collection(db,collectionName)); return snapshot.docs.map(item => ({ id:item.id, sourceCollection:collectionName, ...item.data() })); } catch(error) { console.warn(`Could not load ${collectionName}`, error); return []; } }
async function loadData() { try { const [restaurantDocs,businessDocs,settingsDocs,orderSnap,ticketSnap,planSnap,subSnap] = await Promise.all([loadBusinessCollection("restaurants"),loadBusinessCollection("businesses"),loadBusinessCollection("restaurantSettings"),getDocs(collection(db,"orders")),getDocs(collection(db,"supportTickets")),getDocs(collection(db,"subscriptionPlans")).catch(()=>({docs:[]})),getDocs(collection(db,"subscriptions")).catch(()=>({docs:[]}))]);
  subscriptionPlans = planSnap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>Number(a.displayOrder||0)-Number(b.displayOrder||0));
  subscriptionRows = subSnap.docs.map(d=>({id:d.id,...d.data()})); const byId = new Map(); [...settingsDocs,...businessDocs,...restaurantDocs].forEach(item => { const current = byId.get(item.id) || {}; byId.set(item.id,{...current,...item,name:item.name || item.restaurantName || item.businessName || current.name || current.restaurantName || current.businessName || item.id}); }); restaurants=[...byId.values()].map(data=>({ ...data, businessType:businessTypeOf(data), orderMode:orderModeOf(data), panelType:panelTypeOf(data) })).sort((a,b)=>(dateFrom(b.createdAt)?.getTime()||0)-(dateFrom(a.createdAt)?.getTime()||0)); orders=orderSnap.docs.map(snapshot=>({id:snapshot.id,...snapshot.data()})); supportTickets=ticketSnap.docs.map(snapshot=>({id:snapshot.id,...snapshot.data()})).sort((a,b)=>(dateFrom(b.createdAt)?.getTime()||0)-(dateFrom(a.createdAt)?.getTime()||0)); await Promise.all(restaurants.map(async restaurant => { try { restaurant.menuItemCount=(await getDocs(collection(db,"restaurants",restaurant.id,"menu"))).size; } catch { restaurant.menuItemCount=null; } /* Owner name and login e-mail moved out of the public restaurant document, because the ordering site lists that collection to anyone. A super admin may read private/profile, so it is fetched in the loop that was already reading one document per restaurant. */ try { const priv=await getDoc(doc(db,"restaurants",restaurant.id,"private","profile")); if(priv.exists())Object.assign(restaurant,mergeRestaurantProfile(restaurant,priv.data())); } catch { /* not migrated, or not readable: the legacy root fields still apply */ } })); applyBusinessTerminology(); renderSummary();renderAlerts();renderRecent();renderRestaurants();renderOnboarding();renderPlans();renderReports();renderSupportTickets();populateQrRestaurants(); } catch(error) { console.error("Super admin data load failed",error); [recentRestaurants,restaurantRows,onboardingRows,$("#supportTicketRows")].filter(Boolean).forEach(element=>element.innerHTML=`<div class="sa-empty">Unable to load data. Please refresh.</div>`); } }

// Static markup still uses legacy IDs and class names. Change only visible text
// nodes, never script/style content or Firebase field/collection names.
function applyBusinessTerminology() {
  // Phrases only, never a bare /Restaurant/. "Restaurant" is also a VALUE in
  // this console — it is one of the business types, printed in its own column
  // and selected in the type picker — so a blanket rule would relabel every
  // restaurant as a "Business" and make the type meaningless.
  const replacements = [[/Add Restaurant/g,"Add Business"],[/Create restaurant/g,"Create business"],[/Restaurant Details/g,"Business Details"],[/Restaurant details/g,"Business details"],[/Restaurant Name/g,"Business Name"],[/Restaurant ID/g,"Business ID"],[/Restaurant Type/g,"Business Type"],[/Restaurant Onboarding Sheet/g,"Business Onboarding Sheet"],[/Table-wise QR Generator/g,"Business QR Generator"],[/restaurant name/g,"business name"],[/Restaurants/g,"Businesses"],[/restaurants/g,"businesses"]];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(node => { if (node.parentElement?.closest("script,style")) return; replacements.forEach(([find, replacement]) => { node.nodeValue = node.nodeValue.replace(find, replacement); }); });
}

loadSettings();
await loadData();
if (location.hash === "#restaurants") switchSection("restaurants");
renderSuperReset();
