import { auth, db } from "./firebase.js?v=s2p-dbbdf0886841";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot, query, orderBy, limit, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-dbbdf0886841";
import { can } from "./rbac.js?v=s2p-dbbdf0886841";
import { normalizeBusinessType } from "./business-types.js?v=s2p-dbbdf0886841";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-dbbdf0886841";
import { todayIST, computeBill } from "./hospital-core.js?v=s2p-dbbdf0886841";

const state = { businessId: "", role: "", business: null, doctors: [], patients: [], visits: [], bills: [], busy: false, visitsUnsub: null };

async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/hospital/${encodeURIComponent(state.businessId)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function guarded(button, work) {
  if (state.busy) return;
  state.busy = true; if (button) button.disabled = true;
  try { await work(); } catch (error) { notify(error.message); }
  finally { state.busy = false; if (button) button.disabled = false; }
}

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const data = await (await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "hospital") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "Hospital"; $("phRole").textContent = mine.role;
    for (const need of ["manage", "bill"]) document.querySelectorAll(`[data-need="${need}"]`).forEach(el => { el.hidden = !can(mine.role, `hospital.${need}`); });
    $("qDate").value = todayIST(); $("qDate").min = todayIST();
    subscribe();
  } catch { notify("Could not load your hospital. Check your connection and reload."); }
});

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  const rows = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
  onSnapshot(collection(db, `${base}/hospital_doctors`), s => { state.doctors = rows(s).sort((a, b) => a.name.localeCompare(b.name)); renderDoctors(); renderDoctorPickers(); }, fail("doctors"));
  onSnapshot(collection(db, `${base}/hospital_patients`), s => { state.patients = rows(s); renderPatients(); }, fail("patients"));
  watchVisits();
  if (can(state.role, "hospital.bill")) onSnapshot(query(collection(db, `${base}/hospital_bills`), orderBy("createdAt", "desc"), limit(100)), s => { state.bills = rows(s); renderReceipts(); }, fail("receipts"));
}
// Only the chosen day's visits are loaded, not every visit ever booked.
function watchVisits() {
  state.visitsUnsub?.();
  const date = $("qDate").value || todayIST();
  state.visitsUnsub = onSnapshot(query(collection(db, `restaurants/${state.businessId}/hospital_visits`), where("date", "==", date)), s => { state.visits = s.docs.map(d => ({ id: d.id, ...d.data() })); renderQueue(); }, error => notify(`Could not load the queue: ${error.message}`));
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

/* ================= queue ================= */
const TAG = { waiting: ["warn", "Waiting"], "in-consult": ["ok", "With doctor"], done: ["ok", "Done"], "no-show": ["bad", "No-show"], cancelled: ["bad", "Cancelled"] };
function renderDoctorPickers() {
  const keep = $("qDoctor").value;
  $("qDoctor").innerHTML = `<option value="">All doctors</option>${state.doctors.map(d => `<option value="${esc(d.id)}">Dr ${esc(d.name)}${d.speciality ? ` — ${esc(d.speciality)}` : ""}</option>`).join("")}`; $("qDoctor").value = keep;
  $("vDoctor").innerHTML = state.doctors.filter(d => d.active !== false).map(d => `<option value="${esc(d.id)}">Dr ${esc(d.name)}${d.speciality ? ` — ${esc(d.speciality)}` : ""} (${inr(d.fee)})</option>`).join("") || '<option value="">Add a doctor first</option>';
}
function renderQueue() {
  const want = $("qDoctor").value, list = state.visits.filter(v => !want || v.doctorId === want).sort((a, b) => a.doctorName.localeCompare(b.doctorName) || a.token - b.token);
  const count = s => list.filter(v => v.status === s).length;
  $("qKpis").innerHTML = [["Waiting", count("waiting")], ["With doctor", count("in-consult")], ["Done", count("done")], ["Cancelled / no-show", count("cancelled") + count("no-show")]].map(([l, v]) => `<div class="ph-kpi"><b>${v}</b><span>${l}</span></div>`).join("");
  const canBill = can(state.role, "hospital.bill");
  $("qRows").innerHTML = list.map(v => {
    const [tone, label] = TAG[v.status] || ["", v.status], btn = (act, t, ghost = true) => `<button class="ph-btn ${ghost ? "ghost " : ""}small" type="button" data-act="${act}" data-id="${esc(v.id)}">${t}</button>`;
    return `<tr><td><strong>#${esc(v.token)}</strong><br><small>Dr ${esc(v.doctorName)}</small></td><td>${esc(v.patientName)}<br><small>${esc(v.uhid)}</small></td><td><span class="ph-tag ${tone}">${label}</span></td><td>${v.billId ? `<span class="ph-tag ok">paid</span><br><small>${esc(v.receiptNo)}</small>` : inr(v.fee)}</td>
      <td><div class="ph-actions" style="margin:0">${v.status === "waiting" ? btn("in-consult", "Call in", false) + btn("no-show", "No-show") + btn("cancelled", "Cancel") : ""}${v.status === "in-consult" ? btn("done", "Done", false) : ""}${canBill && !v.billId && !["cancelled", "no-show"].includes(v.status) && v.fee > 0 ? btn("pay", "Collect fee", false) : ""}</div></td></tr>`;
  }).join("") || '<tr><td colspan="5" class="ph-muted">No visits for this day.</td></tr>';
}
$("qDoctor").addEventListener("change", renderQueue); $("qDate").addEventListener("change", watchVisits);
$("qRows").addEventListener("click", event => {
  const b = event.target.closest("[data-act]"); if (!b) return;
  const v = state.visits.find(x => x.id === b.dataset.id), enc = encodeURIComponent(v.id);
  if (b.dataset.act === "pay") return openPay(v);
  let reason = "";
  if (b.dataset.act === "cancelled") { reason = prompt("Reason for cancelling this visit?") || ""; if (!reason) return; }
  guarded(b, async () => { await api(`/visits/${enc}/status`, { status: b.dataset.act, reason }); });
});

function openPay(v) {
  $("payForm").hidden = false; $("payVisit").value = v.id; $("payTitle").textContent = `Consultation fee — token #${v.token}, Dr ${v.doctorName}`; $("payMode").value = "cash"; $("payRef").value = ""; $("payDisc").value = "0"; $("payWhy").value = "";
  updatePaySummary(); $("payForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
function updatePaySummary() {
  const v = state.visits.find(x => x.id === $("payVisit").value); if (!v) return;
  const { totals } = computeBill([{ mrp: Number(v.fee), qty: 1, gstPercent: Number(v.gstPercent), discountPercent: Math.min(100, Math.max(0, Number($("payDisc").value) || 0)) }]);
  $("paySummary").textContent = `Amount to collect: ${inr(totals.total)}${v.gstPercent ? ` (includes GST ${inr(totals.cgst + totals.sgst)})` : ""}`;
}
$("payDisc").addEventListener("input", updatePaySummary); $("payCancel").addEventListener("click", () => { $("payForm").hidden = true; });
$("payForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const pct = Number($("payDisc").value) || 0;
  const r = await api(`/visits/${encodeURIComponent($("payVisit").value)}/payment`, { payment: { mode: $("payMode").value, reference: $("payRef").value }, discountPercent: pct, reason: $("payWhy").value });
  $("payForm").hidden = true; notify(`Receipt ${r.bill.receiptNo} issued.`, true); showReceipt({ id: r.id, ...r.bill });
}); });

