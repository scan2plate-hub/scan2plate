import { auth, db } from "./firebase.js?v=s2p-91f10b48200f";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-91f10b48200f";
import { can } from "./rbac.js?v=s2p-91f10b48200f";
import { normalizeBusinessType } from "./business-types.js?v=s2p-91f10b48200f";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-91f10b48200f";
import { EVENT_TYPES, balanceOf, paymentStatus, todayIST, computeBill, CASHIER_MAX_DISCOUNT_PERCENT } from "./photo-core.js?v=s2p-91f10b48200f";

const state = { businessId: "", role: "", business: null, bookings: [], packages: [], team: [], payments: [], busy: false };

async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/photography/${encodeURIComponent(state.businessId)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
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
    if (!mine || normalizeBusinessType(mine.businessType) !== "photography") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "Studio"; $("phRole").textContent = mine.role;
    document.querySelectorAll('[data-need="manage"]').forEach(el => { el.hidden = !can(mine.role, "photo.manage"); });
    $("bType").innerHTML = EVENT_TYPES.map(t => `<option value="${t}">${t.replace("-", " ")}</option>`).join("");
    subscribe();
  } catch { notify("Could not load your studio. Check your connection and reload."); }
});

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  const rows = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
  onSnapshot(collection(db, `${base}/photo_bookings`), s => { state.bookings = rows(s).sort((a, b) => String(a.eventDate).localeCompare(String(b.eventDate))); renderBookings(); renderCalendar(); }, fail("bookings"));
  onSnapshot(collection(db, `${base}/photo_packages`), s => { state.packages = rows(s).sort((a, b) => a.price - b.price); renderPackages(); renderBookingForm(); }, fail("packages"));
  onSnapshot(collection(db, `${base}/photo_team`), s => { state.team = rows(s); renderTeam(); renderBookingForm(); }, fail("team"));
  onSnapshot(query(collection(db, `${base}/photo_payments`), orderBy("createdAt", "desc"), limit(100)), s => { state.payments = rows(s); renderPayments(); }, fail("payments"));
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

