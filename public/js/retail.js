import { auth, db } from "./firebase.js?v=s2p-cf52c4273720";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-cf52c4273720";
import { can } from "./rbac.js?v=s2p-cf52c4273720";
import { normalizeBusinessType } from "./business-types.js?v=s2p-cf52c4273720";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-cf52c4273720";
import { computeBill, lowStockVariants, variantLabel, totalStock, returnableQty, todayIST, CASHIER_MAX_DISCOUNT_PERCENT } from "./retail-core.js?v=s2p-cf52c4273720";

const state = { businessId: "", role: "", business: null, products: [], suppliers: [], purchases: [], sales: [], cart: new Map(), busy: false };

async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/retail/${encodeURIComponent(state.businessId)}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body)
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

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const response = await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await response.json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "retail") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "Store"; $("phRole").textContent = mine.role;
    applyPermissions();
    subscribe();
  } catch { notify("Could not load your store. Check your connection and reload."); }
});

function applyPermissions() {
  const canStock = can(state.role, "retail.stock");
  document.querySelectorAll('[data-need="stock"]').forEach(el => { el.hidden = !canStock; });
  if (!can(state.role, "retail.sell")) { document.querySelector('[data-tab="billing"]').hidden = true; showTab(canStock ? "products" : "low"); }
}

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  onSnapshot(collection(db, `${base}/retail_products`), snap => { state.products = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderAll(); }, fail("products"));
  onSnapshot(collection(db, `${base}/retail_suppliers`), snap => { state.suppliers = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name)); renderSuppliers(); }, fail("suppliers"));
  onSnapshot(query(collection(db, `${base}/retail_purchases`), orderBy("createdAt", "desc"), limit(15)), snap => { state.purchases = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderPurchases(); }, () => {});
  onSnapshot(query(collection(db, `${base}/retail_sales`), orderBy("createdAt", "desc"), limit(100)), snap => { state.sales = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderSales(); }, fail("sales"));
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
  if (name === "billing") $("phSearch").focus();
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });
function renderAll() { renderResults(); renderCart(); renderProducts(); renderLow(); renderPurchaseLines(); }

const productById = id => state.products.find(p => p.id === id);
const key = (productId, sku) => `${productId}|${sku}`;

/* ================= billing ================= */
function variantsMatching(q) {
  const out = [];
  for (const p of state.products) {
    if (p.active === false) continue;
    for (const v of p.variants || []) {
      const hay = [p.name, p.brand, p.category, v.sku, v.barcode, v.size, v.color].join(" ").toLowerCase();
      if (!q || hay.includes(q)) out.push({ p, v });
    }
  }
  return out;
}
function renderResults() {
  const q = $("phSearch").value.trim().toLowerCase();
  const list = variantsMatching(q).slice(0, 40);
  $("phResults").innerHTML = list.length ? list.map(({ p, v }) => {
    const out = !(Number(v.stock) > 0);
    return `<button type="button" class="ph-hit ${out ? "out" : ""}" data-add="${esc(key(p.id, v.sku))}" ${out ? "disabled" : ""}>
      <span><strong>${esc(variantLabel(p, v))}</strong><br><small>${esc([v.sku, p.brand].filter(Boolean).join(" · "))}</small></span>
      <span style="text-align:right">${inr(v.price)}<br><small>${out ? "Out of stock" : `${v.stock} in stock`}</small></span></button>`;
  }).join("") : `<p class="ph-muted">${state.products.length ? "No match." : "No products yet. Add them in the Products tab."}</p>`;
}
$("phSearch").addEventListener("input", renderResults);
$("phSearch").addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  const q = event.target.value.trim();
  const hit = variantsMatching("").find(({ v }) => (v.barcode && v.barcode === q) || v.sku === q.toUpperCase());
  if (hit) { addToCart(hit.p.id, hit.v.sku); event.target.value = ""; renderResults(); }
});
$("phResults").addEventListener("click", event => { const b = event.target.closest("[data-add]"); if (!b) return; const [pid, sku] = b.dataset.add.split("|"); addToCart(pid, sku); });

