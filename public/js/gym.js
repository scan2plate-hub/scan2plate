import { auth, db } from "./firebase.js?v=s2p-cd85f9b19a5b";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot, query, orderBy, limit, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-cd85f9b19a5b";
import { can } from "./rbac.js?v=s2p-cd85f9b19a5b";
import { normalizeBusinessType } from "./business-types.js?v=s2p-cd85f9b19a5b";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-cd85f9b19a5b";
import { memberStatus, renewalStart, planEnd, computeBill, todayIST, CASHIER_MAX_DISCOUNT_PERCENT } from "./gym-core.js?v=s2p-cd85f9b19a5b";

const state = { businessId: "", role: "", business: null, members: [], plans: [], sales: [], today: [], busy: false };

async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/gym/${encodeURIComponent(state.businessId)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw Object.assign(new Error(data.error || `Request failed (${response.status})`), { data });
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
    if (!mine || normalizeBusinessType(mine.businessType) !== "gym") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "Gym"; $("phRole").textContent = mine.role;
    document.querySelectorAll('[data-need="manage"]').forEach(el => { el.hidden = !can(mine.role, "gym.manage"); });
    subscribe();
  } catch { notify("Could not load your gym. Check your connection and reload."); }
});

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  onSnapshot(collection(db, `${base}/gym_members`), s => { state.members = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.memberCode).localeCompare(String(b.memberCode))); renderMembers(); }, fail("members"));
  onSnapshot(collection(db, `${base}/gym_plans`), s => { state.plans = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.durationDays - b.durationDays); renderPlans(); renderSellPlans(); }, fail("plans"));
  onSnapshot(query(collection(db, `${base}/gym_sales`), orderBy("createdAt", "desc"), limit(100)), s => { state.sales = s.docs.map(d => ({ id: d.id, ...d.data() })); renderSales(); }, fail("sales"));
  onSnapshot(query(collection(db, `${base}/gym_checkins`), where("date", "==", todayIST())), s => { state.today = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.time).localeCompare(String(a.time))); renderCheckins(); }, fail("check-ins"));
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
  if (name === "checkin") $("ciCode").focus();
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

