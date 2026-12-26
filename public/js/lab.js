import { auth, db } from "./firebase.js?v=s2p-47b788e24152";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-47b788e24152";
import { can, labCan, labRoleName } from "./rbac.js?v=s2p-47b788e24152";
import { normalizeBusinessType } from "./business-types.js?v=s2p-47b788e24152";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-47b788e24152";
import { todayIST, computeBill, settle, toPaise } from "./lab-core.js?v=s2p-47b788e24152";
import { initPrices } from "./lab-prices.js?v=s2p-47b788e24152";
import { sellPrice } from "./lab-price-core.js?v=s2p-47b788e24152";
import { initCulture } from "./lab-culture.js?v=s2p-47b788e24152";
import { initBench } from "./lab-bench.js?v=s2p-47b788e24152";
import { initDesign } from "./lab-design.js?v=s2p-47b788e24152";
import { initCollection } from "./lab-collection.js?v=s2p-47b788e24152";
import { initOffice } from "./lab-office.js?v=s2p-47b788e24152";
import { initDashboard } from "./lab-dashboard.js?v=s2p-47b788e24152";
import { initTeam } from "./lab-team.js?v=s2p-47b788e24152";
import { initCatalogue } from "./lab-catalogue.js?v=s2p-47b788e24152";

const state = { closed: false, readOnly: false, sub: null, labRole: "", businessId: "", role: "", business: null, tests: [], patients: [], orders: [], dues: [], bills: [], picked: new Set(), profiles: [], pickedPackages: new Set(), busy: false, searchSeq: 0, pickSeq: 0, pickList: [], searchTimer: null, pickTimer: null };
const lcan = permission => labCan(state.role, state.labRole, permission);

// POST when a body is given, otherwise GET. Patients, orders and bills are only read through the API (limited by role and logged).
async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/lab/${encodeURIComponent(state.businessId)}${path}`, body === undefined ? { headers: { Authorization: `Bearer ${token}` } } : { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body || {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function guarded(button, work) {
  if (state.busy) return;
  state.busy = true; if (button) button.disabled = true;
  try { await work(); await refresh(); } catch (error) { notify(error.message); }
  finally { state.busy = false; if (button) button.disabled = false; }
}

// What the plan allows right now (the server enforces it; this only explains it and tidies the screen).
async function loadSubscription() {
  try {
    const { subscription: sub, canRenew } = await api("/subscription");
    state.sub = sub; state.readOnly = sub.locked && sub.readOnly; state.closed = sub.locked && !sub.readOnly;
    const show = sub.message && sub.state !== "active";
    $("subBanner").hidden = !show; if (!show) return;
    const tone = sub.locked ? "bad" : ["grace", "renewal_due"].includes(sub.state) ? "warn" : "ok";
    $("subBanner").className = `ph-notice ${tone}`;
    $("subBanner").innerHTML = `<span>${esc(sub.message)}</span>${canRenew && sub.state !== "suspended" ? ' <button class="ph-btn small" type="button" id="subRenew">Renew or subscribe</button>' : ""}`;
    const renew = $("subRenew");
    if (renew) renew.addEventListener("click", () => {
      const user = auth.currentUser, session = { uid: user.uid, email: user.email || "", name: "", role: "expired", restaurantId: state.businessId, permissions: [], assignedSection: "", assignedTable: "", kitchenAccess: false };
      localStorage.setItem("scan2plate_user", JSON.stringify(session)); localStorage.setItem("scan2serve_user", JSON.stringify(session)); localStorage.setItem("scan2plate_last_restaurant_id", state.businessId);
      location.assign("./renew.html");
    });
    if (state.closed) { document.querySelectorAll("#phTabs button").forEach(b => { b.hidden = true; }); document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = true; }); }
    if (state.readOnly) for (const tab of ["dashboard", "new", "bench", "dues", "collection", "expenses", "doctors", "tests", "prices", "design"]) document.querySelector(`[data-tab="${tab}"]`).hidden = true;
  } catch { /* the banner is a convenience: every route enforces the plan itself */ }
}

async function refresh() {
  const work = state.readOnly ? [] : [loadBilling(), dashboard.reload()];
  if (lcan("lab.register")) work.push(loadOrders(), runSearch(), runPatientSearch());
  await Promise.all(work).catch(() => {});
}

// Team management uses the platform's own member routes (the same ones the rest of the product uses); the server decides who may.
async function platformApi(path, body, method) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/platform/businesses/${encodeURIComponent(state.businessId)}${path}`, { method: method || (body === undefined ? "GET" : "POST"), headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const data = await (await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "laboratory") return location.replace("./my-businesses.html");
    state.role = mine.role; state.labRole = mine.labRole || ""; state.business = mine;
    $("phName").textContent = mine.name || "Laboratory"; $("phRole").textContent = labRoleName(mine.role, mine.labRole);
    for (const need of ["manage", "bill", "collect", "register"]) document.querySelectorAll(`[data-need="${need}"]`).forEach(el => { el.hidden = !lcan(`lab.${need}`); });
    document.querySelectorAll('[data-need="members"]').forEach(el => { el.hidden = !can(mine.role, "members.manage"); });
    await loadSubscription();
    if (state.closed) return;                                   // suspended or never paid: the banner says why; nothing else is offered
    showTab(state.readOnly ? "orders" : "dashboard");
    $("oDate").value = todayIST(); $("sDate").value = todayIST();
    subscribe();
  } catch { notify("Could not load your laboratory. Check your connection and reload."); }
});