function showReceipt(b) {
  if (!b) return;
  const t = b.totals || {};
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(b.hospitalName || state.business?.name)}</h2><p style="margin:2px 0 8px;font-size:13px">${b.gstin ? `GSTIN: ${esc(b.gstin)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>OPD fee receipt ${esc(b.receiptNo)}</strong> · ${dmy(b.date)}${b.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>Patient: ${esc(b.patientName)} (UHID ${esc(b.uhid)})<br>Token #${esc(b.token)} · ${dmy(b.visitDate)}</p>
    <table><thead><tr><th>${esc(b.item)}</th><th class="r">Amount</th></tr></thead><tbody><tr><td>Consultation${b.gstPercent ? ` (GST ${esc(b.gstPercent)}% included)` : ""}${b.discountPercent ? `<br><small>Concession ${esc(b.discountPercent)}%</small>` : ""}</td><td class="r">${inr(t.total)}</td></tr></tbody></table>
    <p style="text-align:right;margin:10px 0 0"><strong style="font-size:18px">Total ${inr(t.total)}</strong><br>${esc(b.payment?.mode)}${b.payment?.reference ? ` · ref ${esc(b.payment.reference)}` : ""}</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}

/* ================= patients ================= */
function renderPatients() {
  const q = $("pFilter").value.trim().toLowerCase();
  if (q.length < 2) { $("pRows").innerHTML = '<tr><td colspan="4" class="ph-muted">Search to find a patient. The full list is not shown on screen.</td></tr>'; return; }
  const list = state.patients.filter(p => `${p.name} ${p.phone} ${p.uhid}`.toLowerCase().includes(q)).slice(0, 50);
  $("pRows").innerHTML = list.map(p => `<tr><td><strong>${esc(p.name)}</strong> <small>${esc(p.uhid)}</small></td><td>${esc(p.age !== "" && p.age != null ? `${p.age} y` : p.dob ? dmy(p.dob) : "—")} · ${esc(p.gender)}</td><td>${esc(p.phone)}</td><td><button class="ph-btn small" type="button" data-visit="${esc(p.id)}">Book visit</button> <button class="ph-btn ghost small" type="button" data-edit="${esc(p.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No match.</td></tr>';
}
$("pFilter").addEventListener("input", renderPatients);
$("pRows").addEventListener("click", event => {
  const v = event.target.closest("[data-visit]"), e = event.target.closest("[data-edit]");
  if (v) { const p = state.patients.find(x => x.id === v.dataset.visit); $("vForm").hidden = false; $("pForm").hidden = true; $("vPatient").value = p.id; $("vTitle").textContent = `Book OPD visit for ${p.name} (${p.uhid})`; $("vDate").value = todayIST(); $("vDate").min = todayIST(); $("vForm").scrollIntoView({ behavior: "smooth", block: "start" }); }
  if (e) openPatient(state.patients.find(x => x.id === e.dataset.edit));
});
function openPatient(p) {
  $("pForm").hidden = false; $("vForm").hidden = true; $("pId").value = p?.id || ""; $("pFormTitle").textContent = p ? `Edit ${p.name}` : "Register patient";
  $("pName").value = p?.name || ""; $("pPhone").value = p?.phone || ""; $("pGender").value = p?.gender || ""; $("pAge").value = p?.age ?? ""; $("pDob").value = p?.dob || ""; $("pGuardian").value = p?.guardianName || ""; $("pAddr").value = p?.address || "";
  $("pForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("pNew").addEventListener("click", () => openPatient(null)); $("pCancel").addEventListener("click", () => { $("pForm").hidden = true; }); $("vCancel").addEventListener("click", () => { $("vForm").hidden = true; });
$("pForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api("/patients", { id: $("pId").value, name: $("pName").value, phone: $("pPhone").value, gender: $("pGender").value, age: $("pAge").value, dob: $("pDob").value, guardianName: $("pGuardian").value, address: $("pAddr").value });
  $("pForm").hidden = true; notify(r.uhid ? `Patient registered. UHID ${r.uhid}.` : "Patient saved.", true);
}); });
$("vForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api("/visits", { patientId: $("vPatient").value, doctorId: $("vDoctor").value, date: $("vDate").value });
  $("vForm").hidden = true; notify(`Token #${r.token} issued.`, true);
}); });

