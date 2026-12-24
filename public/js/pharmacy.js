import { auth, db } from "./firebase.js?v=s2p-aea9290dfb7b";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, getDoc, onSnapshot, query, orderBy, limit
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-aea9290dfb7b";
import { can } from "./rbac.js?v=s2p-aea9290dfb7b";
import { normalizeBusinessType } from "./business-types.js?v=s2p-aea9290dfb7b";
import {
  computeBill, stockAlerts, todayIST, expiryStatus, CASHIER_MAX_DISCOUNT_PERCENT
} from "./pharmacy-core.js?v=s2p-aea9290dfb7b";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const inr = n => { const v = Number(n || 0); return `${v < 0 ? "−" : ""}₹${Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
const dmy = iso => { const [y, m, d] = String(iso || "").split("-"); return y ? `${d}/${m}/${y}` : "—"; };

const state = { businessId: "", role: "", business: null, medicines: [], batches: [], suppliers: [], purchases: [], sales: [], cart: new Map(), busy: false };

/* ---------- messages ---------- */
let noticeTimer;
function notify(message, ok = false) {
  const box = $("phNotice");
  box.textContent = message;
  box.classList.toggle("ok", ok);
  box.hidden = !message;
  clearTimeout(noticeTimer);
  if (message) noticeTimer = setTimeout(() => { box.hidden = true; }, ok ? 4000 : 9000);
}

/* ---------- API ---------- */
async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/pharmacy/${encodeURIComponent(state.businessId)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function guarded(button, work) {
  if (state.busy) return;
  state.busy = true;
  if (button) button.disabled = true;
  try { await work(); } catch (error) { notify(error.message); }
  finally { state.busy = false; if (button) button.disabled = false; renderCart(); }
}

/* ---------- start-up: who am I, which business ---------- */
function sessionBusinessId() {
  try {
    const s = JSON.parse(localStorage.getItem("scan2plate_user") || localStorage.getItem("scan2serve_user") || "{}");
    return String(s.restaurantId || localStorage.getItem("scan2plate_last_restaurant_id") || "");
  } catch { return ""; }
}

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const response = await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await response.json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "pharmacy") return location.replace("./my-businesses.html");
    state.role = mine.role;
    state.business = mine;
    $("phName").textContent = mine.name || "Pharmacy";
    $("phRole").textContent = mine.role;
    applyPermissions();
    subscribe();
  } catch (error) {
    notify("Could not load your pharmacy. Check your connection and reload.");
  }
});

function applyPermissions() {
  const canStock = can(state.role, "pharmacy.stock");
  document.querySelectorAll('[data-need="stock"]').forEach(el => { el.hidden = !canStock; });
  document.querySelector('[data-tab="stock"]').hidden = !canStock;
  if (!can(state.role, "pharmacy.sell")) {
    document.querySelector('[data-tab="billing"]').hidden = true;
    showTab(canStock ? "medicines" : "alerts");
  }
}

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  onSnapshot(collection(db, `${base}/pharmacy_medicines`), snap => { state.medicines = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderAll(); }, fail("medicines"));
  onSnapshot(collection(db, `${base}/pharmacy_batches`), snap => { state.batches = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderAll(); }, fail("batches"));
  onSnapshot(collection(db, `${base}/pharmacy_suppliers`), snap => { state.suppliers = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderSuppliers(); }, fail("suppliers"));
  onSnapshot(query(collection(db, `${base}/pharmacy_purchases`), orderBy("createdAt", "desc"), limit(15)), snap => { state.purchases = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderPurchases(); }, () => {});
  onSnapshot(query(collection(db, `${base}/pharmacy_sales`), orderBy("createdAt", "desc"), limit(100)), snap => { state.sales = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderSales(); }, fail("sales"));
}

/* ---------- tabs ---------- */
function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
  if (name === "billing") $("phSearch").focus();
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

function renderAll() { renderResults(); renderCart(); renderMedicines(); renderAlerts(); renderPurchaseLines(); }

/* ================= billing ================= */
const medicineById = id => state.medicines.find(m => m.id === id);
const sellableBatches = () => state.batches.filter(b => Number(b.qty) > 0 && expiryStatus(b.expiry, todayIST()) !== "expired");
const sellableStock = id => sellableBatches().filter(b => b.medicineId === id).reduce((n, b) => n + Number(b.qty), 0);

function renderResults() {
  const q = $("phSearch").value.trim().toLowerCase();
  const list = state.medicines.filter(m => m.active !== false && (!q || [m.name, m.genericName, m.barcode, m.manufacturer].some(v => String(v || "").toLowerCase().includes(q)))).slice(0, 30);
  $("phResults").innerHTML = list.length ? list.map(m => {
    const stock = sellableStock(m.id);
    return `<button type="button" class="ph-hit ${stock ? "" : "out"}" data-add="${esc(m.id)}" ${stock ? "" : "disabled"}>
      <span><strong>${esc(m.name)}</strong> ${m.rxRequired ? '<span class="ph-tag rx">Rx</span>' : ""}<br><small>${esc([m.strength, m.form, m.manufacturer].filter(Boolean).join(" · "))}</small></span>
      <span style="text-align:right">${inr(m.mrp)}<br><small>${stock ? `${stock} in stock` : "Out of stock"}</small></span></button>`;
  }).join("") : `<p class="ph-muted">${state.medicines.length ? "No match." : "No medicines yet. Add them in the Medicines tab."}</p>`;
}
$("phSearch").addEventListener("input", renderResults);
$("phSearch").addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  const q = event.target.value.trim();
  const exact = state.medicines.find(m => m.barcode && m.barcode === q);           // a scanner types the code then Enter
  if (exact) { addToCart(exact.id); event.target.value = ""; renderResults(); }
});
$("phResults").addEventListener("click", event => { const b = event.target.closest("[data-add]"); if (b) addToCart(b.dataset.add); });

function addToCart(id) {
  const available = sellableStock(id);
  const have = state.cart.get(id) || 0;
  if (have + 1 > available) return notify(`Only ${available} unexpired unit(s) in stock.`);
  state.cart.set(id, have + 1);
  renderCart();
}

function cartLines() {
  return [...state.cart.entries()].map(([id, qty]) => { const m = medicineById(id); return m ? { medicineId: id, qty, name: m.name, mrp: Number(m.mrp), gstPercent: Number(m.gstPercent), rx: !!m.rxRequired } : null; }).filter(Boolean);
}
function billDiscount() { return Math.min(100, Math.max(0, Number($("phBillDisc").value) || 0)); }

function renderCart() {
  const lines = cartLines();
  $("phCart").innerHTML = lines.length ? lines.map(l => `
    <div class="ph-line"><span>${esc(l.name)} ${l.rx ? '<span class="ph-tag rx">Rx</span>' : ""}<br><small>${inr(l.mrp)} each</small></span>
      <input type="number" min="1" step="1" value="${l.qty}" data-qty="${esc(l.medicineId)}" aria-label="Quantity of ${esc(l.name)}" />
      <strong>${inr(l.mrp * l.qty)}</strong><button class="ph-btn ghost small" type="button" data-del="${esc(l.medicineId)}" aria-label="Remove ${esc(l.name)}">×</button></div>`).join("")
    : '<p class="ph-muted">The bill is empty. Search and tap a medicine to add it.</p>';
  const { totals } = computeBill(lines, { billDiscountPercent: billDiscount() });
  $("phTotals").innerHTML = lines.length ? `
    <div><span>Subtotal (MRP)</span><span>${inr(totals.subtotal)}</span></div>
    ${totals.discount ? `<div><span>Discount</span><span>− ${inr(totals.discount)}</span></div>` : ""}
    <div><span>Taxable value</span><span>${inr(totals.taxable)}</span></div>
    <div><span>CGST + SGST</span><span>${inr(totals.cgst + totals.sgst)}</span></div>
    ${totals.roundOff ? `<div><span>Round off</span><span>${inr(totals.roundOff)}</span></div>` : ""}
    <div class="grand"><span>Total</span><span>${inr(totals.total)}</span></div>` : "";
  $("phRx").hidden = !lines.some(l => l.rx);
  $("phSell").disabled = !lines.length || state.busy;
}
$("phCart").addEventListener("input", event => {
  const id = event.target.dataset.qty; if (!id) return;
  const qty = Math.floor(Number(event.target.value));
  if (!(qty >= 1)) return;
  const available = sellableStock(id);
  if (qty > available) { notify(`Only ${available} unexpired unit(s) in stock.`); state.cart.set(id, available || 1); return renderCart(); }
  state.cart.set(id, qty);
  const { totals } = computeBill(cartLines(), { billDiscountPercent: billDiscount() });
  // Update totals without re-rendering the input being typed in.
  renderTotalsOnly(totals);
});
function renderTotalsOnly() { const keep = document.activeElement; const pos = keep?.selectionStart; renderCart(); if (keep?.dataset?.qty) { const again = document.querySelector(`[data-qty="${CSS.escape(keep.dataset.qty)}"]`); again?.focus(); try { again.setSelectionRange(pos, pos); } catch { /* number inputs have no selection */ } } }
$("phCart").addEventListener("click", event => { const b = event.target.closest("[data-del]"); if (b) { state.cart.delete(b.dataset.del); renderCart(); } });
$("phBillDisc").addEventListener("input", renderCart);

$("phSell").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const lines = cartLines();
  if (!lines.length) return;
  const pct = billDiscount();
  if (state.role === "cashier" && pct > CASHIER_MAX_DISCOUNT_PERCENT) return notify(`Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
  const result = await api("/sales", {
    lines: lines.map(l => ({ medicineId: l.medicineId, qty: l.qty })),
    billDiscountPercent: pct,
    payment: { mode: $("phPayMode").value },
    customer: { name: $("phCustName").value, phone: $("phCustPhone").value },
    prescription: { patientName: $("phRxPatient").value, doctorName: $("phRxDoctor").value, registrationNo: $("phRxReg").value }
  });
  state.cart.clear();
  for (const id of ["phBillDisc", "phCustName", "phCustPhone", "phRxPatient", "phRxDoctor", "phRxReg"]) $(id).value = id === "phBillDisc" ? "0" : "";
  $("phPayMode").value = "cash";
  notify(`Bill ${result.sale.invoiceNo} saved.`, true);
  showInvoice({ id: result.id, ...result.sale });
}));