function subscribe() {
  // The test catalogue holds no personal data, so it can still be read live.
  onSnapshot(collection(db, `restaurants/${state.businessId}/lab_tests`), s => { state.tests = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); catalogue.testsChanged(); renderTestPicker(); }, error => notify(`Could not load tests: ${error.message}`));
  onSnapshot(collection(db, `restaurants/${state.businessId}/lab_profiles`), snap => { state.profiles = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); catalogue.setProfiles(state.profiles); renderPackagePicker(); }, () => {});
  if (lcan("lab.register")) loadOrders();
  if (!state.readOnly) loadBilling();
  // Refreshed every 20 s; the server logs one line per person per window, not one per refresh.
  setInterval(() => { if (!document.hidden && !state.busy && lcan("lab.register")) loadOrders(); }, 20_000);
}
async function loadOrders() {
  try { state.orders = (await api(`/orders?date=${encodeURIComponent($("oDate").value || todayIST())}`)).orders; renderOrders(); }
  catch (error) { notify(`Could not load orders: ${error.message}`); }
}
async function loadBilling() {
  if (!lcan("lab.bill")) return;
  try {
    const [b, d] = await Promise.all([api("/bills"), api("/dues")]);
    state.bills = b.bills; state.dues = d.dues; renderBilling();
  } catch (error) { notify(`Could not load bills: ${error.message}`); }
}
// Patients are found by searching; the browser never receives the full list.
async function search(q) { return q.length < 2 ? [] : (await api(`/patients?q=${encodeURIComponent(q)}`)).patients; }
async function runSearch() {
  const q = $("pFilter").value.trim(), seq = ++state.searchSeq;
  try { const list = await search(q); if (seq === state.searchSeq) { state.patients = list; renderPatients(); } } catch (error) { if (seq === state.searchSeq) notify(error.message); }
}
async function runPatientSearch() {
  const q = $("nPatientSearch").value.trim(), seq = ++state.pickSeq;
  try { const list = await search(q); if (seq === state.pickSeq) { state.pickList = list; renderPatientResults(); } } catch (error) { if (seq === state.pickSeq) notify(error.message); }
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
  if (name === "bench" && state.businessId) bench.load();
  if (name === "dashboard" && state.businessId) dashboard.open();
  if (name === "team" && state.businessId) team.load();
  if (name === "design" && state.businessId) design.load();
  if (name === "culture" && state.businessId) culture.openSetup().catch(e => notify(e.message));
  if (name === "prices" && state.businessId) prices.load();
  if (name === "collection" && state.businessId) { collection_.open(); office.openCollection(); }
  if (name === "new" && state.businessId) office.loadPicker();
  if (name === "expenses" && state.businessId) office.openExpenses();
  if (name === "doctors" && state.businessId) office.openDoctors();
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

/* ================= orders ================= */
const TAG = { registered: ["warn", "Registered"], collected: ["warn", "Sample collected"], processing: ["warn", "Processing"], ready: ["ok", "Report ready"], delivered: ["ok", "Delivered"], cancelled: ["bad", "Cancelled"] };
const NEXT_LABEL = { registered: ["collected", "Sample collected"], collected: ["processing", "Start processing"], processing: ["ready", "Report ready"], ready: ["delivered", "Mark delivered"] };
const payTag = o => o.paymentState === "paid" ? '<span class="ph-tag ok">paid</span>' : o.paymentState === "part" ? `<span class="ph-tag warn">due ${inr(o.balance)}</span>` : `<span class="ph-tag bad">unpaid ${inr(o.balance)}</span>`;
function renderOrders() {
  const q = $("oFilter").value.trim().toLowerCase();
  const list = state.orders.filter(o => !q || `${o.patientName} ${o.labNo} ${o.sampleNo}`.toLowerCase().includes(q)).sort((a, b) => String(a.sampleNo).localeCompare(String(b.sampleNo)));
  const count = s => state.orders.filter(o => o.status === s).length;
  $("oKpis").innerHTML = [["Registered", count("registered")], ["In lab", count("collected") + count("processing")], ["Report ready", count("ready")], ["Delivered", count("delivered")], ["Cancelled", count("cancelled")]].map(([l, v]) => `<div class="ph-kpi"><b>${v}</b><span>${l}</span></div>`).join("");
  const canBill = lcan("lab.bill"), canVoid = lcan("lab.void");
  $("oRows").innerHTML = list.map(o => {
    const [tone, label] = TAG[o.status] || ["", o.status], next = NEXT_LABEL[o.status], btn = (act, t, ghost = true) => `<button class="ph-btn ${ghost ? "ghost " : ""}small" type="button" data-act="${act}" data-id="${esc(o.id)}">${t}</button>`;
    return `<tr><td><strong>${esc(o.sampleNo)}</strong>${o.homeCollection ? "<br><small>home collection</small>" : ""}${o.fasting ? "<br><small>fasting</small>" : ""}</td><td>${esc(o.patientName)}<br><small>${esc(o.labNo)}</small></td><td>${o.tests.map(t => esc(t.name)).join(", ")}</td>
      <td><span class="ph-tag ${tone}">${label}</span></td><td>${o.status === "cancelled" ? (o.refundDue > 0 ? ((o.refundPending ?? o.refundDue) > 0 ? `<span class="ph-tag bad">refund due ${inr(o.refundPending ?? o.refundDue)}</span>` : `<span class="ph-tag ok">refunded ${inr(o.refunded)}</span>`) : "—") : payTag(o)}<br><small>${esc(o.receiptNo)}</small></td>
      <td><div class="ph-actions" style="margin:0">${next ? btn(next[0], next[1], false) : ""}${canBill && o.status !== "cancelled" && o.balance > 0 ? btn("pay", "Collect balance") : ""}${btn("view", "Bill")}${canVoid && ["registered", "collected"].includes(o.status) ? btn("cancel", "Cancel") : ""}${canVoid && o.status === "cancelled" && (o.refundPending ?? o.refundDue) > 0 ? btn("refund", "Record refund") : ""}</div></td></tr>`;
  }).join("") || '<tr><td colspan="6" class="ph-muted">No orders for this day.</td></tr>';
}
$("oFilter").addEventListener("input", renderOrders); $("oDate").addEventListener("change", loadOrders);
$("oRows").addEventListener("click", event => {
  const b = event.target.closest("[data-act]"); if (!b) return;
  const o = state.orders.find(x => x.id === b.dataset.id), enc = encodeURIComponent(o.id), act = b.dataset.act;
  if (act === "pay") return openPay(o);
  if (act === "refund") return openRefund(o);
  if (act === "view") return showBill(state.bills.find(x => x.id === o.billId) || { orderId: o.id, receiptNo: o.receiptNo, patientName: o.patientName, labNo: o.labNo, date: o.date, lines: [], totals: { total: o.total }, paid: o.paid, balance: o.balance, payments: [] });
  if (act === "cancel") {
    const reason = prompt("Why is this order being cancelled? (its bill will be voided)"); if (!reason) return;
    return guarded(b, async () => { const r = await api(`/orders/${enc}/cancel`, { reason }); notify(r.refundDue > 0 ? `Order cancelled. Hand back ${inr(r.refundDue)} to the patient, then press Record refund on the order: the app does not move money.` : "Order cancelled.", true); });
  }
  if (act === "delivered" && o.balance > 0 && !confirm(`${inr(o.balance)} is still due on this order. Deliver anyway?`)) return;
  guarded(b, async () => { await api(`/orders/${enc}/status`, { status: act }); });
});

function openRefund(o) {
  const owed = o.refundPending ?? o.refundDue;
  $("refundForm").hidden = false; $("refundOrder").value = o.id; $("refundTitle").textContent = `Record a refund — ${o.sampleNo}, ${o.patientName} (${inr(owed)} still to hand back)`;
  $("refundAmount").value = owed; $("refundAmount").max = owed; $("refundMode").value = "cash"; $("refundRef").value = ""; $("refundReason").value = "";
  $("refundForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("refundCancel").addEventListener("click", () => { $("refundForm").hidden = true; });
$("refundForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api(`/orders/${encodeURIComponent($("refundOrder").value)}/refund`, { amount: Number($("refundAmount").value), mode: $("refundMode").value, reference: $("refundRef").value, reason: $("refundReason").value });
  $("refundForm").hidden = true; notify(`Refund ${r.refundNo} recorded: ${inr(r.amount)}.${r.pending > 0 ? ` ${inr(r.pending)} still to hand back.` : ""}`, true);
}); });