/* ================= check-in ================= */
function showResult(kind, title, lines) {
  const box = $("ciResult"); box.hidden = false; box.className = `ph-result ${kind}`;
  box.innerHTML = `<b>${esc(title)}</b>${lines.map(l => `<div>${esc(l)}</div>`).join("")}`;
}
$("ciForm").addEventListener("submit", event => {
  event.preventDefault();
  const raw = $("ciCode").value.trim(); if (!raw) return;
  const body = /^\d{10}$/.test(raw.replace(/\s/g, "")) ? { phone: raw } : { code: raw };
  guarded(event.submitter, async () => {
    try {
      const r = await api("/checkins", body);
      const m = r.member;
      const soon = r.status === "expiring";
      showResult(soon ? "warn" : "ok", r.alreadyCheckedIn ? `Already checked in today · ${m.name}` : `Welcome, ${m.name}`, [`${m.memberCode} · ${m.planName}`, `Valid until ${dmy(m.endDate)} (${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"} left)${soon ? " — please ask them to renew" : ""}`]);
    } catch (error) {
      const m = error.data?.member;
      showResult(error.data?.denied ? "bad" : "warn", error.data?.denied ? `Not allowed · ${m?.name || ""}` : "Could not check in", [error.message, ...(m ? [`${m.memberCode}${m.planName ? " · " + m.planName : ""}`] : [])]);
    }
    $("ciCode").value = ""; $("ciCode").focus();
  });
});
function renderCheckins() {
  $("ciCount").textContent = state.today.length;
  $("ciList").innerHTML = state.today.length ? `<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Time</th><th>Member</th><th>Plan</th><th>Days left</th></tr></thead><tbody>${state.today.map(c => `<tr><td>${esc(c.time)}</td><td>${esc(c.memberName)} <small>${esc(c.memberCode)}</small></td><td>${esc(c.planName)}</td><td>${esc(c.daysLeft)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="ph-muted">Nobody has checked in yet today.</p>';
}

/* ================= members ================= */
const STATUS_TAG = { active: ["ok", "Active"], expiring: ["warn", "Expiring"], expired: ["bad", "Expired"], frozen: ["", "Frozen"], upcoming: ["", "Starts soon"], "no-plan": ["", "No plan"], inactive: ["bad", "Switched off"] };
const memberById = id => state.members.find(m => m.id === id);
function renderMembers() {
  const today = todayIST(), q = $("mFilter").value.trim().toLowerCase(), want = $("mStatus").value;
  const expiringCount = state.members.filter(m => ["expiring", "expired"].includes(memberStatus(m, today))).length;
  $("expCount").hidden = !expiringCount; $("expCount").textContent = expiringCount;
  const canManage = can(state.role, "gym.manage");
  $("mRows").innerHTML = state.members.filter(m => (!q || [m.name, m.phone, m.memberCode].join(" ").toLowerCase().includes(q)) && (!want || memberStatus(m, today) === want)).map(m => {
    const st = memberStatus(m, today), [tone, label] = STATUS_TAG[st] || ["", st];
    return `<tr><td><strong>${esc(m.name)}</strong> <small>${esc(m.memberCode)}</small><br><small>${esc(m.phone)}</small></td><td>${esc(m.planName || "—")}</td><td>${m.endDate ? dmy(m.endDate) : "—"}</td><td><span class="ph-tag ${tone}">${label}</span></td>
      <td><div class="ph-actions" style="margin:0"><button class="ph-btn small" type="button" data-sell="${esc(m.id)}">${m.endDate ? "Renew" : "Sell plan"}</button><button class="ph-btn ghost small" type="button" data-edit="${esc(m.id)}">Edit</button>
      ${canManage && ["active", "expiring"].includes(st) ? `<button class="ph-btn ghost small" type="button" data-freeze="${esc(m.id)}">Freeze</button>` : ""}${canManage && st === "frozen" ? `<button class="ph-btn ghost small" type="button" data-unfreeze="${esc(m.id)}">Unfreeze</button>` : ""}</div></td></tr>`;
  }).join("") || '<tr><td colspan="5" class="ph-muted">No members.</td></tr>';
  renderSales();
}
$("mFilter").addEventListener("input", renderMembers); $("mStatus").addEventListener("change", renderMembers);
$("mRows").addEventListener("click", event => {
  const b = event.target.closest("button"); if (!b) return;
  if (b.dataset.sell) return openSell(memberById(b.dataset.sell));
  if (b.dataset.edit) return openMember(memberById(b.dataset.edit));
  if (b.dataset.freeze) {
    const days = Number(prompt("Freeze for how many days? (1-90)")); if (!days) return;
    const reason = prompt("Reason for the freeze?"); if (!reason) return;
    return guarded(b, async () => { await api(`/members/${encodeURIComponent(b.dataset.freeze)}/freeze`, { days, reason }); notify("Membership frozen. The end date moved by the same number of days.", true); });
  }
  if (b.dataset.unfreeze && confirm("End the freeze now? Unused frozen days are given back.")) guarded(b, async () => { await api(`/members/${encodeURIComponent(b.dataset.unfreeze)}/unfreeze`, {}); notify("Freeze ended.", true); });
});

function openMember(m) {
  $("mForm").hidden = false; $("sellForm").hidden = true; $("mId").value = m?.id || ""; $("mFormTitle").textContent = m ? `Edit ${m.name}` : "Add member";
  $("mName").value = m?.name || ""; $("mPhone").value = m?.phone || ""; $("mGender").value = m?.gender || ""; $("mDob").value = m?.dob || ""; $("mEName").value = m?.emergencyName || ""; $("mEPhone").value = m?.emergencyPhone || ""; $("mNotes").value = m?.notes || ""; $("mActive").value = m?.status === "inactive" ? "inactive" : "active";
  $("mForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("mNew").addEventListener("click", () => openMember(null));
$("mCancel").addEventListener("click", () => { $("mForm").hidden = true; });
$("mForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api("/members", { id: $("mId").value, name: $("mName").value, phone: $("mPhone").value, gender: $("mGender").value, dob: $("mDob").value, emergencyName: $("mEName").value, emergencyPhone: $("mEPhone").value, notes: $("mNotes").value, status: $("mActive").value });
  $("mForm").hidden = true; notify(r.memberCode ? `Member added. Code ${r.memberCode}.` : "Member saved.", true);
}); });