/* ---------- invoice ---------- */
function showInvoice(sale) {
  const b = state.business || {};
  const rows = (sale.lines || []).map(l => `<tr><td>${esc(l.name)}<br><small>${(l.batches || []).map(x => `${esc(x.batchNo)} (exp ${dmy(x.expiry)})`).join(", ")}</small></td><td class="r">${l.qty}</td><td class="r">${inr(l.mrp)}</td><td class="r">${l.gstPercent}%</td><td class="r">${inr(l.net)}</td></tr>`).join("");
  const t = sale.totals || {};
  $("phInvoice").innerHTML = `<div class="ph-sheet">
    <h2 style="margin:0">${esc(sale.pharmacyName || b.name)}</h2>
    <p style="margin:2px 0 8px;font-size:13px">${sale.gstin ? `GSTIN: ${esc(sale.gstin)} · ` : ""}${sale.drugLicence ? `Drug Licence: ${esc(sale.drugLicence)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>Tax invoice ${esc(sale.invoiceNo)}</strong> · ${dmy(sale.date)}${sale.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>
      Customer: ${esc(sale.customer?.name || "Walk-in")} ${esc(sale.customer?.phone || "")}${sale.prescription ? `<br>Patient: ${esc(sale.prescription.patientName)} · Dr. ${esc(sale.prescription.doctorName)} ${esc(sale.prescription.registrationNo)}` : ""}</p>
    <table><thead><tr><th>Item / batch</th><th class="r">Qty</th><th class="r">MRP</th><th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="r" style="text-align:right;margin:10px 0 0">Taxable ${inr(t.taxable)} · CGST ${inr(t.cgst)} · SGST ${inr(t.sgst)}${t.discount ? ` · Discount ${inr(t.discount)}` : ""}${t.roundOff ? ` · Round off ${inr(t.roundOff)}` : ""}<br><strong style="font-size:18px">Total ${inr(t.total)}</strong> (${esc(sale.payment?.mode)}${sale.payment?.status === "due" ? ", payment due" : ""})</p>
    <p style="font-size:12px;color:#6b7280">Prices are inclusive of GST. Medicines once sold are not returnable except as permitted by law.</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false;
  $("invPrint").onclick = () => window.print();
  $("invClose").onclick = () => { $("phInvoice").hidden = true; $("phSearch").focus(); };
}

/* ================= medicines ================= */
function renderMedicines() {
  const q = $("phMedFilter").value.trim().toLowerCase();
  const canStock = can(state.role, "pharmacy.stock");
  $("phMedRows").innerHTML = state.medicines.filter(m => !q || String(m.name).toLowerCase().includes(q) || String(m.genericName || "").toLowerCase().includes(q)).map(m => `
    <tr><td><strong>${esc(m.name)}</strong> ${m.active === false ? '<span class="ph-tag">inactive</span>' : ""}<br><small>${esc([m.strength, m.form, m.manufacturer].filter(Boolean).join(" · "))}</small></td>
    <td>${m.rxRequired ? `<span class="ph-tag rx">${esc(m.schedule)}</span>` : "OTC"}</td><td>${inr(m.mrp)}</td><td>${esc(m.gstPercent)}%</td>
    <td>${Number(m.totalStock || 0) <= Number(m.reorderLevel || 0) ? `<span class="ph-tag warn">${Number(m.totalStock || 0)}</span>` : Number(m.totalStock || 0)}</td>
    <td>${canStock ? `<button class="ph-btn ghost small" type="button" data-edit="${esc(m.id)}">Edit</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No medicines.</td></tr>';
}
$("phMedFilter").addEventListener("input", renderMedicines);
const medFields = { mName: "name", mGeneric: "genericName", mMfr: "manufacturer", mForm: "form", mStrength: "strength", mPack: "packSize", mMrp: "mrp", mGst: "gstPercent", mSched: "schedule", mHsn: "hsn", mBarcode: "barcode", mReorder: "reorderLevel" };
function openMedForm(med) {
  $("phMedForm").hidden = false;
  $("mId").value = med?.id || "";
  $("phMedFormTitle").textContent = med ? `Edit ${med.name}` : "Add medicine";
  for (const [field, key] of Object.entries(medFields)) $(field).value = med ? (med[key] ?? "") : (key === "gstPercent" ? "12" : key === "schedule" ? "OTC" : key === "reorderLevel" ? "10" : "");
  $("phMedForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("phNewMed").addEventListener("click", () => openMedForm(null));
$("phMedCancel").addEventListener("click", () => { $("phMedForm").hidden = true; });
$("phMedRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openMedForm(medicineById(b.dataset.edit)); });
$("phMedForm").addEventListener("submit", event => {
  event.preventDefault();
  guarded(event.submitter, async () => {
    const body = { id: $("mId").value };
    for (const [field, key] of Object.entries(medFields)) body[key] = $(field).value;
    body.gstPercent = Number(body.gstPercent);
    await api("/medicines", body);
    $("phMedForm").hidden = true;
    notify("Medicine saved.", true);
  });
});

/* ================= receive stock ================= */
let purchaseRows = [{}];
function renderSuppliers() {
  const keep = $("pSupplier").value;
  $("pSupplier").innerHTML = '<option value="">— none —</option>' + state.suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  $("pSupplier").value = keep;
}
function renderPurchaseLines() {
  const options = '<option value="">Choose…</option>' + state.medicines.filter(m => m.active !== false).map(m => `<option value="${esc(m.id)}">${esc(m.name)}${m.strength ? " " + esc(m.strength) : ""}</option>`).join("");
  $("pLines").innerHTML = purchaseRows.map((row, i) => `<tr data-row="${i}">
    <td><select data-f="medicineId">${options}</select></td>
    <td><input data-f="batchNo" maxlength="40" value="${esc(row.batchNo)}" /></td>
    <td><input data-f="expiry" placeholder="MM/YYYY" maxlength="10" value="${esc(row.expiry)}" /></td>
    <td><input data-f="qty" type="number" min="1" step="1" value="${esc(row.qty)}" /></td>
    <td><input data-f="purchasePrice" type="number" min="0" step="0.01" value="${esc(row.purchasePrice)}" /></td>
    <td><input data-f="mrp" type="number" min="0.01" step="0.01" value="${esc(row.mrp)}" /></td>
    <td><button class="ph-btn ghost small" type="button" data-rm="${i}" aria-label="Remove line">×</button></td></tr>`).join("");
  document.querySelectorAll("#pLines tr").forEach((tr, i) => { tr.querySelector('[data-f="medicineId"]').value = purchaseRows[i].medicineId || ""; });
}
$("pLines").addEventListener("change", event => {
  const tr = event.target.closest("tr"); if (!tr) return;
  const row = purchaseRows[Number(tr.dataset.row)];
  row[event.target.dataset.f] = event.target.value;
  if (event.target.dataset.f === "medicineId" && !row.mrp) { const m = medicineById(event.target.value); if (m) { row.mrp = m.mrp; renderPurchaseLines(); } }
});
$("pLines").addEventListener("click", event => { const b = event.target.closest("[data-rm]"); if (b) { purchaseRows.splice(Number(b.dataset.rm), 1); if (!purchaseRows.length) purchaseRows = [{}]; renderPurchaseLines(); } });
$("pAddLine").addEventListener("click", () => { purchaseRows.push({}); renderPurchaseLines(); });
$("pAddSupplier").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const result = await api("/suppliers", { name: $("pNewSupplier").value });
  $("pNewSupplier").value = "";
  setTimeout(() => { $("pSupplier").value = result.id; }, 400);
  notify("Supplier added.", true);
}));
$("phPurchaseForm").addEventListener("submit", event => {
  event.preventDefault();
  guarded(event.submitter, async () => {
    await api("/purchases", { supplierId: $("pSupplier").value, invoiceNo: $("pInvoice").value, lines: purchaseRows });
    purchaseRows = [{}]; $("pInvoice").value = ""; renderPurchaseLines();
    notify("Stock received.", true);
  });
});
function renderPurchases() {
  $("pRecent").innerHTML = state.purchases.length ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Date</th><th>Supplier</th><th>Invoice</th><th>Lines</th><th>Cost</th></tr></thead><tbody>${state.purchases.map(p => `<tr><td>${dmy(p.date)}</td><td>${esc(p.supplierName || "—")}</td><td>${esc(p.invoiceNo || "—")}</td><td>${(p.lines || []).length}</td><td>${inr(p.total)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">Nothing received yet.</p>';
}

/* ================= alerts ================= */
function renderAlerts() {
  const a = stockAlerts(state.medicines, state.batches, todayIST());
  const count = a.lowStock.length + a.expiring.length + a.expired.length;
  $("alertCount").hidden = !count; $("alertCount").textContent = count;
  const nameOf = id => medicineById(id)?.name || "Unknown medicine";
  const batchTable = list => `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Medicine</th><th>Batch</th><th>Expiry</th><th>Qty</th></tr></thead><tbody>${list.map(b => `<tr><td>${esc(nameOf(b.medicineId))}</td><td>${esc(b.batchNo)}</td><td>${dmy(b.expiry)}</td><td>${b.qty}</td></tr>`).join("")}</tbody></table></div>`;
  $("phAlerts").innerHTML = `
    <div class="ph-card"><h2>Expired stock <span class="ph-tag bad">${a.expired.length}</span></h2>${a.expired.length ? '<p class="ph-warn">Expired batches cannot be sold. Remove them from the shelf.</p>' + batchTable(a.expired) : '<p class="ph-muted">None.</p>'}</div>
    <div class="ph-card"><h2>Expiring within 60 days <span class="ph-tag warn">${a.expiring.length}</span></h2>${a.expiring.length ? batchTable(a.expiring) : '<p class="ph-muted">None.</p>'}</div>
    <div class="ph-card"><h2>Low stock <span class="ph-tag warn">${a.lowStock.length}</span></h2>${a.lowStock.length ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Medicine</th><th>In stock</th><th>Reorder level</th></tr></thead><tbody>${a.lowStock.map(m => `<tr><td>${esc(m.name)}</td><td>${m.totalStock}</td><td>${m.reorderLevel}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">None.</p>'}</div>`;
}

/* ================= sales ================= */
function renderSales() {
  const today = todayIST();
  const paid = state.sales.filter(s => s.status !== "void");
  const day = paid.filter(s => s.date === today);
  const sum = (list, f) => list.reduce((n, s) => n + Number(f(s) || 0), 0);
  $("phToday").innerHTML = [
    ["Bills", day.length], ["Sales", inr(sum(day, s => s.totals?.total))], ["GST collected", inr(sum(day, s => s.totals?.cgst) + sum(day, s => s.totals?.sgst))],
    ["Credit due", inr(sum(day.filter(s => s.payment?.status === "due"), s => s.totals?.total))],
    ["Estimated profit", inr(sum(day, s => s.totals?.taxable) - sum(day, s => s.costTotal))]
  ].map(([label, value]) => `<div class="ph-kpi"><b>${esc(value)}</b><span>${label}</span></div>`).join("");
  const canVoid = can(state.role, "pharmacy.void");
  $("phSaleRows").innerHTML = state.sales.map(s => `<tr><td>${esc(s.invoiceNo)}</td><td>${dmy(s.date)}</td><td>${esc(s.customer?.name || "Walk-in")}</td><td>${esc(s.payment?.mode)}${s.payment?.status === "due" ? ' <span class="ph-tag warn">due</span>' : ""}</td><td>${inr(s.totals?.total)}</td>
    <td>${s.status === "void" ? '<span class="ph-tag bad">void</span>' : '<span class="ph-tag ok">paid</span>'}</td>
    <td><button class="ph-btn ghost small" type="button" data-view="${esc(s.id)}">View</button> ${canVoid && s.status !== "void" ? `<button class="ph-btn ghost small" type="button" data-void="${esc(s.id)}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No bills yet.</td></tr>';
}
$("phSaleRows").addEventListener("click", event => {
  const view = event.target.closest("[data-view]");
  if (view) return showInvoice(state.sales.find(s => s.id === view.dataset.view));
  const v = event.target.closest("[data-void]");
  if (!v) return;
  const reason = prompt("Why is this bill being voided? (the stock will be put back)");
  if (!reason) return;
  guarded(v, async () => { await api(`/sales/${encodeURIComponent(v.dataset.void)}/void`, { reason }); notify("Bill voided and stock restored.", true); });
});

renderAll();