function stockOf(productId, sku) { return Number(productById(productId)?.variants?.find(v => v.sku === sku)?.stock || 0); }
function addToCart(productId, sku) {
  const k = key(productId, sku), have = state.cart.get(k) || 0, available = stockOf(productId, sku);
  if (have + 1 > available) return notify(`Only ${available} in stock.`);
  state.cart.set(k, have + 1); renderCart();
}
function cartLines() {
  return [...state.cart.entries()].map(([k, qty]) => {
    const [productId, sku] = k.split("|"); const p = productById(productId); const v = p?.variants?.find(x => x.sku === sku);
    return v ? { productId, sku, qty, name: variantLabel(p, v), mrp: Number(v.price), gstPercent: Number(p.gstPercent) } : null;
  }).filter(Boolean);
}
const billDiscount = () => Math.min(100, Math.max(0, Number($("phBillDisc").value) || 0));

function renderCart() {
  const lines = cartLines();
  $("phCart").innerHTML = lines.length ? lines.map(l => `
    <div class="ph-line"><span>${esc(l.name)}<br><small>${inr(l.mrp)} each</small></span>
      <input type="number" min="1" step="1" value="${l.qty}" data-qty="${esc(key(l.productId, l.sku))}" aria-label="Quantity of ${esc(l.name)}" />
      <strong>${inr(l.mrp * l.qty)}</strong><button class="ph-btn ghost small" type="button" data-del="${esc(key(l.productId, l.sku))}" aria-label="Remove ${esc(l.name)}">×</button></div>`).join("")
    : '<p class="ph-muted">The bill is empty. Search and tap an item to add it.</p>';
  const { totals } = computeBill(lines, { billDiscountPercent: billDiscount() });
  $("phTotals").innerHTML = lines.length ? `
    <div><span>Subtotal</span><span>${inr(totals.subtotal)}</span></div>
    ${totals.discount ? `<div><span>Discount</span><span>− ${inr(totals.discount)}</span></div>` : ""}
    <div><span>Taxable value</span><span>${inr(totals.taxable)}</span></div>
    <div><span>CGST + SGST</span><span>${inr(totals.cgst + totals.sgst)}</span></div>
    ${totals.roundOff ? `<div><span>Round off</span><span>${inr(totals.roundOff)}</span></div>` : ""}
    <div class="grand"><span>Total</span><span>${inr(totals.total)}</span></div>` : "";
  $("phSell").disabled = !lines.length || state.busy;
}
$("phCart").addEventListener("change", event => {
  const k = event.target.dataset.qty; if (!k) return;
  const [pid, sku] = k.split("|"); const qty = Math.floor(Number(event.target.value)); const available = stockOf(pid, sku);
  if (!(qty >= 1)) state.cart.delete(k);
  else if (qty > available) { notify(`Only ${available} in stock.`); state.cart.set(k, Math.max(1, available)); }
  else state.cart.set(k, qty);
  renderCart();
});
$("phCart").addEventListener("click", event => { const b = event.target.closest("[data-del]"); if (b) { state.cart.delete(b.dataset.del); renderCart(); } });
$("phBillDisc").addEventListener("input", renderCart);