function openPay(o) {
  $("payForm").hidden = false; $("payOrder").value = o.id; $("payTitle").textContent = `Collect balance — ${o.sampleNo}, ${o.patientName} (due ${inr(o.balance)})`; $("payAmount").value = o.balance; $("payAmount").max = o.balance; $("payMode").value = "cash"; $("payRef").value = "";
  $("payForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("payCancel").addEventListener("click", () => { $("payForm").hidden = true; });
$("payForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api(`/orders/${encodeURIComponent($("payOrder").value)}/payment`, { amount: Number($("payAmount").value), mode: $("payMode").value, reference: $("payRef").value });
  $("payForm").hidden = true; notify(r.balance > 0 ? `Received ${inr(r.amount)}. ${inr(r.balance)} still due.` : `Received ${inr(r.amount)}. Bill fully paid.`, true);
}); });

/* ================= new order ================= */
function renderPatientResults() {
  if ($("nPatientSearch").value.trim().length < 2) { $("nPatientResults").innerHTML = ""; return; }
  $("nPatientResults").innerHTML = (state.pickList || []).slice(0, 8).map(p => `<button type="button" class="ph-result" data-pick="${esc(p.id)}">${esc(p.name)} <small>${esc(p.labNo)} · ${esc(p.phone)}</small></button>`).join("") || '<p class="ph-muted">No match.</p>';
}
$("nPatientSearch").addEventListener("input", () => { clearTimeout(state.pickTimer); state.pickTimer = setTimeout(runPatientSearch, 350); });
$("nPatientResults").addEventListener("click", event => {
  const b = event.target.closest("[data-pick]"); if (!b) return;
  const p = (state.pickList || []).find(x => x.id === b.dataset.pick); $("nPatient").value = p.id; $("nPatientChosen").textContent = `Patient: ${p.name} (${p.labNo})`; $("nPatientResults").innerHTML = ""; $("nPatientSearch").value = ""; state.pickList = [];
});
function renderTestPicker() {
  const q = $("nTestSearch").value.trim().toLowerCase();
  const list = state.tests.filter(t => t.active !== false && (!q || `${t.name} ${t.code || ""}`.toLowerCase().includes(q))).slice(0, 40);
  $("nTests").innerHTML = list.map(t => `<label class="ph-result"><input type="checkbox" data-test="${esc(t.id)}" ${state.picked.has(t.id) ? "checked" : ""}> ${esc(t.name)} <small>${inr(sellPrice(t, { today: todayIST(), emergency: $("nUrgent").value === "1" }).amount)}${t.fasting ? " · fasting" : ""}</small></label>`).join("") || '<p class="ph-muted">No tests. Add them in the Test catalogue tab.</p>';
  updateSummary();
}
function renderPackagePicker() {
  const list = state.profiles.filter(p => p.active !== false);
  $("nPackages").innerHTML = list.map(p => `<label class="ph-result"><input type="checkbox" data-package="${esc(p.id)}" ${state.pickedPackages.has(p.id) ? "checked" : ""}> ${esc(p.name)} <small>${inr(p.price)} · ${esc((p.testIds || []).length)} tests</small></label>`).join("") || '<p class="ph-muted">No packages yet. A manager can add them in the Test catalogue.</p>';
  updateSummary();
}
$("nPackages").addEventListener("change", event => { const c = event.target.closest("[data-package]"); if (!c) return; c.checked ? state.pickedPackages.add(c.dataset.package) : state.pickedPackages.delete(c.dataset.package); updateSummary(); });
$("nTestSearch").addEventListener("input", renderTestPicker);
$("nTests").addEventListener("change", event => { const c = event.target.closest("[data-test]"); if (!c) return; c.checked ? state.picked.add(c.dataset.test) : state.picked.delete(c.dataset.test); updateSummary(); });
$("nUrgent").addEventListener("change", renderTestPicker);
$("nHome").addEventListener("change", () => { $("nAddrBox").hidden = $("nHome").value !== "1"; });
function currentBill() {
  const chosen = state.tests.filter(t => state.picked.has(t.id)), packages = state.profiles.filter(p => state.pickedPackages.has(p.id));
  return { chosen, packages, bill: computeBill([...chosen.map(t => ({ mrp: sellPrice(t, { today: todayIST(), emergency: $("nUrgent").value === "1" }).amount, qty: 1, gstPercent: Number(t.gstPercent) })), ...packages.map(p => ({ mrp: Number(p.price), qty: 1, gstPercent: Number(p.gstPercent) || 0 }))], { billDiscountPercent: Math.min(100, Math.max(0, Number($("nDisc").value) || 0)) }) };
}
function updateSummary() {
  const { chosen, packages, bill } = currentBill(), names = [...packages.map(p => `${p.name} (package)`), ...chosen.map(t => t.name)];
  $("nChosen").textContent = names.length ? `Chosen: ${names.join(", ")}` : "No tests or packages chosen yet.";
  const amount = $("nAmount").value === "" ? bill.totals.total : Number($("nAmount").value), money = settle(bill.totals.total, [{ amount: Math.min(amount || 0, bill.totals.total) }]);
  $("nSummary").textContent = names.length ? `Total ${inr(bill.totals.total)}${bill.totals.cgst + bill.totals.sgst ? ` (includes GST ${inr(bill.totals.cgst + bill.totals.sgst)})` : ""} · received ${inr(money.paid)} · balance ${inr(money.balance)}` : "";
}
for (const id of ["nDisc", "nAmount"]) $(id).addEventListener("input", updateSummary);
$("nForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const { bill } = currentBill();
  const amount = $("nAmount").value === "" ? bill.totals.total : Number($("nAmount").value);
  const r = await api("/orders", { patientId: $("nPatient").value, testIds: [...state.picked], profileIds: [...state.pickedPackages], referredBy: $("nRef").value, doctorId: $("nDoctor").value, emergency: $("nUrgent").value === "1", homeCollection: $("nHome").value === "1", collectionAddress: $("nAddr").value, discountPercent: Number($("nDisc").value) || 0, reason: $("nWhy").value, payment: { amount, mode: $("nMode").value, reference: $("nPayRef").value } });
  state.picked.clear(); state.pickedPackages.clear(); renderPackagePicker(); $("nForm").reset(); $("nPatient").value = ""; $("nPatientChosen").textContent = ""; $("nAddrBox").hidden = true; renderTestPicker();
  notify(`Order registered. Sample number ${r.sampleNo}. Bill ${r.bill.receiptNo}.`, true); showBill({ id: r.bill.id, ...r.bill });
}); });