/* ================= receipts ================= */
function renderReceipts() {
  const today = todayIST(), day = state.bills.filter(b => b.date === today && b.status !== "void"), sum = l => l.reduce((n, b) => n + Number(b.total || 0), 0);
  $("phToday").innerHTML = [["Receipts", day.length], ["Collected", inr(sum(day))], ["Cash", inr(sum(day.filter(b => b.payment?.mode === "cash")))], ["UPI / card", inr(sum(day.filter(b => b.payment?.mode !== "cash")))]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  const canVoid = can(state.role, "hospital.void");
  $("rRows").innerHTML = state.bills.map(b => `<tr><td>${esc(b.receiptNo)}</td><td>${dmy(b.date)}</td><td>${esc(b.patientName)} <small>${esc(b.uhid)}</small></td><td>Dr ${esc(b.doctorName)}</td><td>${esc(b.payment?.mode)}</td><td>${inr(b.total)}</td><td>${b.status === "void" ? '<span class="ph-tag bad">void</span>' : '<span class="ph-tag ok">paid</span>'}</td><td><button class="ph-btn ghost small" type="button" data-view="${esc(b.id)}">View</button> ${canVoid && b.status !== "void" ? `<button class="ph-btn ghost small" type="button" data-void="${esc(b.id)}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="8" class="ph-muted">No receipts yet.</td></tr>';
}
$("rRows").addEventListener("click", event => {
  const v = event.target.closest("[data-view]"); if (v) return showReceipt(state.bills.find(b => b.id === v.dataset.view));
  const x = event.target.closest("[data-void]"); if (!x) return;
  const reason = prompt("Why is this receipt being voided? (the visit becomes unpaid again)"); if (!reason) return;
  guarded(x, async () => { await api(`/bills/${encodeURIComponent(x.dataset.void)}/void`, { reason }); notify("Receipt voided.", true); });
});

/* ================= doctors ================= */
function renderDoctors() {
  $("dRows").innerHTML = state.doctors.map(d => `<tr><td><strong>Dr ${esc(d.name)}</strong>${d.active === false ? ' <span class="ph-tag">off</span>' : ""}<br><small>${esc(d.speciality || "")}</small></td><td>${inr(d.fee)}${d.gstPercent ? ` <small>+GST ${esc(d.gstPercent)}%</small>` : ""}</td><td>${d.maxPerDay ? esc(d.maxPerDay) : "no limit"}</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(d.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No doctors yet.</td></tr>';
}
function openDoctor(d) {
  $("dForm").hidden = false; $("dId").value = d?.id || ""; $("dFormTitle").textContent = d ? `Edit Dr ${d.name}` : "Add doctor";
  $("dName").value = d?.name || ""; $("dSpec").value = d?.speciality || ""; $("dFee").value = d?.fee ?? ""; $("dGst").value = String(d?.gstPercent ?? 0); $("dMax").value = d?.maxPerDay || 0; $("dActive").value = d?.active === false ? "0" : "1";
}
$("dNew").addEventListener("click", () => openDoctor(null)); $("dCancel").addEventListener("click", () => { $("dForm").hidden = true; });
$("dRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openDoctor(state.doctors.find(d => d.id === b.dataset.edit)); });
$("dForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/doctors", { id: $("dId").value, name: $("dName").value, speciality: $("dSpec").value, fee: $("dFee").value, gstPercent: Number($("dGst").value), maxPerDay: Number($("dMax").value), active: $("dActive").value === "1" });
  $("dForm").hidden = true; notify("Doctor saved.", true);
}); });
