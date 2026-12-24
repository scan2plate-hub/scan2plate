import { auth, db } from "./firebase.js?v=s2p-93757c271fbd";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, doc, onSnapshot, query, orderBy, limit, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-93757c271fbd";
import { can } from "./rbac.js?v=s2p-93757c271fbd";
import { normalizeBusinessType } from "./business-types.js?v=s2p-93757c271fbd";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-93757c271fbd";
import { computeBill, freeSlots, bookingSpan, nowMinutesIST, todayIST, DEFAULT_OPEN, DEFAULT_CLOSE, CASHIER_MAX_DISCOUNT_PERCENT } from "./salon-core.js?v=s2p-93757c271fbd";

const state = { businessId: "", role: "", business: null, services: [], stylists: [], hours: { open: DEFAULT_OPEN, close: DEFAULT_CLOSE }, day: [], sales: [], checkout: { appointmentId: "", lines: [{}] }, busy: false, unsubDay: null };

async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/salon/${encodeURIComponent(state.businessId)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function guarded(button, work) {
  if (state.busy) return;
  state.busy = true; if (button) button.disabled = true;
  try { await work(); } catch (error) { notify(error.message); }
  finally { state.busy = false; if (button) button.disabled = false; renderCheckout(); }
}

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const data = await (await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "salon") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "Salon"; $("phRole").textContent = mine.role;
    document.querySelectorAll('[data-need="manage"]').forEach(el => { el.hidden = !can(mine.role, "salon.manage"); });
    $("bDate").value = todayIST();
    subscribe(); watchDay();
  } catch { notify("Could not load your salon. Check your connection and reload."); }
});

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  onSnapshot(collection(db, `${base}/salon_services`), s => { state.services = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderAll(); }, fail("services"));
  onSnapshot(collection(db, `${base}/salon_stylists`), s => { state.stylists = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderAll(); }, fail("stylists"));
  onSnapshot(doc(db, `${base}/salon_config/main`), s => { const d = s.exists() ? s.data() : {}; state.hours = { open: d.open || DEFAULT_OPEN, close: d.close || DEFAULT_CLOSE }; $("hOpen").value = state.hours.open; $("hClose").value = state.hours.close; renderStarts(); }, () => {});
  onSnapshot(query(collection(db, `${base}/salon_sales`), orderBy("createdAt", "desc"), limit(100)), s => { state.sales = s.docs.map(d => ({ id: d.id, ...d.data() })); renderSales(); }, fail("sales"));
}
function watchDay() {
  state.unsubDay?.();
  const date = $("bDate").value || todayIST();
  state.unsubDay = onSnapshot(query(collection(db, `restaurants/${state.businessId}/salon_appointments`), where("date", "==", date)), s => {
    state.day = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.startMin - b.startMin); renderDay(); renderStarts();
  }, error => notify(`Could not load appointments: ${error.message}`));
}
$("bDate").addEventListener("change", watchDay);

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });
const stylistName = id => state.stylists.find(s => s.id === id)?.name || "—";
const serviceById = id => state.services.find(s => s.id === id);
function renderAll() { renderDay(); renderForm(); renderCheckout(); renderServices(); renderStylists(); }

/* ================= appointment book ================= */
const STATUS = { booked: ["ok", "Booked"], completed: ["", "Billed"], cancelled: ["bad", "Cancelled"], no_show: ["warn", "No-show"] };
function renderDay() {
  $("bList").innerHTML = state.day.length ? state.day.map(a => {
    const [tone, label] = STATUS[a.status] || ["", a.status];
    const open = a.status === "booked";
    return `<div class="ph-appt ${open ? "" : "done"}"><div><strong>${esc(a.start)}–${esc(a.end)}</strong><br><span class="ph-tag ${tone}">${label}</span></div>
      <div><strong>${esc(a.customer?.name)}</strong> · ${esc(a.customer?.phone)}<br><small>${esc((a.services || []).map(s => s.name).join(", "))} · with ${esc(a.stylistName)}${a.notes ? ` · ${esc(a.notes)}` : ""}</small></div>
      <div class="ph-actions" style="margin:0">${open ? `<button class="ph-btn small" data-bill="${esc(a.id)}" type="button">Bill</button><button class="ph-btn ghost small" data-move="${esc(a.id)}" type="button">Move</button><button class="ph-btn ghost small" data-cancel="${esc(a.id)}" type="button">Cancel</button><button class="ph-btn ghost small" data-noshow="${esc(a.id)}" type="button">No-show</button>` : ""}</div></div>`;
  }).join("") : '<p class="ph-muted">No appointments on this day.</p>';
}
$("bList").addEventListener("click", event => {
  const t = event.target.closest("button"); if (!t) return;
  const id = t.dataset.bill || t.dataset.move || t.dataset.cancel || t.dataset.noshow;
  const a = state.day.find(x => x.id === id); if (!a) return;
  if (t.dataset.bill) return startCheckout(a);
  if (t.dataset.move) return openForm(a);
  if (t.dataset.cancel) { const reason = prompt("Reason for cancelling?"); if (reason) guarded(t, async () => { await api(`/appointments/${encodeURIComponent(id)}/cancel`, { reason }); notify("Appointment cancelled.", true); }); return; }
  if (t.dataset.noshow && confirm("Mark this customer as a no-show?")) guarded(t, async () => { await api(`/appointments/${encodeURIComponent(id)}/no-show`, {}); notify("Marked as no-show.", true); });
});