$("phSell").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const lines = cartLines(); if (!lines.length) return;
  const pct = billDiscount();
  if (state.role === "cashier" && pct > CASHIER_MAX_DISCOUNT_PERCENT) return notify(`Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
  const result = await api("/sales", {
    lines: lines.map(l => ({ productId: l.productId, sku: l.sku, qty: l.qty })), billDiscountPercent: pct,
    payment: { mode: $("phPayMode").value }, customer: { name: $("phCustName").value, phone: $("phCustPhone").value }
  });
  state.cart.clear();
  $("phBillDisc").value = "0"; $("phCustName").value = ""; $("phCustPhone").value = ""; $("phPayMode").value = "cash";
  notify(`Bill ${result.sale.invoiceNo} saved.`, true);
  showInvoice({ id: result.id, ...result.sale });
}));

/* ---------- invoice, with returns ---------- */
function showInvoice(sale) {
  if (!sale) return;
  const b = state.business || {};
  const rows = (sale.lines || []).map(l => `<tr><td>${esc(l.name)}${l.returnedQty ? `<br><small>${l.returnedQty} returned</small>` : ""}</td><td class="r">${l.qty}</td><td class="r">${inr(l.price)}</td><td class="r">${l.gstPercent}%</td><td class="r">${inr(l.net)}</td></tr>`).join("");
  const t = sale.totals || {};
  const canReturn = can(state.role, "retail.void") && sale.status !== "void" && (sale.lines || []).some(l => returnableQty(l) > 0);
  $("phInvoice").innerHTML = `<div class="ph-sheet">
    <h2 style="margin:0">${esc(sale.storeName || b.name)}</h2>
    <p style="margin:2px 0 8px;font-size:13px">${sale.gstin ? `GSTIN: ${esc(sale.gstin)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>Tax invoice ${esc(sale.invoiceNo)}</strong> · ${dmy(sale.date)}${sale.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>Customer: ${esc(sale.customer?.name || "Walk-in")} ${esc(sale.customer?.phone || "")}</p>
    <table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price</th><th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <p style="text-align:right;margin:10px 0 0">Taxable ${inr(t.taxable)} · CGST ${inr(t.cgst)} · SGST ${inr(t.sgst)}${t.discount ? ` · Discount ${inr(t.discount)}` : ""}${t.roundOff ? ` · Round off ${inr(t.roundOff)}` : ""}<br><strong style="font-size:18px">Total ${inr(t.total)}</strong> (${esc(sale.payment?.mode)}${sale.payment?.status === "due" ? ", payment due" : ""})${sale.returnedTotal ? `<br>Refunded ${inr(sale.returnedTotal)}` : ""}</p>
    <p style="font-size:12px;color:#6b7280">Prices are inclusive of GST.</p>
    <div id="retForm" hidden></div>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button>${canReturn ? '<button class="ph-btn ghost" type="button" id="invReturn">Return items</button>' : ""}<button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false;
  $("invPrint").onclick = () => window.print();
  $("invClose").onclick = () => { $("phInvoice").hidden = true; $("phSearch").focus(); };
  if (canReturn) $("invReturn").onclick = () => openReturn(sale);
}

function openReturn(sale) {
  const form = $("retForm"); form.hidden = false;
  form.innerHTML = `<div class="ph-card ph-noprint" style="margin-top:12px"><h2>Return items</h2>
    ${(sale.lines || []).filter(l => returnableQty(l) > 0).map(l => `<div class="ph-row"><label>${esc(l.name)} <small>(up to ${returnableQty(l)})</small></label><input type="number" min="0" max="${returnableQty(l)}" step="1" value="0" data-ret="${esc(l.sku)}" /></div>`).join("")}
    <div class="ph-row"><label for="retReason">Reason</label><input id="retReason" maxlength="200" /></div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="retRestock" checked style="width:auto" /> Put the items back in stock (untick if damaged)</label>
    <div class="ph-actions"><button class="ph-btn" type="button" id="retGo">Issue credit note</button></div></div>`;
  $("retGo").onclick = event => guarded(event.currentTarget, async () => {
    const lines = [...form.querySelectorAll("[data-ret]")].map(i => ({ sku: i.dataset.ret, qty: Math.floor(Number(i.value)) })).filter(l => l.qty > 0);
    const r = await api(`/sales/${encodeURIComponent(sale.id)}/return`, { lines, reason: $("retReason").value, restock: $("retRestock").checked });
    $("phInvoice").hidden = true;
    notify(`Credit note ${r.creditNote.creditNoteNo} issued. Refund ${inr(r.creditNote.refund)}.`, true);
  });
}

/* ================= products ================= */
function renderProducts() {
  const q = $("phFilter").value.trim().toLowerCase();
  const canStock = can(state.role, "retail.stock");
  $("phRows").innerHTML = state.products.filter(p => !q || [p.name, p.brand, p.category, ...(p.skus || [])].join(" ").toLowerCase().includes(q)).map(p => `
    <tr><td><strong>${esc(p.name)}</strong> ${p.active === false ? '<span class="ph-tag">inactive</span>' : ""}<br><small>${esc([p.brand, p.category].filter(Boolean).join(" · "))}</small></td>
    <td>${(p.variants || []).length}</td><td>${esc(p.gstPercent)}%</td><td>${totalStock(p)}</td>
    <td>${canStock ? `<button class="ph-btn ghost small" type="button" data-edit="${esc(p.id)}">Edit</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No products.</td></tr>';
}
$("phFilter").addEventListener("input", renderProducts);

let formVariants = [];
const vFields = ["sku", "barcode", "size", "color", "price", "cost", "reorderLevel"];
function renderFormVariants() {
  $("fVariants").innerHTML = formVariants.map((v, i) => `<tr data-i="${i}">${vFields.map(f => `<td><input data-f="${f}" value="${esc(v[f] ?? "")}" ${f === "price" || f === "cost" ? 'type="number" min="0" step="0.01"' : f === "reorderLevel" ? 'type="number" min="0" step="1"' : 'maxlength="40"'} /></td>`).join("")}<td><button class="ph-btn ghost small" type="button" data-rm="${i}" aria-label="Remove variant">×</button></td></tr>`).join("");
}
function openForm(p) {
  $("phForm").hidden = false;
  $("fId").value = p?.id || ""; $("phFormTitle").textContent = p ? `Edit ${p.name}` : "Add product";
  $("fName").value = p?.name || ""; $("fBrand").value = p?.brand || ""; $("fCat").value = p?.category || ""; $("fHsn").value = p?.hsn || ""; $("fGst").value = String(p?.gstPercent ?? 5);
  formVariants = p ? p.variants.map(v => ({ ...v })) : [{ reorderLevel: 2 }];
  renderFormVariants();
  $("phForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("phNew").addEventListener("click", () => openForm(null));
$("fCancel").addEventListener("click", () => { $("phForm").hidden = true; });
$("fAddVariant").addEventListener("click", () => { formVariants.push({ reorderLevel: 2 }); renderFormVariants(); });
$("fVariants").addEventListener("input", event => { const tr = event.target.closest("tr"); if (tr) formVariants[Number(tr.dataset.i)][event.target.dataset.f] = event.target.value; });
$("fVariants").addEventListener("click", event => { const b = event.target.closest("[data-rm]"); if (b) { formVariants.splice(Number(b.dataset.rm), 1); renderFormVariants(); } });
$("phRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openForm(productById(b.dataset.edit)); });
$("phForm").addEventListener("submit", event => {
  event.preventDefault();
  guarded(event.submitter, async () => {
    await api("/products", { id: $("fId").value, name: $("fName").value, brand: $("fBrand").value, category: $("fCat").value, hsn: $("fHsn").value, gstPercent: Number($("fGst").value), variants: formVariants.map(({ stock, ...v }) => v) });
    $("phForm").hidden = true; notify("Product saved.", true);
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
  const options = '<option value="">Choose…</option>' + state.products.filter(p => p.active !== false).flatMap(p => (p.variants || []).map(v => `<option value="${esc(key(p.id, v.sku))}">${esc(variantLabel(p, v))} (${esc(v.sku)})</option>`)).join("");
  $("pLines").innerHTML = purchaseRows.map((r, i) => `<tr data-row="${i}"><td><select data-f="item">${options}</select></td>
    <td><input data-f="qty" type="number" min="1" step="1" value="${esc(r.qty)}" /></td>
    <td><input data-f="cost" type="number" min="0" step="0.01" value="${esc(r.cost)}" /></td>
    <td><button class="ph-btn ghost small" type="button" data-rm="${i}" aria-label="Remove line">×</button></td></tr>`).join("");
  document.querySelectorAll("#pLines tr").forEach((tr, i) => { tr.querySelector('[data-f="item"]').value = purchaseRows[i].item || ""; });
}
$("pLines").addEventListener("change", event => {
  const tr = event.target.closest("tr"); if (!tr) return;
  const row = purchaseRows[Number(tr.dataset.row)]; row[event.target.dataset.f] = event.target.value;
  if (event.target.dataset.f === "item" && !row.cost) { const [pid, sku] = event.target.value.split("|"); const v = productById(pid)?.variants?.find(x => x.sku === sku); if (v?.cost) { row.cost = v.cost; renderPurchaseLines(); } }
});
$("pLines").addEventListener("click", event => { const b = event.target.closest("[data-rm]"); if (b) { purchaseRows.splice(Number(b.dataset.rm), 1); if (!purchaseRows.length) purchaseRows = [{}]; renderPurchaseLines(); } });
$("pAddLine").addEventListener("click", () => { purchaseRows.push({}); renderPurchaseLines(); });
$("pAddSupplier").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const r = await api("/suppliers", { name: $("pNewSupplier").value });
  $("pNewSupplier").value = ""; setTimeout(() => { $("pSupplier").value = r.id; }, 400); notify("Supplier added.", true);
}));
$("phPurchaseForm").addEventListener("submit", event => {
  event.preventDefault();
  guarded(event.submitter, async () => {
    const lines = purchaseRows.map(r => { const [productId, sku] = String(r.item || "").split("|"); return { productId, sku, qty: r.qty, cost: r.cost }; });
    await api("/purchases", { supplierId: $("pSupplier").value, invoiceNo: $("pInvoice").value, lines });
    purchaseRows = [{}]; $("pInvoice").value = ""; renderPurchaseLines(); notify("Stock received.", true);
  });
});
function renderPurchases() {
  $("pRecent").innerHTML = state.purchases.length ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Date</th><th>Supplier</th><th>Invoice</th><th>Lines</th><th>Cost</th></tr></thead><tbody>${state.purchases.map(p => `<tr><td>${dmy(p.date)}</td><td>${esc(p.supplierName || "—")}</td><td>${esc(p.invoiceNo || "—")}</td><td>${(p.lines || []).length}</td><td>${inr(p.total)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">Nothing received yet.</p>';
}

/* ================= low stock + corrections ================= */
function renderLow() {
  const low = lowStockVariants(state.products);
  $("alertCount").hidden = !low.length; $("alertCount").textContent = low.length;
  const canStock = can(state.role, "retail.stock");
  $("phLow").innerHTML = `<div class="ph-card"><h2>Low or out of stock <span class="ph-tag warn">${low.length}</span></h2>${low.length ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Item</th><th>SKU</th><th>In stock</th><th>Reorder at</th><th></th></tr></thead><tbody>${low.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.sku)}</td><td>${x.stock}</td><td>${x.reorderLevel}</td><td>${canStock ? `<button class="ph-btn ghost small" type="button" data-adj="${esc(key(x.productId, x.sku))}">Correct count</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">Everything is above its reorder level.</p>'}</div>`;
}
$("phLow").addEventListener("click", event => {
  const b = event.target.closest("[data-adj]"); if (!b) return;
  const [productId, sku] = b.dataset.adj.split("|");
  const delta = Number(prompt("Add (+) or remove (−) how many units? e.g. 5 or -2"));
  if (!Number.isInteger(delta) || !delta) return;
  const reason = prompt("Reason for this correction (e.g. damaged, recount)"); if (!reason) return;
  guarded(b, async () => { await api("/adjustments", { productId, sku, delta, reason }); notify("Stock corrected.", true); });
});

/* ================= sales ================= */
function renderSales() {
  const today = todayIST(), paid = state.sales.filter(s => s.status !== "void"), day = paid.filter(s => s.date === today);
  const sum = (list, f) => list.reduce((n, s) => n + Number(f(s) || 0), 0);
  $("phToday").innerHTML = [
    ["Bills", day.length], ["Sales", inr(sum(day, s => s.totals?.total))], ["Refunded", inr(sum(day, s => s.returnedTotal))],
    ["GST collected", inr(sum(day, s => s.totals?.cgst) + sum(day, s => s.totals?.sgst))], ["Credit due", inr(sum(day.filter(s => s.payment?.status === "due"), s => s.totals?.total))],
    ["Estimated profit", inr(sum(day, s => s.totals?.taxable) - sum(day, s => s.costTotal))]
  ].map(([label, value]) => `<div class="ph-kpi"><b>${esc(value)}</b><span>${label}</span></div>`).join("");
  const canVoid = can(state.role, "retail.void");
  $("phSaleRows").innerHTML = state.sales.map(s => `<tr><td>${esc(s.invoiceNo)}</td><td>${dmy(s.date)}</td><td>${esc(s.customer?.name || "Walk-in")}</td><td>${esc(s.payment?.mode)}${s.payment?.status === "due" ? ' <span class="ph-tag warn">due</span>' : ""}</td><td>${inr(s.totals?.total)}</td>
    <td>${s.status === "void" ? '<span class="ph-tag bad">void</span>' : s.returnedTotal ? '<span class="ph-tag warn">part-returned</span>' : '<span class="ph-tag ok">paid</span>'}</td>
    <td><button class="ph-btn ghost small" type="button" data-view="${esc(s.id)}">View</button> ${canVoid && s.status !== "void" && !s.returnedTotal ? `<button class="ph-btn ghost small" type="button" data-void="${esc(s.id)}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No bills yet.</td></tr>';
}
$("phSaleRows").addEventListener("click", event => {
  const view = event.target.closest("[data-view]");
  if (view) return showInvoice(state.sales.find(s => s.id === view.dataset.view));
  const v = event.target.closest("[data-void]"); if (!v) return;
  const reason = prompt("Why is this bill being voided? (the stock will be put back)"); if (!reason) return;
  guarded(v, async () => { await api(`/sales/${encodeURIComponent(v.dataset.void)}/void`, { reason }); notify("Bill voided and stock restored.", true); });
});

renderAll();