/* ================= bill ================= */
function showBill(b) {
  const t = b.totals || {}, paid = Number(b.paid || 0), balance = Number(b.balance || 0);
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(b.labName || state.business?.name)}</h2><p style="margin:2px 0 8px;font-size:13px">${b.gstin ? `GSTIN: ${esc(b.gstin)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>Bill ${esc(b.receiptNo)}</strong> · ${dmy(b.date)}${b.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>Patient: ${esc(b.patientName)} (${esc(b.labNo)})</p>
    <table><thead><tr><th>Test</th><th class="r">Amount</th></tr></thead><tbody>${(b.lines || []).map(l => `<tr><td>${esc(l.name)}</td><td class="r">${inr(l.mrp)}</td></tr>`).join("")}${b.discountPercent ? `<tr><td>Concession ${esc(b.discountPercent)}%</td><td class="r">−${inr(t.discount)}</td></tr>` : ""}</tbody></table>
    <p style="text-align:right;margin:10px 0 0"><strong style="font-size:18px">Total ${inr(t.total)}</strong><br>Received ${inr(paid)}${(b.payments || []).length ? ` (${b.payments.map(p => esc(p.mode)).join(", ")})` : ""}<br>${balance > 0 ? `<strong>Balance due ${inr(balance)}</strong>` : "Paid in full"}</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}

/* ================= billing & dues ================= */
function renderBilling() {
  const today = todayIST(), day = state.bills.filter(b => b.date === today && b.status !== "void");
  const received = day.reduce((n, b) => n + Number(b.paid || 0), 0), billed = day.reduce((n, b) => n + Number(b.total || 0), 0);
  const due = state.dues.reduce((n, o) => n + toPaise(o.balance), 0) / 100;
  $("dKpis").innerHTML = [["Bills today", day.length], ["Billed", inr(billed)], ["Received on those bills", inr(received)], ["All dues", inr(due)]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  $("dueRows").innerHTML = state.dues.sort((a, b) => String(a.date).localeCompare(String(b.date))).map(o => `<tr><td>${esc(o.sampleNo)}<br><small>${dmy(o.date)}</small></td><td>${esc(o.patientName)}<br><small>${esc(o.labNo)}</small></td><td>${inr(o.total)}</td><td>${inr(o.paid)}</td><td><strong>${inr(o.balance)}</strong></td><td><button class="ph-btn small" type="button" data-pay="${esc(o.id)}">Collect</button></td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No dues.</td></tr>';
  $("bRows").innerHTML = state.bills.map(b => `<tr><td>${esc(b.receiptNo)}</td><td>${dmy(b.date)}</td><td>${esc(b.patientName)} <small>${esc(b.labNo)}</small></td><td>${inr(b.total)}</td><td>${inr(b.paid)}</td><td>${b.status === "void" ? '<span class="ph-tag bad">void</span>' : payTag(b)}</td><td><button class="ph-btn ghost small" type="button" data-view="${esc(b.id)}">View</button></td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No bills yet.</td></tr>';
}
$("dueRows").addEventListener("click", event => { const b = event.target.closest("[data-pay]"); if (b) { showTab("orders"); openPay(state.dues.find(o => o.id === b.dataset.pay)); } });
$("bRows").addEventListener("click", event => { const v = event.target.closest("[data-view]"); if (v) showBill(state.bills.find(b => b.id === v.dataset.view)); });

/* ================= patients ================= */
function renderPatients() {
  if ($("pFilter").value.trim().length < 2) { $("pRows").innerHTML = '<tr><td colspan="4" class="ph-muted">Search to find a patient. The full list is never loaded. Each search is recorded.</td></tr>'; return; }
  const canManage = lcan("lab.manage");
  $("pRows").innerHTML = state.patients.map(p => `<tr><td><strong>${esc(p.name)}</strong> <small>${esc(p.labNo)}</small></td><td>${esc(p.age !== "" && p.age != null ? `${p.age} y` : p.dob ? dmy(p.dob) : "—")} · ${esc(p.gender)}</td><td>${esc(p.phone)}</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(p.id)}">Edit</button>${canManage ? ` <button class="ph-btn ghost small" type="button" data-export="${esc(p.id)}">Export</button> <button class="ph-btn danger small" type="button" data-erase="${esc(p.id)}">Erase details</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No match. Search finds the start of a name, a phone number or a lab number.</td></tr>';
}
$("pFilter").addEventListener("input", () => { clearTimeout(state.searchTimer); state.searchTimer = setTimeout(runSearch, 350); });
$("pRows").addEventListener("click", event => {
  const e = event.target.closest("[data-edit]"), ex = event.target.closest("[data-export]"), er = event.target.closest("[data-erase]");
  if (ex) return guarded(ex, async () => {
    const { export: data } = await api(`/patients/${encodeURIComponent(ex.dataset.export)}/export`);
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })); a.download = `patient-${data.patient.labNo || "data"}.json`; a.click(); URL.revokeObjectURL(a.href);
    notify("Export downloaded. It is a record of what this laboratory holds; keep it private.", true);
  });
  if (er) {
    const p = state.patients.find(x => x.id === er.dataset.erase);
    if (!confirm(`Erase the personal details of ${p?.name || "this patient"} (${p?.labNo || ""})?\n\nTheir name, phone, address, date of birth and guardian are removed for good. Order and bill numbers and amounts stay, because bills are accounting records. This cannot be undone.`)) return;
    const reason = prompt("Reason for erasing (for example: patient request)?") || ""; if (!reason.trim()) return;
    return guarded(er, async () => { const r = await api(`/patients/${encodeURIComponent(er.dataset.erase)}/erase`, { reason }); notify(`Details erased. ${r.ordersUpdated} order(s) and ${r.billsUpdated} bill(s) now show "Erased patient".`, true); });
  }
  if (e) openPatient(state.patients.find(x => x.id === e.dataset.edit));
});
function openPatient(p) {
  $("pForm").hidden = false; $("pId").value = p?.id || ""; $("pFormTitle").textContent = p ? `Edit ${p.name}` : "Register patient";
  $("pConsentWrap").hidden = Boolean(p); $("pConsent").checked = false; $("pName").value = p?.name || ""; $("pPhone").value = p?.phone || ""; $("pGender").value = p?.gender || ""; $("pAge").value = p?.age ?? ""; $("pDob").value = p?.dob || ""; $("pGuardian").value = p?.guardianName || ""; $("pAddr").value = p?.address || "";
  $("pForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("pNew").addEventListener("click", () => openPatient(null)); $("pCancel").addEventListener("click", () => { $("pForm").hidden = true; });
$("pForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api("/patients", { id: $("pId").value, name: $("pName").value, phone: $("pPhone").value, gender: $("pGender").value, age: $("pAge").value, dob: $("pDob").value, guardianName: $("pGuardian").value, address: $("pAddr").value, consent: $("pConsent").checked });
  $("pForm").hidden = true; notify(r.labNo ? `Patient registered. Lab number ${r.labNo}.` : "Patient saved.", true);
}); });

/* ================= test catalogue (see lab-catalogue.js) ================= */
const catalogue = initCatalogue({ $, esc, inr, notify, api, guarded, getTests: () => state.tests, canManage: () => lcan("lab.manage") });

/* ================= samples and results (see lab-bench.js) ================= */
const culture = initCulture({ $, esc, notify, api, guarded });
const bench = initBench({ $, esc, notify, api, guarded, todayIST, culture, canEnter: () => lcan("lab.results"), canVerify: () => lcan("lab.verify"), canApprove: () => lcan("lab.approve") });
const prices = initPrices({ $, esc, notify, api, guarded, inr });
const design = initDesign({ $, esc, notify, api, guarded });
const dashboard = initDashboard({ $, esc, api, inr, lcan, showTab, notify });
const team = initTeam({ $, esc, notify, api: (path, body, method) => platformApi(path, body, method), guarded, getBusiness: () => state.business, labRoleName });
const collection_ = initCollection({ $, esc, notify, api, guarded, todayIST, inr });
const office = initOffice({ $, esc, notify, api, guarded, todayIST, inr, lcan });