/* ---- sell / renew ---- */
function renderSellPlans() {
  const keep = $("sellPlan").value;
  $("sellPlan").innerHTML = state.plans.filter(p => p.active !== false).map(p => `<option value="${esc(p.id)}">${esc(p.name)} — ${p.durationDays} days — ${inr(p.price)}</option>`).join("") || '<option value="">Add a plan first</option>';
  if (keep) $("sellPlan").value = keep;
  updateSellSummary();
}
function updateSellSummary() {
  const m = memberById($("sellMember").value), p = state.plans.find(x => x.id === $("sellPlan").value);
  if (!m || !p) { $("sellSummary").textContent = ""; return; }
  const start = renewalStart(m, todayIST(), $("sellStart").value), end = planEnd(start, p.durationDays);
  const { totals } = computeBill([{ mrp: Number(p.price), qty: 1, gstPercent: Number(p.gstPercent), discountPercent: Math.min(100, Math.max(0, Number($("sellDisc").value) || 0)) }]);
  $("sellSummary").textContent = `Covers ${dmy(start)} to ${dmy(end)}${m.endDate >= todayIST() ? " (starts after the current plan ends)" : ""}. Total ${inr(totals.total)} including GST.`;
}
function openSell(m) {
  $("sellForm").hidden = false; $("mForm").hidden = true; $("sellMember").value = m.id; $("sellTitle").textContent = `${m.endDate ? "Renew" : "Sell membership to"} ${m.name}`;
  $("sellStart").value = ""; $("sellDisc").value = "0"; $("sellPay").value = "cash"; renderSellPlans();
  $("sellForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
for (const id of ["sellPlan", "sellStart", "sellDisc"]) $(id).addEventListener("input", updateSellSummary);
$("sellCancel").addEventListener("click", () => { $("sellForm").hidden = true; });
$("sellForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const pct = Math.min(100, Math.max(0, Number($("sellDisc").value) || 0));
  if (state.role === "cashier" && pct > CASHIER_MAX_DISCOUNT_PERCENT) throw new Error(`Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
  const r = await api("/memberships", { memberId: $("sellMember").value, planId: $("sellPlan").value, startDate: $("sellStart").value, discountPercent: pct, payment: { mode: $("sellPay").value } });
  $("sellForm").hidden = true; notify(`Invoice ${r.sale.invoiceNo} issued.`, true); showInvoice({ id: r.id, ...r.sale });
}); });

/* ---- invoice ---- */
function showInvoice(sale) {
  if (!sale) return;
  const t = sale.totals || {}, l = sale.line || {};
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(sale.gymName || state.business?.name)}</h2><p style="margin:2px 0 8px;font-size:13px">${sale.gstin ? `GSTIN: ${esc(sale.gstin)}` : ""}</p>
    <p style="margin:0 0 10px"><strong>Tax invoice ${esc(sale.invoiceNo)}</strong> · ${dmy(sale.date)}${sale.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>Member: ${esc(sale.memberName)} (${esc(sale.memberCode)}) · ${esc(sale.phone)}</p>
    <table><thead><tr><th>Membership</th><th class="r">GST</th><th class="r">Amount</th></tr></thead><tbody><tr><td>${esc(sale.planName)}<br><small>${dmy(sale.startDate)} to ${dmy(sale.endDate)} (${sale.durationDays} days)</small></td><td class="r">${l.gstPercent}%</td><td class="r">${inr(l.net)}</td></tr></tbody></table>
    <p style="text-align:right;margin:10px 0 0">Taxable ${inr(t.taxable)} · CGST ${inr(t.cgst)} · SGST ${inr(t.sgst)}${t.discount ? ` · Discount ${inr(t.discount)}` : ""}${t.roundOff ? ` · Round off ${inr(t.roundOff)}` : ""}<br><strong style="font-size:18px">Total ${inr(t.total)}</strong> (${esc(sale.payment?.mode)}${sale.payment?.status === "due" ? ", payment due" : ""})</p>
    <p style="font-size:12px;color:#6b7280">Prices are inclusive of GST.</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}

/* ================= plans ================= */
function renderPlans() {
  $("pRows").innerHTML = state.plans.map(p => `<tr><td><strong>${esc(p.name)}</strong>${p.active === false ? ' <span class="ph-tag">off</span>' : ""}</td><td>${p.durationDays} days</td><td>${inr(p.price)}</td><td>${p.gstPercent}%</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(p.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No plans yet.</td></tr>';
}
function openPlan(p) {
  $("pForm").hidden = false; $("pId").value = p?.id || ""; $("pFormTitle").textContent = p ? `Edit ${p.name}` : "Add plan";
  $("pName").value = p?.name || ""; $("pDays").value = p?.durationDays || 30; $("pPrice").value = p?.price || ""; $("pGst").value = String(p?.gstPercent ?? 18); $("pActive").value = p?.active === false ? "0" : "1";
}
$("pNew").addEventListener("click", () => openPlan(null)); $("pCancel").addEventListener("click", () => { $("pForm").hidden = true; });
$("pRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openPlan(state.plans.find(p => p.id === b.dataset.edit)); });
$("pForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/plans", { id: $("pId").value, name: $("pName").value, durationDays: Number($("pDays").value), price: $("pPrice").value, gstPercent: Number($("pGst").value), active: $("pActive").value === "1" });
  $("pForm").hidden = true; notify("Plan saved.", true);
}); });

/* ================= sales ================= */
function renderSales() {
  const today = todayIST(), paid = state.sales.filter(s => s.status !== "void"), day = paid.filter(s => s.date === today);
  const sum = (list, f) => list.reduce((n, s) => n + Number(f(s) || 0), 0);
  const active = state.members.filter(m => ["active", "expiring"].includes(memberStatus(m, today))).length;
  $("phToday").innerHTML = [["Invoices", day.length], ["Collected", inr(sum(day.filter(s => s.payment?.status !== "due"), s => s.totals?.total))], ["GST", inr(sum(day, s => s.totals?.cgst) + sum(day, s => s.totals?.sgst))], ["Credit due", inr(sum(day.filter(s => s.payment?.status === "due"), s => s.totals?.total))], ["Active members", active], ["Check-ins", state.today.length]]
    .map(([label, value]) => `<div class="ph-kpi"><b>${esc(value)}</b><span>${label}</span></div>`).join("");
  const canVoid = can(state.role, "gym.void");
  $("phSaleRows").innerHTML = state.sales.map(s => `<tr><td>${esc(s.invoiceNo)}</td><td>${dmy(s.date)}</td><td>${esc(s.memberName)} <small>${esc(s.memberCode)}</small></td><td>${esc(s.planName)}</td><td>${esc(s.payment?.mode)}${s.payment?.status === "due" ? ' <span class="ph-tag warn">due</span>' : ""}</td><td>${inr(s.totals?.total)}</td><td>${s.status === "void" ? '<span class="ph-tag bad">void</span>' : '<span class="ph-tag ok">paid</span>'}</td><td><button class="ph-btn ghost small" type="button" data-view="${esc(s.id)}">View</button> ${canVoid && s.status !== "void" ? `<button class="ph-btn ghost small" type="button" data-void="${esc(s.id)}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="8" class="ph-muted">No invoices yet.</td></tr>';
}
$("phSaleRows").addEventListener("click", event => {
  const view = event.target.closest("[data-view]"); if (view) return showInvoice(state.sales.find(s => s.id === view.dataset.view));
  const v = event.target.closest("[data-void]"); if (!v) return;
  const reason = prompt("Why is this invoice being voided? (the member's previous membership is restored)"); if (!reason) return;
  guarded(v, async () => { await api(`/sales/${encodeURIComponent(v.dataset.void)}/void`, { reason }); notify("Invoice voided.", true); });
});