/* ================= bookings ================= */
const TAG = { enquiry: ["", "Enquiry"], confirmed: ["ok", "Confirmed"], shot: ["warn", "Shot"], delivered: ["ok", "Delivered"], cancelled: ["bad", "Cancelled"] };
const byId = id => state.bookings.find(b => b.id === id);
function renderBookings() {
  const q = $("bFilter").value.trim().toLowerCase(), want = $("bStatus").value, today = todayIST();
  const live = state.bookings.filter(b => b.status !== "cancelled");
  const owed = live.reduce((n, b) => n + balanceOf(b), 0);
  $("bKpis").innerHTML = [["Enquiries", live.filter(b => b.status === "enquiry").length], ["Upcoming shoots", live.filter(b => b.status === "confirmed" && b.eventDate >= today).length], ["To deliver", live.filter(b => b.status === "shot").length], ["Balance to collect", inr(owed)]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  const canManage = can(state.role, "photo.manage"), canCollect = can(state.role, "photo.collect");
  const list = state.bookings.filter(b => (want === "all" || (want ? b.status === want : !["delivered", "cancelled"].includes(b.status))) && (!q || `${b.clientName} ${b.phone} ${b.invoiceNo}`.toLowerCase().includes(q)));
  $("bRows").innerHTML = list.map(b => {
    const [tone, label] = TAG[b.status] || ["", b.status], due = balanceOf(b), btn = (act, text, ghost = true) => `<button class="ph-btn ${ghost ? "ghost " : ""}small" type="button" data-act="${act}" data-id="${esc(b.id)}">${text}</button>`;
    const live = ["enquiry", "confirmed"].includes(b.status);
    return `<tr><td>${dmy(b.eventDate)}${b.startTime ? `<br><small>${esc(b.startTime)}</small>` : ""}</td><td><strong>${esc(b.clientName)}</strong><br><small>${esc(b.phone)}</small></td>
      <td>${esc(b.eventType)}<br><small>${esc(b.packageName)}</small></td><td>${esc((b.photographerNames || []).join(", ") || "—")}</td>
      <td>${inr(b.total)}<br><small>${due ? `due ${inr(due)}` : '<span class="ph-tag ok">paid</span>'}</small></td><td><span class="ph-tag ${tone}">${label}</span>${b.invoiceNo ? `<br><small>${esc(b.invoiceNo)}</small>` : ""}</td>
      <td><div class="ph-actions" style="margin:0">${live ? btn("edit", "Edit") : ""}${b.status === "enquiry" ? btn("confirm", "Confirm", false) : ""}${live ? btn("resched", "Reschedule") : ""}${canCollect && due > 0 && b.status !== "cancelled" ? btn("pay", "Payment", false) : ""}${b.status === "confirmed" && b.eventDate <= today ? btn("shot", "Mark shot", false) : ""}${b.status === "shot" ? btn("delivered", "Mark delivered", false) : ""}${canCollect && ["confirmed", "shot", "delivered"].includes(b.status) ? btn("invoice", b.invoiceNo ? "Invoice" : "Issue invoice") : ""}${canManage && ["enquiry", "confirmed", "shot"].includes(b.status) ? btn("cancel", "Cancel") : ""}</div></td></tr>`;
  }).join("") || '<tr><td colspan="7" class="ph-muted">No bookings.</td></tr>';
  renderPayments();
}
$("bFilter").addEventListener("input", renderBookings); $("bStatus").addEventListener("change", renderBookings);

$("bRows").addEventListener("click", event => {
  const b = event.target.closest("[data-act]"); if (!b) return;
  const booking = byId(b.dataset.id), id = booking.id, enc = encodeURIComponent(id);
  switch (b.dataset.act) {
    case "edit": return openBooking(booking);
    case "pay": return openPay(booking);
    case "confirm": return guarded(b, async () => { await api(`/bookings/${enc}/confirm`, {}); notify("Booking confirmed. The photographers are reserved for that day.", true); });
    case "resched": { const date = prompt("New event date (YYYY-MM-DD)", booking.eventDate); if (!date || date === booking.eventDate) return; return guarded(b, async () => { await api(`/bookings/${enc}/reschedule`, { eventDate: date }); notify("Booking moved.", true); }); }
    case "shot": return guarded(b, async () => { await api(`/bookings/${enc}/status`, { status: "shot" }); notify("Marked as shot.", true); });
    case "delivered": {
      let reason = "";
      if (balanceOf(booking) > 0) { reason = prompt(`₹${balanceOf(booking).toFixed(2)} is still due. Only a manager can deliver with a balance. Reason?`) || ""; if (!reason) return; }
      return guarded(b, async () => { await api(`/bookings/${enc}/status`, { status: "delivered", reason }); notify("Marked as delivered.", true); });
    }
    case "cancel": { const reason = prompt(`Why is this booking being cancelled? ${booking.paid ? `(${inr(booking.paid)} was paid and will be shown as refund due)` : ""}`); if (!reason) return; return guarded(b, async () => { await api(`/bookings/${enc}/cancel`, { reason }); notify("Booking cancelled and the date released.", true); }); }
    case "invoice": return guarded(b, async () => { const r = await api(`/bookings/${enc}/invoice`, {}); showInvoice({ ...booking, invoiceNo: r.invoiceNo, invoiceDate: booking.invoiceDate || todayIST() }); });
  }
});

/* ---- booking form ---- */
function renderBookingForm() {
  const keep = $("bPackage").value;
  $("bPackage").innerHTML = state.packages.filter(p => p.active !== false).map(p => `<option value="${esc(p.id)}">${esc(p.name)} — ${inr(p.price)}</option>`).join("") || '<option value="">Add a package first</option>';
  if (keep) $("bPackage").value = keep;
  const picked = new Set([...document.querySelectorAll("#bTeam input:checked")].map(i => i.value));
  $("bTeam").innerHTML = state.team.filter(t => t.active !== false).map(t => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" value="${esc(t.id)}" ${picked.has(t.id) ? "checked" : ""}> ${esc(t.name)}</label>`).join("") || '<span class="ph-muted">Add photographers under Packages &amp; team.</span>';
  updateSummary();
}
function updateSummary() {
  const p = state.packages.find(x => x.id === $("bPackage").value);
  if (!p) { $("bSummary").textContent = ""; return; }
  const { totals } = computeBill([{ mrp: Number(p.price), qty: 1, gstPercent: Number(p.gstPercent), discountPercent: Math.min(100, Math.max(0, Number($("bDisc").value) || 0)) }]);
  $("bSummary").textContent = `Total ${inr(totals.total)} including GST (${inr(totals.cgst + totals.sgst)} GST). ${p.inclusions ? "Includes: " + p.inclusions : ""}`;
}
for (const id of ["bPackage", "bDisc"]) $(id).addEventListener("input", updateSummary);
function openBooking(b) {
  $("bForm").hidden = false; $("payForm").hidden = true; $("bId").value = b?.id || ""; $("bFormTitle").textContent = b ? `Edit booking for ${b.clientName}` : "New booking";
  renderBookingForm();
  $("bClient").value = b?.clientName || ""; $("bPhone").value = b?.phone || ""; $("bType").value = b?.eventType || "wedding"; $("bDate").value = b?.eventDate || ""; $("bTime").value = b?.startTime || ""; $("bVenue").value = b?.venue || ""; $("bNotes").value = b?.notes || ""; $("bDisc").value = b?.discountPercent || 0;
  if (b?.packageId) $("bPackage").value = b.packageId;
  document.querySelectorAll("#bTeam input").forEach(i => { i.checked = (b?.photographerIds || []).includes(i.value); });
  const fixed = b?.status === "confirmed";           // the server refuses these changes after confirmation
  for (const id of ["bPackage", "bDisc", "bDate"]) $(id).disabled = fixed;
  document.querySelectorAll("#bTeam input").forEach(i => { i.disabled = fixed; });
  updateSummary(); $("bForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("bNew").addEventListener("click", () => openBooking(null));
$("bCancelForm").addEventListener("click", () => { $("bForm").hidden = true; });
$("bForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const pct = Math.min(100, Math.max(0, Number($("bDisc").value) || 0));
  if (state.role === "cashier" && pct > CASHIER_MAX_DISCOUNT_PERCENT) throw new Error(`Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
  await api("/bookings", { id: $("bId").value, clientName: $("bClient").value, phone: $("bPhone").value, eventType: $("bType").value, eventDate: $("bDate").value, startTime: $("bTime").value, venue: $("bVenue").value, notes: $("bNotes").value, packageId: $("bPackage").value, discountPercent: pct, photographerIds: [...document.querySelectorAll("#bTeam input:checked")].map(i => i.value) });
  $("bForm").hidden = true; notify("Booking saved. Take an advance and confirm it to reserve the photographers.", true);
}); });

/* ---- payment ---- */
function openPay(b) {
  $("payForm").hidden = false; $("bForm").hidden = true; $("payBooking").value = b.id; $("payTitle").textContent = `Payment from ${b.clientName} — balance ${inr(balanceOf(b))}`;
  $("payAmount").value = balanceOf(b).toFixed(2); $("payRef").value = ""; $("payMode").value = "upi"; $("payForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("payCancel").addEventListener("click", () => { $("payForm").hidden = true; });
$("payForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api(`/bookings/${encodeURIComponent($("payBooking").value)}/payments`, { amount: Number($("payAmount").value), payment: { mode: $("payMode").value, reference: $("payRef").value } });
  $("payForm").hidden = true; notify(`Receipt ${r.receipt.receiptNo} issued.`, true); showReceipt({ id: r.id, ...r.receipt });
}); });

/* ---- documents ---- */
function showReceipt(r) {
  if (!r) return;
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(r.studioName || state.business?.name)}</h2>
    <p style="margin:6px 0 10px"><strong>Payment receipt ${esc(r.receiptNo)}</strong> · ${dmy(r.date)}<br>Received from ${esc(r.clientName)} (${esc(r.phone)})<br>${esc(r.eventType)} on ${dmy(r.eventDate)} · ${esc(r.packageName)}</p>
    <p style="margin:0"><strong style="font-size:18px">${inr(r.amount)}</strong> by ${esc(r.payment?.mode)}${r.payment?.reference ? ` · ref ${esc(r.payment.reference)}` : ""}<br>Balance after this payment: ${inr(r.balanceAfter)}</p>
    <p style="font-size:12px;color:#6b7280">This is a payment receipt, not a tax invoice.</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}
function showInvoice(b) {
  const t = b.totals || {};
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(state.business?.name)}</h2><p style="margin:2px 0 8px;font-size:13px">${b.invoiceGstin ? `GSTIN: ${esc(b.invoiceGstin)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>Tax invoice ${esc(b.invoiceNo)}</strong> · ${dmy(b.invoiceDate)}<br>Client: ${esc(b.clientName)} · ${esc(b.phone)}</p>
    <table><thead><tr><th>Service (SAC ${esc(b.hsn || "998383")})</th><th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody><tr><td>${esc(b.packageName)} — ${esc(b.eventType)} on ${dmy(b.eventDate)}${b.venue ? `<br><small>${esc(b.venue)}</small>` : ""}</td><td class="r">${esc(b.gstPercent)}%</td><td class="r">${inr(t.total)}</td></tr></tbody></table>
    <p style="text-align:right;margin:10px 0 0">Taxable ${inr(t.taxable)} · CGST ${inr(t.cgst)} · SGST ${inr(t.sgst)}${t.discount ? ` · Discount ${inr(t.discount)}` : ""}<br><strong style="font-size:18px">Total ${inr(t.total)}</strong><br>Paid ${inr(b.paid)} · Balance ${inr(balanceOf(b))}</p>
    <p style="font-size:12px;color:#6b7280">Prices are inclusive of GST.</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}

/* ================= calendar ================= */
function renderCalendar() {
  const today = todayIST(), list = state.bookings.filter(b => b.status === "confirmed" && b.eventDate >= today);
  $("calList").innerHTML = list.length ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Date</th><th>Time</th><th>Client</th><th>Event</th><th>Venue</th><th>Team</th></tr></thead><tbody>${list.map(b => `<tr><td>${dmy(b.eventDate)}</td><td>${esc(b.startTime || "—")}</td><td>${esc(b.clientName)}</td><td>${esc(b.eventType)}</td><td>${esc(b.venue || "—")}</td><td>${esc((b.photographerNames || []).join(", "))}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">No confirmed shoots coming up.</p>';
}

/* ================= payments ================= */
function renderPayments() {
  const today = todayIST(), day = state.payments.filter(r => r.date === today);
  const sum = list => list.reduce((n, r) => n + Number(r.amount || 0), 0);
  $("phToday").innerHTML = [["Payments", day.length], ["Collected", inr(sum(day))], ["Cash", inr(sum(day.filter(r => r.payment?.mode === "cash")))], ["UPI / card", inr(sum(day.filter(r => r.payment?.mode !== "cash")))]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  $("rRows").innerHTML = state.payments.map(r => `<tr><td>${esc(r.receiptNo)}</td><td>${dmy(r.date)}</td><td>${esc(r.clientName)}</td><td>${esc(r.payment?.mode)}</td><td>${inr(r.amount)}</td><td>${inr(r.balanceAfter)}</td><td><button class="ph-btn ghost small" type="button" data-view="${esc(r.id)}">View</button></td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No payments yet.</td></tr>';
}
$("rRows").addEventListener("click", event => { const v = event.target.closest("[data-view]"); if (v) showReceipt(state.payments.find(r => r.id === v.dataset.view)); });

/* ================= packages and team ================= */
function renderPackages() {
  $("pkRows").innerHTML = state.packages.map(p => `<tr><td><strong>${esc(p.name)}</strong>${p.active === false ? ' <span class="ph-tag">off</span>' : ""}<br><small>${esc(p.inclusions || "")}</small></td><td>${inr(p.price)}</td><td>${esc(p.gstPercent)}%</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(p.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No packages yet.</td></tr>';
}
function openPackage(p) {
  $("pkForm").hidden = false; $("pkId").value = p?.id || ""; $("pkFormTitle").textContent = p ? `Edit ${p.name}` : "Add package";
  $("pkName").value = p?.name || ""; $("pkPrice").value = p?.price || ""; $("pkGst").value = String(p?.gstPercent ?? 18); $("pkActive").value = p?.active === false ? "0" : "1"; $("pkInc").value = p?.inclusions || "";
}
$("pkNew").addEventListener("click", () => openPackage(null)); $("pkCancel").addEventListener("click", () => { $("pkForm").hidden = true; });
$("pkRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openPackage(state.packages.find(p => p.id === b.dataset.edit)); });
$("pkForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/packages", { id: $("pkId").value, name: $("pkName").value, price: $("pkPrice").value, gstPercent: Number($("pkGst").value), active: $("pkActive").value === "1", inclusions: $("pkInc").value });
  $("pkForm").hidden = true; notify("Package saved.", true);
}); });
function renderTeam() {
  $("tmList").innerHTML = state.team.map(t => `<span class="ph-tag ${t.active === false ? "" : "ok"}" style="margin:4px">${esc(t.name)}${t.active === false ? " (off)" : ""}</span>`).join("") || '<p class="ph-muted">No photographers yet.</p>';
}
$("tmForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api("/team", { name: $("tmName").value, phone: $("tmPhone").value }); $("tmName").value = ""; $("tmPhone").value = ""; notify("Photographer added.", true); }); });
