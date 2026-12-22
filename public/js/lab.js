import { auth, db } from "./firebase.js?v=s2p-cd85f9b19a5b";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-cd85f9b19a5b";
import { can } from "./rbac.js?v=s2p-cd85f9b19a5b";
import { normalizeBusinessType } from "./business-types.js?v=s2p-cd85f9b19a5b";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-cd85f9b19a5b";
import { todayIST, computeBill, settle, toPaise } from "./lab-core.js?v=s2p-cd85f9b19a5b";

const state = { businessId: "", role: "", business: null, tests: [], patients: [], orders: [], dues: [], bills: [], picked: new Set(), busy: false, searchSeq: 0, pickSeq: 0, pickList: [], searchTimer: null, pickTimer: null };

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

async function refresh() { await Promise.all([loadOrders(), loadBilling(), runSearch(), runPatientSearch()]).catch(() => {}); }

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const data = await (await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "laboratory") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "Laboratory"; $("phRole").textContent = mine.role;
    for (const need of ["manage", "bill"]) document.querySelectorAll(`[data-need="${need}"]`).forEach(el => { el.hidden = !can(mine.role, `lab.${need}`); });
    $("oDate").value = todayIST();
    subscribe();
  } catch { notify("Could not load your laboratory. Check your connection and reload."); }
});