/* ---- booking form ---- */
let formDayAppointments = [];
let unsubForm = null;
function renderForm() {
  const keep = $("bStylist").value;
  $("bStylist").innerHTML = state.stylists.filter(s => s.active !== false).map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  if (keep) $("bStylist").value = keep;
  const checked = new Set([...document.querySelectorAll("#bServices input:checked")].map(i => i.value));
  $("bServices").innerHTML = state.services.filter(s => s.active !== false).map(s => `<label><input type="checkbox" value="${esc(s.id)}" ${checked.has(s.id) ? "checked" : ""} /> ${esc(s.name)} <small>(${s.durationMin} min · ${inr(s.price)})</small></label>`).join("") || '<span class="ph-muted">Add services first.</span>';
}
function selectedServices() { return [...document.querySelectorAll("#bServices input:checked")].map(i => serviceById(i.value)).filter(Boolean); }
function renderStarts() {
  const services = selectedServices();
  const { duration } = bookingSpan(0, services);
  const date = $("bWhen").value, stylistId = $("bStylist").value, editing = $("bId").value;
  $("bSummary").textContent = duration ? `${duration} minutes · ${inr(services.reduce((n, s) => n + Number(s.price), 0))} at today's prices` : "";
  const existing = formDayAppointments.filter(a => a.stylistId === stylistId).map(a => (a.id === editing ? { ...a, status: "cancelled" } : a));
  const slots = duration && date ? freeSlots(existing, { ...state.hours, duration, notBefore: date === todayIST() ? nowMinutesIST() : 0 }) : [];
  const keep = $("bStart").value;
  $("bStart").innerHTML = slots.length ? slots.map(t => `<option>${t}</option>`).join("") : `<option value="">${duration ? "No free time" : "Choose services first"}</option>`;
  if (slots.includes(keep)) $("bStart").value = keep;
}
function watchFormDay() {
  unsubForm?.();
  const date = $("bWhen").value; if (!date) { formDayAppointments = []; return renderStarts(); }
  unsubForm = onSnapshot(query(collection(db, `restaurants/${state.businessId}/salon_appointments`), where("date", "==", date)), s => { formDayAppointments = s.docs.map(d => ({ id: d.id, ...d.data() })); renderStarts(); });
}
function openForm(appt) {
  $("bForm").hidden = false;
  $("bId").value = appt?.id || "";
  $("bFormTitle").textContent = appt ? `Move ${appt.customer?.name}'s appointment` : "New appointment";
  $("bName").value = appt?.customer?.name || ""; $("bPhone").value = appt?.customer?.phone || "";
  $("bName").disabled = $("bPhone").disabled = $("bNotes").disabled = Boolean(appt);
  renderForm();
  document.querySelectorAll("#bServices input").forEach(i => { i.checked = Boolean(appt?.serviceIds?.includes(i.value)); i.disabled = Boolean(appt); });
  $("bStylist").value = appt?.stylistId || $("bStylist").value;
  $("bWhen").value = appt?.date || $("bDate").value || todayIST();
  $("bNotes").value = appt?.notes || "";
  watchFormDay();
  $("bForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("bNew").addEventListener("click", () => openForm(null));
$("bCancel").addEventListener("click", () => { $("bForm").hidden = true; unsubForm?.(); });
for (const id of ["bStylist", "bServices"]) $(id).addEventListener("change", renderStarts);
$("bWhen").addEventListener("change", watchFormDay);
$("bForm").addEventListener("submit", event => {
  event.preventDefault();
  guarded(event.submitter, async () => {
    const id = $("bId").value;
    if (!$("bStart").value) throw new Error("Choose a start time.");
    if (id) await api(`/appointments/${encodeURIComponent(id)}/reschedule`, { stylistId: $("bStylist").value, date: $("bWhen").value, start: $("bStart").value });
    else await api("/appointments", { customer: { name: $("bName").value, phone: $("bPhone").value }, stylistId: $("bStylist").value, date: $("bWhen").value, start: $("bStart").value, serviceIds: selectedServices().map(s => s.id), notes: $("bNotes").value });
    $("bForm").hidden = true; unsubForm?.(); $("bDate").value = $("bWhen").value; watchDay();
    notify(id ? "Appointment moved." : "Appointment booked.", true);
  });
});

/* ================= checkout ================= */
function startCheckout(appt) {
  state.checkout = { appointmentId: appt?.id || "", lines: appt ? appt.serviceIds.map(serviceId => ({ serviceId, stylistId: appt.stylistId })) : [{}] };
  $("cName").value = appt?.customer?.name || ""; $("cPhone").value = appt?.customer?.phone || "";
  $("cFrom").textContent = appt ? `Appointment: ${appt.customer?.name}, ${appt.start}. Prices are taken from today's service list.` : "Walk-in bill. Choose a service and the stylist who did it.";
  renderCheckout(); showTab("checkout");
}
function checkoutLines() {
  return state.checkout.lines.map(l => { const s = serviceById(l.serviceId), st = state.stylists.find(x => x.id === l.stylistId); return s && st ? { serviceId: s.id, stylistId: st.id, name: s.name, mrp: Number(s.price), gstPercent: Number(s.gstPercent), qty: Number(l.qty) || 1, commissionPercent: Number(st.commissionPercent || 0) } : null; }).filter(Boolean);
}
function renderCheckout() {
  const svc = '<option value="">Service…</option>' + state.services.filter(s => s.active !== false).map(s => `<option value="${esc(s.id)}">${esc(s.name)} — ${inr(s.price)}</option>`).join("");
  const sty = '<option value="">Stylist…</option>' + state.stylists.filter(s => s.active !== false).map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  $("cLines").innerHTML = state.checkout.lines.map((l, i) => `<div class="ph-actions" data-i="${i}" style="align-items:center"><select data-f="serviceId" style="flex:2">${svc}</select><select data-f="stylistId" style="flex:1">${sty}</select><input data-f="qty" type="number" min="1" max="10" step="1" value="${l.qty || 1}" style="width:70px" aria-label="Quantity" /><button class="ph-btn ghost small" type="button" data-rm="${i}" aria-label="Remove">×</button></div>`).join("");
  document.querySelectorAll("#cLines [data-i]").forEach(row => { const l = state.checkout.lines[Number(row.dataset.i)]; row.querySelector('[data-f="serviceId"]').value = l.serviceId || ""; row.querySelector('[data-f="stylistId"]').value = l.stylistId || ""; });
  const lines = checkoutLines();
  const { totals } = computeBill(lines, { billDiscountPercent: Math.min(100, Math.max(0, Number($("cDisc").value) || 0)) });
  $("cTotals").innerHTML = lines.length ? `<div><span>Subtotal</span><span>${inr(totals.subtotal)}</span></div>${totals.discount ? `<div><span>Discount</span><span>− ${inr(totals.discount)}</span></div>` : ""}<div><span>Taxable value</span><span>${inr(totals.taxable)}</span></div><div><span>CGST + SGST</span><span>${inr(totals.cgst + totals.sgst)}</span></div>${totals.roundOff ? `<div><span>Round off</span><span>${inr(totals.roundOff)}</span></div>` : ""}<div class="grand"><span>Total</span><span>${inr(totals.total)}</span></div>` : "";
  $("cGo").disabled = !lines.length || state.busy || lines.length !== state.checkout.lines.length;
}
$("cLines").addEventListener("change", event => { const row = event.target.closest("[data-i]"); if (!row) return; state.checkout.lines[Number(row.dataset.i)][event.target.dataset.f] = event.target.value; renderCheckout(); });
$("cLines").addEventListener("click", event => { const b = event.target.closest("[data-rm]"); if (!b) return; state.checkout.lines.splice(Number(b.dataset.rm), 1); if (!state.checkout.lines.length) state.checkout.lines = [{}]; renderCheckout(); });
$("cAdd").addEventListener("click", () => { state.checkout.lines.push({}); renderCheckout(); });
$("cDisc").addEventListener("input", renderCheckout);
$("cReset").addEventListener("click", () => startCheckout(null));
$("cGo").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const pct = Math.min(100, Math.max(0, Number($("cDisc").value) || 0));
  if (state.role === "cashier" && pct > CASHIER_MAX_DISCOUNT_PERCENT) return notify(`Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
  const r = await api("/checkout", { appointmentId: state.checkout.appointmentId, lines: checkoutLines().map(l => ({ serviceId: l.serviceId, stylistId: l.stylistId, qty: l.qty })), billDiscountPercent: pct, payment: { mode: $("cPay").value }, customer: { name: $("cName").value, phone: $("cPhone").value } });
  $("cDisc").value = "0"; $("cPay").value = "cash"; startCheckout(null);
  notify(`Bill ${r.sale.invoiceNo} saved.`, true);
  showInvoice({ id: r.id, ...r.sale });
}));

/* ---- invoice ---- */
function showInvoice(sale) {
  if (!sale) return;
  const rows = (sale.lines || []).map(l => `<tr><td>${esc(l.name)}<br><small>by ${esc(l.stylistName)}</small></td><td class="r">${l.qty}</td><td class="r">${inr(l.price)}</td><td class="r">${l.gstPercent}%</td><td class="r">${inr(l.net)}</td></tr>`).join("");
  const t = sale.totals || {};
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(sale.salonName || state.business?.name)}</h2><p style="margin:2px 0 8px;font-size:13px">${sale.gstin ? `GSTIN: ${esc(sale.gstin)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>Tax invoice ${esc(sale.invoiceNo)}</strong> · ${dmy(sale.date)}${sale.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>Customer: ${esc(sale.customer?.name || "Walk-in")} ${esc(sale.customer?.phone || "")}</p>
    <table><thead><tr><th>Service</th><th class="r">Qty</th><th class="r">Price</th><th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <p style="text-align:right;margin:10px 0 0">Taxable ${inr(t.taxable)} · CGST ${inr(t.cgst)} · SGST ${inr(t.sgst)}${t.discount ? ` · Discount ${inr(t.discount)}` : ""}${t.roundOff ? ` · Round off ${inr(t.roundOff)}` : ""}<br><strong style="font-size:18px">Total ${inr(t.total)}</strong> (${esc(sale.payment?.mode)}${sale.payment?.status === "due" ? ", payment due" : ""})</p>
    <p style="font-size:12px;color:#6b7280">Prices are inclusive of GST.</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}

/* ================= services & stylists ================= */
function renderServices() {
  $("sRows").innerHTML = state.services.map(s => `<tr><td><strong>${esc(s.name)}</strong>${s.active === false ? ' <span class="ph-tag">off</span>' : ""}<br><small>${esc(s.category || "")}</small></td><td>${s.durationMin} min</td><td>${inr(s.price)}</td><td>${s.gstPercent}%</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(s.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No services yet.</td></tr>';
}
function openService(s) {
  $("sForm").hidden = false; $("sId").value = s?.id || ""; $("sFormTitle").textContent = s ? `Edit ${s.name}` : "Add service";
  $("sName").value = s?.name || ""; $("sCat").value = s?.category || ""; $("sDur").value = s?.durationMin || 30; $("sPrice").value = s?.price || ""; $("sGst").value = String(s?.gstPercent ?? 18); $("sActive").value = s?.active === false ? "0" : "1";
}
$("sNew").addEventListener("click", () => openService(null));
$("sCancel").addEventListener("click", () => { $("sForm").hidden = true; });
$("sRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openService(serviceById(b.dataset.edit)); });
$("sForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/services", { id: $("sId").value, name: $("sName").value, category: $("sCat").value, durationMin: Number($("sDur").value), price: $("sPrice").value, gstPercent: Number($("sGst").value), active: $("sActive").value === "1" });
  $("sForm").hidden = true; notify("Service saved.", true);
}); });

function renderStylists() {
  $("tRows").innerHTML = state.stylists.map(s => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.phone || "—")}</td><td>${esc(s.commissionPercent || 0)}%</td><td>${s.active === false ? '<span class="ph-tag">not available</span>' : '<span class="ph-tag ok">working</span>'}</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(s.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No stylists yet.</td></tr>';
}
function openStylist(s) {
  $("tForm").hidden = false; $("tId").value = s?.id || ""; $("tFormTitle").textContent = s ? `Edit ${s.name}` : "Add stylist";
  $("tName").value = s?.name || ""; $("tPhone").value = s?.phone || ""; $("tComm").value = s?.commissionPercent ?? 0; $("tActive").value = s?.active === false ? "0" : "1";
}
$("tNew").addEventListener("click", () => openStylist(null));
$("tCancel").addEventListener("click", () => { $("tForm").hidden = true; });
$("tRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openStylist(state.stylists.find(s => s.id === b.dataset.edit)); });
$("tForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/stylists", { id: $("tId").value, name: $("tName").value, phone: $("tPhone").value, commissionPercent: $("tComm").value, active: $("tActive").value === "1" });
  $("tForm").hidden = true; notify("Stylist saved.", true);
}); });
$("hForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api("/settings", { open: $("hOpen").value, close: $("hClose").value }); notify("Opening hours saved.", true); }); });

/* ================= sales ================= */
function renderSales() {
  const today = todayIST(), paid = state.sales.filter(s => s.status !== "void"), day = paid.filter(s => s.date === today);
  const sum = (list, f) => list.reduce((n, s) => n + Number(f(s) || 0), 0);
  $("phToday").innerHTML = [["Bills", day.length], ["Sales", inr(sum(day, s => s.totals?.total))], ["GST collected", inr(sum(day, s => s.totals?.cgst) + sum(day, s => s.totals?.sgst))], ["Credit due", inr(sum(day.filter(s => s.payment?.status === "due"), s => s.totals?.total))], ["Commission payable", inr(sum(day, s => s.commissionTotal))]]
    .map(([label, value]) => `<div class="ph-kpi"><b>${esc(value)}</b><span>${label}</span></div>`).join("");
  const byStylist = new Map();
  for (const s of day) for (const l of s.lines || []) { const e = byStylist.get(l.stylistId) || { name: l.stylistName, services: 0, taxable: 0, commission: 0 }; e.services += l.qty; e.taxable += Number(l.taxable); e.commission += Number(l.commission); byStylist.set(l.stylistId, e); }
  $("phComm").innerHTML = byStylist.size ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Stylist</th><th>Services</th><th>Service value (pre-GST)</th><th>Commission</th></tr></thead><tbody>${[...byStylist.values()].map(e => `<tr><td>${esc(e.name)}</td><td>${e.services}</td><td>${inr(e.taxable)}</td><td>${inr(e.commission)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">No billed services today.</p>';
  const canVoid = can(state.role, "salon.void");
  $("phSaleRows").innerHTML = state.sales.map(s => `<tr><td>${esc(s.invoiceNo)}</td><td>${dmy(s.date)}</td><td>${esc(s.customer?.name || "Walk-in")}</td><td>${esc(s.payment?.mode)}${s.payment?.status === "due" ? ' <span class="ph-tag warn">due</span>' : ""}</td><td>${inr(s.totals?.total)}</td><td>${s.status === "void" ? '<span class="ph-tag bad">void</span>' : '<span class="ph-tag ok">paid</span>'}</td><td><button class="ph-btn ghost small" type="button" data-view="${esc(s.id)}">View</button> ${canVoid && s.status !== "void" ? `<button class="ph-btn ghost small" type="button" data-void="${esc(s.id)}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No bills yet.</td></tr>';
}
$("phSaleRows").addEventListener("click", event => {
  const view = event.target.closest("[data-view]"); if (view) return showInvoice(state.sales.find(s => s.id === view.dataset.view));
  const v = event.target.closest("[data-void]"); if (!v) return;
  const reason = prompt("Why is this bill being voided? (the appointment becomes billable again)"); if (!reason) return;
  guarded(v, async () => { await api(`/sales/${encodeURIComponent(v.dataset.void)}/void`, { reason }); notify("Bill voided.", true); });
});

renderAll();