function subscribe() {
  // The test catalogue holds no personal data, so it can still be read live.
  onSnapshot(collection(db, `restaurants/${state.businessId}/lab_tests`), s => { state.tests = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderTests(); renderTestPicker(); }, error => notify(`Could not load tests: ${error.message}`));
  loadOrders(); loadBilling();
  // Refreshed every 20 s; the server logs one line per person per window, not one per refresh.
  setInterval(() => { if (!document.hidden && !state.busy) loadOrders(); }, 20_000);
}
async function loadOrders() {
  try { state.orders = (await api(`/orders?date=${encodeURIComponent($("oDate").value || todayIST())}`)).orders; renderOrders(); }
  catch (error) { notify(`Could not load orders: ${error.message}`); }
}
async function loadBilling() {
  if (!can(state.role, "lab.bill")) return;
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
  const canBill = can(state.role, "lab.bill"), canVoid = can(state.role, "lab.void");
  $("oRows").innerHTML = list.map(o => {
    const [tone, label] = TAG[o.status] || ["", o.status], next = NEXT_LABEL[o.status], btn = (act, t, ghost = true) => `<button class="ph-btn ${ghost ? "ghost " : ""}small" type="button" data-act="${act}" data-id="${esc(o.id)}">${t}</button>`;
    return `<tr><td><strong>${esc(o.sampleNo)}</strong>${o.homeCollection ? "<br><small>home collection</small>" : ""}${o.fasting ? "<br><small>fasting</small>" : ""}</td><td>${esc(o.patientName)}<br><small>${esc(o.labNo)}</small></td><td>${o.tests.map(t => esc(t.name)).join(", ")}</td>
      <td><span class="ph-tag ${tone}">${label}</span></td><td>${o.status === "cancelled" ? (o.refundDue > 0 ? `<span class="ph-tag bad">refund ${inr(o.refundDue)}</span>` : "—") : payTag(o)}<br><small>${esc(o.receiptNo)}</small></td>
      <td><div class="ph-actions" style="margin:0">${next ? btn(next[0], next[1], false) : ""}${canBill && o.status !== "cancelled" && o.balance > 0 ? btn("pay", "Collect balance") : ""}${btn("view", "Bill")}${canVoid && ["registered", "collected"].includes(o.status) ? btn("cancel", "Cancel") : ""}</div></td></tr>`;
  }).join("") || '<tr><td colspan="6" class="ph-muted">No orders for this day.</td></tr>';
}
$("oFilter").addEventListener("input", renderOrders); $("oDate").addEventListener("change", loadOrders);
$("oRows").addEventListener("click", event => {
  const b = event.target.closest("[data-act]"); if (!b) return;
  const o = state.orders.find(x => x.id === b.dataset.id), enc = encodeURIComponent(o.id), act = b.dataset.act;
  if (act === "pay") return openPay(o);
  if (act === "view") return showBill(state.bills.find(x => x.id === o.billId) || { orderId: o.id, receiptNo: o.receiptNo, patientName: o.patientName, labNo: o.labNo, date: o.date, lines: [], totals: { total: o.total }, paid: o.paid, balance: o.balance, payments: [] });
  if (act === "cancel") {
    const reason = prompt("Why is this order being cancelled? (its bill will be voided)"); if (!reason) return;
    return guarded(b, async () => { const r = await api(`/orders/${enc}/cancel`, { reason }); notify(r.refundDue > 0 ? `Order cancelled. Hand back ${inr(r.refundDue)} to the patient: the app does not refund money.` : "Order cancelled.", true); });
  }
  if (act === "delivered" && o.balance > 0 && !confirm(`${inr(o.balance)} is still due on this order. Deliver anyway?`)) return;
  guarded(b, async () => { await api(`/orders/${enc}/status`, { status: act }); });
});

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
  $("nTests").innerHTML = list.map(t => `<label class="ph-result"><input type="checkbox" data-test="${esc(t.id)}" ${state.picked.has(t.id) ? "checked" : ""}> ${esc(t.name)} <small>${inr(t.price)}${t.fasting ? " · fasting" : ""}</small></label>`).join("") || '<p class="ph-muted">No tests. Add them in the Test catalogue tab.</p>';
  updateSummary();
}
$("nTestSearch").addEventListener("input", renderTestPicker);
$("nTests").addEventListener("change", event => { const c = event.target.closest("[data-test]"); if (!c) return; c.checked ? state.picked.add(c.dataset.test) : state.picked.delete(c.dataset.test); updateSummary(); });
$("nHome").addEventListener("change", () => { $("nAddrBox").hidden = $("nHome").value !== "1"; });
function currentBill() {
  const chosen = state.tests.filter(t => state.picked.has(t.id));
  return { chosen, bill: computeBill(chosen.map(t => ({ mrp: Number(t.price), qty: 1, gstPercent: Number(t.gstPercent) })), { billDiscountPercent: Math.min(100, Math.max(0, Number($("nDisc").value) || 0)) }) };
}
function updateSummary() {
  const { chosen, bill } = currentBill();
  $("nChosen").textContent = chosen.length ? `Chosen: ${chosen.map(t => t.name).join(", ")}` : "No tests chosen yet.";
  const amount = $("nAmount").value === "" ? bill.totals.total : Number($("nAmount").value), money = settle(bill.totals.total, [{ amount: Math.min(amount || 0, bill.totals.total) }]);
  $("nSummary").textContent = chosen.length ? `Total ${inr(bill.totals.total)}${bill.totals.cgst + bill.totals.sgst ? ` (includes GST ${inr(bill.totals.cgst + bill.totals.sgst)})` : ""} · received ${inr(money.paid)} · balance ${inr(money.balance)}` : "";
}
for (const id of ["nDisc", "nAmount"]) $(id).addEventListener("input", updateSummary);
$("nForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const { bill } = currentBill();
  const amount = $("nAmount").value === "" ? bill.totals.total : Number($("nAmount").value);
  const r = await api("/orders", { patientId: $("nPatient").value, testIds: [...state.picked], referredBy: $("nRef").value, homeCollection: $("nHome").value === "1", collectionAddress: $("nAddr").value, discountPercent: Number($("nDisc").value) || 0, reason: $("nWhy").value, payment: { amount, mode: $("nMode").value, reference: $("nPayRef").value } });
  state.picked.clear(); $("nForm").reset(); $("nPatient").value = ""; $("nPatientChosen").textContent = ""; $("nAddrBox").hidden = true; renderTestPicker();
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
  const canManage = can(state.role, "lab.manage");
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

/* ================= test catalogue ================= */
function renderTests() {
  const q = $("tFilter").value.trim().toLowerCase();
  $("tRows").innerHTML = state.tests.filter(t => !q || `${t.name} ${t.code || ""}`.toLowerCase().includes(q)).map(t => `<tr><td><strong>${esc(t.name)}</strong>${t.code ? ` <small>${esc(t.code)}</small>` : ""}${t.active === false ? ' <span class="ph-tag">off</span>' : ""}${t.fasting ? " <small>fasting</small>" : ""}</td><td>${esc(t.sampleType)}</td><td>${inr(t.price)}${t.gstPercent ? ` <small>+GST ${esc(t.gstPercent)}%</small>` : ""}</td><td>${esc(t.turnaroundHours)} h</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(t.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No tests yet.</td></tr>';
}
$("tFilter").addEventListener("input", renderTests);
function openTest(t) {
  $("tForm").hidden = false; $("tId").value = t?.id || ""; $("tFormTitle").textContent = t ? `Edit ${t.name}` : "Add test";
  $("tName").value = t?.name || ""; $("tCode").value = t?.code || ""; $("tPrice").value = t?.price ?? ""; $("tSample").value = t?.sampleType || "blood"; $("tHours").value = t?.turnaroundHours ?? 24; $("tFasting").value = t?.fasting ? "1" : "0"; $("tGst").value = String(t?.gstPercent ?? 0); $("tActive").value = t?.active === false ? "0" : "1";
}
$("tNew").addEventListener("click", () => openTest(null)); $("tCancel").addEventListener("click", () => { $("tForm").hidden = true; });
$("tRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openTest(state.tests.find(t => t.id === b.dataset.edit)); });
$("tForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/tests", { id: $("tId").value, name: $("tName").value, code: $("tCode").value, price: $("tPrice").value, sampleType: $("tSample").value, turnaroundHours: Number($("tHours").value), fasting: $("tFasting").value === "1", gstPercent: Number($("tGst").value), active: $("tActive").value === "1" });
  $("tForm").hidden = true; notify("Test saved.", true);
}); });
