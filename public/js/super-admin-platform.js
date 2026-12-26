import { auth } from "./firebase.js?v=s2p-47b788e24152";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-47b788e24152";
import { $, esc, notify } from "./counter-ui.js?v=s2p-47b788e24152";
import { parseCsv } from "./lab-catalogue-core.js?v=s2p-47b788e24152";
import { COMPANY_FIELDS } from "./company-core.js?v=s2p-47b788e24152";

const state = { busy: false, products: [], company: null };
const LABEL = { legalName: "Registered company name", brand: "Brand", tagline: "Tagline", website: "Website (https)", gstin: "GSTIN", pan: "PAN", cin: "CIN", tan: "TAN", address: "Registered address", email: "Contact email", supportEmail: "Support email", phone: "Phone" };

async function request(method, path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
const api = (path, body) => request(body === undefined ? "GET" : "POST", `/api/superadmin${path}`, body);
async function guarded(button, work) {
  if (state.busy) return;
  state.busy = true; if (button) button.disabled = true;
  try { await work(); } catch (error) { notify(error.message); }
  finally { state.busy = false; if (button) button.disabled = false; }
}
const when = value => (value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");
const day = value => (value ? new Date(value).toLocaleDateString("en-IN", { dateStyle: "medium" }) : "—");

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./super-admin-login.html");
  try { await api("/overview").then(renderOverview); }
  catch (error) { document.body.innerHTML = `<p style="padding:24px;font-family:sans-serif">${esc(error.message)} <a href="./super-admin-login.html">Back to login</a></p>`; return; }
  loadBusinesses(); loadCompany(); loadProducts(); showTab((location.hash || "").slice(1) && document.querySelector(`[data-panel="${location.hash.slice(1)}"]`) ? location.hash.slice(1) : "categories");
});

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
  if (name === "audit") loadAudit();
  if (name === "labs") loadLabs();
  if (name === "master") loadMaster().catch(e => notify(e.message));
  if (name === "culture") loadCulture().catch(e => notify(e.message));
  if (name === "labusage") loadUsage().catch(e => notify(e.message));
  if (name === "formulas") loadFormulas().catch(e => notify(e.message));
  if (name === "categories") loadCategories();
  if (name === "invoices") { loadInvoiceSettings().catch(e => notify(e.message)); loadInvoiceBook().catch(e => notify(e.message)); }
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

/* ================= overview ================= */
function renderOverview({ counts: c, truncated }) {
  $("ovKpis").innerHTML = [["Businesses", c.total], ["Active", c.active], ["Expiring in 7 days", c.expiringIn7Days], ["Awaiting first payment", c.awaitingFirstPayment], ["Suspended", c.suspended], ["Staging", c.staging], ["New in 30 days", c.createdLast30Days]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  $("ovNote").textContent = truncated ? "Showing the first 2,000 businesses only." : "";
  $("ovTypes").innerHTML = Object.entries(c.byType).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span class="ph-tag ok" style="margin:4px">${esc(t)}: ${esc(n)}</span>`).join("");
  const types = Object.keys(c.byType).sort(), keep = $("bType").value;
  $("bType").innerHTML = `<option value="">All types</option>${types.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join("")}`; $("bType").value = keep;
}

/* ================= businesses ================= */
async function loadBusinesses() {
  const qs = new URLSearchParams({ q: $("bQ").value.trim(), type: $("bType").value, status: $("bStatus").value, limit: "100" });
  try {
    const r = await api(`/businesses?${qs}`);
    $("bCount").textContent = `${r.total} match${r.total === 1 ? "" : "es"}${r.total > r.businesses.length ? `, showing ${r.businesses.length}` : ""}`;
    $("bRows").innerHTML = r.businesses.map(b => {
      const suspended = String(b.status).toLowerCase() === "suspended";
      return `<tr><td><strong>${esc(b.name)}</strong>${b.staging ? ' <span class="ph-tag warn">staging</span>' : ""}<br><small>${esc(b.id)}${b.city ? " · " + esc(b.city) : ""}</small></td><td>${esc(b.businessType || "—")}</td>
        <td>${esc(b.subscriptionStatus || "—")}${b.billingState === "awaiting_first_payment" ? " <small>(awaiting first payment)</small>" : ""}<br><small>to ${day(b.planExpiryDate)}</small></td>
        <td>${suspended ? `<span class="ph-tag bad">suspended</span><br><small>${esc(b.suspendedReason)}</small>` : '<span class="ph-tag ok">active</span>'}</td>
        <td><div class="ph-actions" style="margin:0">${suspended ? `<button class="ph-btn small" type="button" data-un="${esc(b.id)}">Reactivate</button>` : `<button class="ph-btn ghost small" type="button" data-sus="${esc(b.id)}">Suspend</button>`}<button class="ph-btn ghost small" type="button" data-log="${esc(b.id)}">Audit</button></div></td></tr>`;
    }).join("") || '<tr><td colspan="5" class="ph-muted">No businesses match.</td></tr>';
  } catch (error) { notify(error.message); }
}
let timer; $("bQ").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(loadBusinesses, 300); });
$("bType").addEventListener("change", loadBusinesses); $("bStatus").addEventListener("change", loadBusinesses);
$("bRows").addEventListener("click", event => {
  const sus = event.target.closest("[data-sus]"), un = event.target.closest("[data-un]"), log = event.target.closest("[data-log]");
  if (log) { $("auId").value = log.dataset.log; showTab("audit"); return; }
  if (sus) {
    const reason = prompt("Why is this business being suspended? Its staff are locked out of every application until you reactivate it. Nothing is deleted."); if (!reason) return;
    guarded(sus, async () => { await api(`/businesses/${encodeURIComponent(sus.dataset.sus)}/suspend`, { reason }); notify("Business suspended.", true); await loadBusinesses(); });
  }
  if (un && confirm("Reactivate this business?")) guarded(un, async () => { await api(`/businesses/${encodeURIComponent(un.dataset.un)}/reactivate`, {}); notify("Business reactivated.", true); await loadBusinesses(); });
});

/* ================= company ================= */
async function loadCompany() {
  const { company } = await api("/company"); state.company = company;
  $("coFields").innerHTML = COMPANY_FIELDS.map(k => `<div${k === "address" ? ' style="grid-column:1/-1"' : ""}><label for="co_${k}">${LABEL[k]}</label><input id="co_${k}" value="${esc(company[k] || "")}" maxlength="${k === "address" ? 300 : 120}" autocomplete="off" /></div>`).join("");
  $("coMeta").textContent = company.version ? `Version ${company.version}, last saved ${when(company.updatedAt)}.` : "Not yet edited here: showing the details the website was built with.";
}
$("coForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const body = Object.fromEntries(COMPANY_FIELDS.map(k => [k, $(`co_${k}`).value]));
  const r = await api("/company", body);
  notify(`Saved as version ${r.version}. Changed: ${r.changed.map(k => LABEL[k]).join(", ")}.`, true); await loadCompany();
}); });

/* ================= products and staging ================= */
async function loadProducts() {
  state.products = (await api("/products")).products;
  $("prRows").innerHTML = state.products.map(p => `<tr><td><strong>${esc(p.name)}</strong></td><td>${p.launched ? '<span class="ph-tag ok">launched</span>' : '<span class="ph-tag">coming soon</span>'}</td>
    <td>${p.launched ? "—" : !p.buildable ? '<span class="ph-muted">nothing built yet</span>' : `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-stage="${esc(p.id)}" ${p.staging ? "checked" : ""}> enabled for super admins</label>`}</td></tr>`).join("");
  $("stProduct").innerHTML = state.products.filter(p => !p.launched && p.buildable && p.staging).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("") || '<option value="">Enable staging for a product first</option>';
}
$("prRows").addEventListener("change", event => {
  const box = event.target.closest("[data-stage]"); if (!box) return;
  guarded(box, async () => { try { await api(`/products/${encodeURIComponent(box.dataset.stage)}/staging`, { enabled: box.checked }); } catch (e) { box.checked = !box.checked; throw e; } await loadProducts(); });
});
$("stForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await request("POST", "/api/platform/businesses", { productId: $("stProduct").value, name: $("stName").value, phone: $("stPhone").value });
  notify(`Staging business created (${r.business.id}). Open it from My businesses.`, true); $("stName").value = "";
  await Promise.all([loadBusinesses(), api("/overview").then(renderOverview)]);
}); });

/* ================= audit ================= */
async function loadAudit() {
  try {
    const r = await api(`/audit?businessId=${encodeURIComponent($("auId").value.trim())}&limit=100`);
    $("auRows").innerHTML = r.entries.map(e => `<tr><td>${esc(when(e.at))}</td><td>${esc(e.action)}</td><td>${esc(e.by)}<br><small>${esc(e.role)}</small></td><td><small>${esc(JSON.stringify(e.details))}</small></td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No entries.</td></tr>';
  } catch (error) { notify(error.message); }
}
$("auGo").addEventListener("click", loadAudit);

/* ================= GST invoices ================= */
const inr = paise => `₹${(Number(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
async function loadInvoiceSettings() {
  const { settings, pendingCount } = await request("GET", "/api/superadmin/invoices/settings");
  $("ivSac").value = settings.sac || ""; $("ivRate").value = settings.rate === "" ? "" : String(settings.rate); $("ivPrefix").value = settings.prefix || "";
  $("ivState").innerHTML = settings.confirmed
    ? `<b style="color:#15803d">Invoicing is on.</b> ${pendingCount ? `${pendingCount} payment(s) are waiting: press "Issue waiting invoices".` : "No payments are waiting."}`
    : `<b style="color:#b45309">Invoicing is OFF.</b> ${pendingCount} payment(s) are waiting and will be invoiced once you save confirmed settings.`;
}
async function loadInvoiceBook() {
  const q = new URLSearchParams(); if ($("ivFrom").value) q.set("from", $("ivFrom").value); if ($("ivTo").value) q.set("to", $("ivTo").value);
  const { invoices } = await request("GET", `/api/superadmin/invoices?${q}`);
  $("ivRows").innerHTML = invoices.map(i => `<tr><td>${esc(i.number)}</td><td>${esc(i.date)}</td><td>${esc(i.recipient.name)}</td><td>${inr(i.taxablePaise)}</td><td>${inr(i.cgstPaise)}</td><td>${inr(i.sgstPaise)}</td><td>${inr(i.igstPaise)}</td><td>${inr(i.totalPaise)}</td></tr>`).join("") || `<tr><td colspan="8" class="ph-muted">No invoices in this range.</td></tr>`;
}
$("ivForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await request("POST", "/api/superadmin/invoices/settings", { sac: $("ivSac").value, rate: Number($("ivRate").value), prefix: $("ivPrefix").value, confirm: $("ivConfirm").checked });
  notify("Invoice settings saved.", true); $("ivConfirm").checked = false; await loadInvoiceSettings();
}); });
$("ivIssue").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const r = await request("POST", "/api/superadmin/invoices/issue-pending", {});
  notify(`${r.issued} invoice(s) issued. ${r.stillPending} still waiting${r.errors ? `, ${r.errors} failed (see server log)` : ""}.`, true);
  await loadInvoiceSettings(); await loadInvoiceBook();
}));
$("ivGo").addEventListener("click", () => loadInvoiceBook().catch(e => notify(e.message)));
$("ivCsv").addEventListener("click", () => guarded($("ivCsv"), async () => {
  const q = new URLSearchParams({ format: "csv" }); if ($("ivFrom").value) q.set("from", $("ivFrom").value); if ($("ivTo").value) q.set("to", $("ivTo").value);
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/superadmin/invoices?${q}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error("Could not download the CSV.");
  const a = document.createElement("a"); a.href = URL.createObjectURL(await response.blob()); a.download = "scan2plate-invoices.csv"; a.click(); URL.revokeObjectURL(a.href);
}));

/* ================= laboratories ================= */
const LAB_STATE = { active: ["Active", "ok"], renewal_due: ["Renewal due", "warn"], trial: ["Trial", "ok"], grace: ["Grace period", "warn"], lapsed: ["Ended (read-only)", "bad"], awaiting_payment: ["Awaiting first payment", "warn"], suspended: ["Suspended", "bad"] };
async function loadLabs() {
  const qs = new URLSearchParams({ q: $("lbQ").value.trim(), state: $("lbState").value, limit: "100" });
  try {
    const r = await api(`/labs?${qs}`);
    $("lbSummary").innerHTML = Object.entries(r.summary).map(([k, n]) => `<div class="ph-kpi"><b>${esc(n)}</b><span>${esc((LAB_STATE[k] || [k])[0])}</span></div>`).join("") || '<p class="ph-muted">No laboratories yet.</p>';
    $("lbCount").textContent = `${r.total} match${r.total === 1 ? "" : "es"}`;
    $("lbRows").innerHTML = r.labs.map(l => {
      const s = l.subscription, [label, tone] = LAB_STATE[s.state] || [s.state, ""];
      const detail = s.state === "trial" ? `trial ends ${day(s.trialEndsOn)}` : s.expiresOn ? `to ${day(s.expiresOn)}${s.daysLeft !== null ? ` (${s.daysLeft >= 0 ? `${s.daysLeft} days left` : `${-s.daysLeft} days ago`})` : ""}` : "no end date";
      const suspended = s.state === "suspended";
      return `<tr><td><strong>${esc(l.name)}</strong>${l.staging ? ' <span class="ph-tag warn">staging</span>' : ""}${l.demo ? ' <span class="ph-tag ok">demo</span>' : ""}<br><small>${esc(l.id)}${l.city ? " · " + esc(l.city) : ""}</small></td>
        <td>${esc(s.planName || "—")}<br><small>${esc(detail)}</small></td><td><span class="ph-tag ${tone}">${esc(label)}</span>${suspended && l.suspendedReason ? `<br><small>${esc(l.suspendedReason)}</small>` : ""}</td>
        <td><div class="ph-actions" style="margin:0"><button class="ph-btn ghost small" type="button" data-lab-usage="${esc(l.id)}">Usage</button>${suspended ? `<button class="ph-btn small" type="button" data-lab-un="${esc(l.id)}">Reactivate</button>` : `<button class="ph-btn ghost small" type="button" data-lab-sus="${esc(l.id)}">Suspend</button>`}${!suspended && !l.trialGranted ? `<button class="ph-btn ghost small" type="button" data-lab-trial="${esc(l.id)}">Start trial</button>` : ""}</div></td></tr>`;
    }).join("") || '<tr><td colspan="4" class="ph-muted">No laboratories match.</td></tr>';
  } catch (error) { notify(error.message); }
}
let labTimer; $("lbQ").addEventListener("input", () => { clearTimeout(labTimer); labTimer = setTimeout(loadLabs, 300); }); $("lbState").addEventListener("change", loadLabs);
$("lbRows").addEventListener("click", event => {
  const usage = event.target.closest("[data-lab-usage]"), sus = event.target.closest("[data-lab-sus]"), un = event.target.closest("[data-lab-un]"), trial = event.target.closest("[data-lab-trial]");
  if (usage) guarded(usage, async () => {
    const r = await api(`/labs/${encodeURIComponent(usage.dataset.labUsage)}`), u = r.usage;
    $("lbDetail").hidden = false;
    $("lbDetail").innerHTML = `<h2>${esc(r.lab.name)}</h2><p class="ph-muted">Counts only. This view cannot show any patient, order, result or report.</p>
      <div class="ph-kpis">${[["Patients", u.patients], ["Orders", u.orders], ["Orders, last 30 days", u.ordersLast30Days], ["Reports issued", u.reportsIssued], ["Active staff", u.staff]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("")}</div>`;
    $("lbDetail").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  if (sus) { const reason = prompt("Why is this laboratory being suspended? Its staff are locked out of every screen until you reactivate it. Nothing is deleted, and reports already issued can still be checked by QR code."); if (reason) guarded(sus, async () => { await api(`/businesses/${encodeURIComponent(sus.dataset.labSus)}/suspend`, { reason }); notify("Laboratory suspended.", true); await loadLabs(); }); }
  if (un && confirm("Reactivate this laboratory?")) guarded(un, async () => { await api(`/businesses/${encodeURIComponent(un.dataset.labUn)}/reactivate`, {}); notify("Laboratory reactivated.", true); await loadLabs(); });
  if (trial) { const days = Number(prompt("Free trial length in days (1 to 60). A laboratory gets one trial.", "14")); if (days) guarded(trial, async () => { const r = await api(`/labs/${encodeURIComponent(trial.dataset.labTrial)}/trial`, { days }); notify(`Trial started. It ends on ${r.trialEndsOn}.`, true); await loadLabs(); }); }
});

/* ================= demo credentials (shared) ================= */
function showCreds(box, r) {
  box.hidden = false;
  box.innerHTML = `<strong>${esc(r.business.name)}</strong> (${esc(r.business.id)}) is ready for ${esc(r.days)} days.<br><strong>Copy these now: the passwords are shown once and cannot be recovered.</strong> Sign in at the normal login page with these emails. They are fictional addresses and cannot receive mail.
    <div class="ph-scroll"><table class="ph-table"><thead><tr><th>Role</th><th>Email</th><th>Password</th></tr></thead><tbody>${r.accounts.map(a => `<tr><td>${esc(a.role)}</td><td>${esc(a.email)}</td><td><code>${esc(a.password)}</code></td></tr>`).join("")}</tbody></table></div>
    <button class="ph-btn small ghost" type="button" data-creds="copy">Copy all</button> <button class="ph-btn small ghost" type="button" data-creds="hide">Hide</button>`;
  box.querySelector('[data-creds="copy"]').addEventListener("click", async () => { try { await navigator.clipboard.writeText(r.accounts.map(a => `${a.role}\t${a.email}\t${a.password}`).join("\n")); notify("Copied.", true); } catch { notify("Could not copy. Select the table and copy it."); } });
  box.querySelector('[data-creds="hide"]').addEventListener("click", () => { box.hidden = true; box.innerHTML = ""; });
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function makeDemo(productId, name, button, box, after) {
  await guarded(button, async () => {
    if (!confirm(`Create a fictional demo ${name} with a sign-in for each role? It runs a 14-day trial and holds no real data.`)) return;
    showCreds(box, await api("/demo", { productId }));
    if (after) await after();
  });
}
$("lbDemo").addEventListener("click", () => makeDemo("laboratory", "laboratory", $("lbDemo"), $("lbCreds"), loadLabs));

/* ================= categories hub ================= */
const rupees = value => `₹${Number(value).toLocaleString("en-IN")}`;
let categories = [];
async function loadCategories() {
  try {
    categories = (await api("/categories")).categories;
    $("catGrid").innerHTML = categories.map(c => {
      const plan = c.plans.length ? c.plans.map(p => `${esc(p.name)}${p.monthly ? ` · ${rupees(p.monthly)}/mo` : ""}${p.yearly ? ` · ${rupees(p.yearly)}/yr` : ""}${p.trialDays ? ` · ${p.trialDays}-day trial` : ""}`).join("<br>") : `List price ${rupees(c.monthlyPricePaise / 100)}/month. No plan created yet.`;
      const state = c.launched ? '<span class="ph-tag ok">On sale</span>' : c.stagingEnabled ? '<span class="ph-tag warn">Not on sale · staging on</span>' : '<span class="ph-tag bad">Not on sale</span>';
      const canUse = c.launched || c.stagingEnabled;
      return `<article class="cat-card"><header><b>${esc(c.name)}</b>${state}</header>
        <p class="cat-nums"><b>${esc(c.counts.total)}</b> businesses · ${esc(c.counts.active)} active · ${esc(c.counts.suspended)} suspended${c.counts.demo ? ` · ${esc(c.counts.demo)} demo` : ""}</p>
        <p class="ph-muted cat-plan">${plan}</p>
        <div class="ph-actions" style="margin:8px 0 0">
          <button class="ph-btn small" type="button" data-cat-add="${esc(c.id)}" ${canUse ? "" : "disabled title=\"Turn staging on for this category in Products & staging first\""}>Add business</button>
          <button class="ph-btn small ghost" type="button" data-cat-demo="${esc(c.id)}" ${canUse ? "" : "disabled"}>Demo account</button>
          <button class="ph-btn small ghost" type="button" data-cat-view="${esc(c.id)}">View</button>
          <a class="ph-btn small ghost" href="./super-admin-dashboard.html">Plans</a>
        </div></article>`;
    }).join("");
  } catch (error) { notify(error.message); }
}
let addFor = null;
$("catGrid").addEventListener("click", event => {
  const add = event.target.closest("[data-cat-add]"), demo = event.target.closest("[data-cat-demo]"), view = event.target.closest("[data-cat-view]");
  if (add) { addFor = categories.find(c => c.id === add.dataset.catAdd); $("catAddTitle").textContent = `Add ${addFor.name}`; $("catAddForm").reset(); $("catAdd").showModal(); }
  if (demo) { const c = categories.find(x => x.id === demo.dataset.catDemo); makeDemo(c.id, c.name, demo, $("catCreds"), loadCategories); }
  if (view) { const c = categories.find(x => x.id === view.dataset.catView); showTab("businesses"); const sel = $("bType"); if ([...sel.options].some(o => o.value === c.businessType)) sel.value = c.businessType; loadBusinesses(); }
});
$("caCancel").addEventListener("click", () => $("catAdd").close());
$("catAddForm").addEventListener("submit", event => {
  event.preventDefault();
  guarded($("caSave"), async () => {
    const r = await api("/businesses/add", { productId: addFor.id, name: $("caName").value, ownerEmail: $("caEmail").value, phone: $("caPhone").value, city: $("caCity").value, trialDays: $("caTrial").value });
    $("catAdd").close(); notify(`${r.business.name} added (${r.business.state === "trial" ? "trial until " + r.business.trialEndsOn : "owner pays first"}). The owner sees it under My businesses.`, true);
    await loadCategories(); loadBusinesses();
  });
});


/* ================= laboratory master catalogue ================= */
const master = { page: 0, rows: null, cats: false };
async function loadMaster() {
  const r = await api("/lab-master"), t = r.totals;
  $("mtTotals").innerHTML = [["Tests", t.tests], ["Categories", t.categories], ["Parameters", t.parameters], ["Formulas", t.formulas], ["With a price", t.priced], ["No price", t.unpriced]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
  if (!master.cats || $("mtCat").options.length !== r.categories.length + 1) {
    const opts = r.categories.map(c => `<option value="${esc(c.name)}">${esc(c.name)} (${esc(c.count)})</option>`).join("");
    $("mtCat").innerHTML = `<option value="">All categories</option>${opts}`; $("mpScope").innerHTML = `<option value="">Choose…</option><option value="__all">All tests</option>${opts}`; $("mcFrom").innerHTML = `<option value="">Choose…</option>${opts}`; master.cats = true;
  }
  $("mtImports").innerHTML = r.imports.map(i => `<tr><td>${esc(when(i.at))}</td><td>${esc(i.source || "")}${i.dryRun ? " (check)" : ""}</td><td class="r">${esc(i.total)}</td><td class="r">${esc(i.created)}</td><td class="r">${esc(i.updated)}</td><td class="r">${esc(i.unchanged)}</td><td class="r">${esc(i.duplicates)}</td><td class="r">${esc(i.failed)}</td></tr>`).join("") || '<tr><td colspan="8" class="ph-muted">No imports yet.</td></tr>';
  await loadMasterTests();
}
async function loadMasterTests() {
  const qs = new URLSearchParams({ q: $("mtQ").value.trim(), category: $("mtCat").value, page: String(master.page) });
  const r = await api(`/lab-master/tests?${qs}`);
  $("mtCount").textContent = `${r.total} test${r.total === 1 ? "" : "s"} · page ${r.page + 1} of ${Math.max(1, Math.ceil(r.total / 50))}`;
  $("mtRows").innerHTML = r.tests.map(t => `<tr><td>${esc(t.code)}</td><td>${esc(t.name)}${t.active ? "" : ' <span class="ph-tag">off</span>'}</td><td>${esc(t.category)}</td><td class="r">${esc(t.masterPrice)}</td><td class="r">${esc(t.paramCount)}</td><td class="r">${esc(t.formulaCount)}</td><td>${esc(t.version)}</td><td><button class="ph-btn ghost small" data-mt-active="${esc(t.code)}" data-on="${t.active ? "0" : "1"}" type="button">${t.active ? "Turn off" : "Turn on"}</button> <button class="ph-btn ghost small" data-mt-edit="${esc(t.code)}" type="button">Edit</button></td></tr>`).join("") || '<tr><td colspan="8" class="ph-muted">No tests.</td></tr>';
  $("mtPrev").disabled = r.page === 0; $("mtNext").disabled = (r.page + 1) * 50 >= r.total;
}
for (const id of ["mtQ", "mtCat"]) $(id).addEventListener("input", () => { master.page = 0; loadMasterTests().catch(e => notify(e.message)); });
$("mtPrev").addEventListener("click", () => { master.page--; loadMasterTests().catch(e => notify(e.message)); });
$("mtNext").addEventListener("click", () => { master.page++; loadMasterTests().catch(e => notify(e.message)); });
$("mtRows").addEventListener("click", event => { const b = event.target.closest("[data-mt-active]"); if (b) guarded(b, async () => { await api(`/lab-master/tests/${encodeURIComponent(b.dataset.mtActive)}/active`, { active: b.dataset.on === "1" }); await loadMasterTests(); }); });
const importBody = (dryRun, extra = {}) => ({ rows: master.rows, dryRun, source: master.filename || "import", filename: master.filename, updatePrices: $("mtPrices").checked, ...extra });
const reconcile = r => `${r.total} rows: ${r.created} new, ${r.updated} changed, ${r.unchanged} unchanged, ${r.duplicates} duplicate codes, ${r.failed} failed.${r.problems?.length ? ` First problem: row ${r.problems[0].row}: ${r.problems[0].errors[0]}` : ""}`;
$("mtFile").addEventListener("change", () => {
  const file = $("mtFile").files[0]; master.rows = null; $("mtGo").disabled = true; $("mtOut").textContent = "";
  if (!file) return;
  guarded(null, async () => {
    const text = await file.text();
    const rows = /\.json$/i.test(file.name) ? JSON.parse(text) : parseCsv(text.replace(/^\ufeff/, ""));
    if (!Array.isArray(rows)) throw new Error("The file must be a list of tests.");
    master.rows = rows; master.filename = file.name;
    const r = await api("/lab-master/import", importBody(true));
    $("mtOut").textContent = `Check: ${reconcile(r)}`; $("mtGo").disabled = !(r.created || r.updated || r.priceChanged);
  });
});
$("mtGo").addEventListener("click", event => guarded(event.target, async () => {
  if (!confirm("Import this file into the master catalogue? Existing tests with the same code are updated and their earlier version is kept.")) return;
  const r = await api("/lab-master/import", importBody(false, { skipInvalid: true }));
  $("mtOut").textContent = `Imported: ${reconcile(r)} Report saved.`; $("mtGo").disabled = true; master.rows = null; $("mtFile").value = "";
  await loadMaster();
}));
$("mtExport").addEventListener("click", event => guarded(event.target, async () => {
  const r = await api("/lab-master/export");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(r.rows, null, 1)], { type: "application/json" })); a.download = `lab-master-${new Date().toISOString().slice(0, 10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}));
const priceBody = dryRun => ({ mode: $("mpMode").value, value: Number($("mpValue").value), round: $("mpRound").value, reason: $("mpReason").value.trim(), dryRun, ...($("mpScope").value === "__all" ? { all: true } : { category: $("mpScope").value }) });
$("mpPreview").addEventListener("click", event => guarded(event.target, async () => {
  if (!$("mpScope").value) throw new Error("Choose which tests first.");
  const r = await api("/lab-master/prices", priceBody(true));
  $("mpOut").textContent = r.changed ? `${r.changed} master price${r.changed === 1 ? "" : "s"} would change. For example ${r.sample.slice(0, 3).map(c => `${c.code} ${c.from} → ${c.to}`).join("; ")}.` : "No price would change."; $("mpApply").disabled = !r.changed;
}));
$("mpApply").addEventListener("click", event => guarded(event.target, async () => {
  if (!confirm("Change these master prices? Laboratories keep the prices they have set.")) return;
  const r = await api("/lab-master/prices", priceBody(false)); notify(`${r.changed} master prices changed.`, true); $("mpApply").disabled = true; $("mpOut").textContent = ""; await loadMaster();
}));


/* ================= calculation formulas ================= */
const FM_STATUS = { draft: ["Draft", ""], source_verified: ["Source verified, awaiting validation", "warn"], validated: ["Validated", "ok"], retired: ["Retired", "bad"] };
const fm = { open: null, rows: null, filename: "" };
const fmBadge = st => { const [label, tone] = FM_STATUS[st] || [st, ""]; return `<span class="ph-tag ${tone}">${esc(label)}</span>`; };
async function loadFormulas() {
  const qs = new URLSearchParams({ q: $("fmQ").value.trim(), status: $("fmStatus").value });
  const r = await api(`/lab-formulas?${qs}`);
  $("fmTotals").innerHTML = [["Formulas", r.totals.formulas], ["Executable", r.totals.executable], ["Validated", r.totals.validated], ["Awaiting validation", r.byStatus.source_verified || 0], ["Draft", r.byStatus.draft || 0]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
  $("fmCount").textContent = `${r.formulas.length} shown`;
  $("fmRows").innerHTML = r.formulas.map(f => `<tr><td>${esc(f.id)}</td><td>${esc(f.name)}${f.executable ? "" : ' <span class="ph-tag">text only</span>'}</td><td>${esc(f.outputCode)}${f.outputUnit ? ` (${esc(f.outputUnit)})` : ""}</td><td>v${esc(f.latest)}</td><td>${fmBadge(f.latestStatus)}</td><td>${f.latestValidated ? `v${esc(f.latestValidated)}` : "—"}</td><td><button class="ph-btn ghost small" data-fm-open="${esc(f.id)}" type="button">Open</button></td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No formulas yet.</td></tr>';
}
for (const id of ["fmQ", "fmStatus"]) $(id).addEventListener("input", () => loadFormulas().catch(e => notify(e.message)));
async function openFormula(id) {
  const r = await api(`/lab-formulas/${encodeURIComponent(id)}`); fm.open = r;
  const box = $("fmDetail"); box.hidden = false;
  const line = (l, v) => v ? `<tr><th>${esc(l)}</th><td>${esc(v)}</td></tr>` : "";
  box.innerHTML = `<div class="ph-head"><h2>${esc(r.formula.id)} · ${esc(r.formula.name)}</h2><span><button class="ph-btn ghost small" id="fmClose" type="button">Close</button></span></div>` + r.versions.map(v => `
    <div class="ph-card" style="margin:8px 0"><div class="ph-head"><h3>Version ${esc(v.version)} ${fmBadge(v.status)}</h3><span>
      ${["draft", "source_verified"].includes(v.status) && v.expression ? `<button class="ph-btn small" data-fm-validate="${esc(v.version)}" type="button">Mark validated…</button>` : ""}
      ${v.status === "validated" ? `<button class="ph-btn small" data-fm-apply="${esc(v.version)}" type="button">Apply to master tests…</button>` : ""}
      ${v.status !== "retired" ? `<button class="ph-btn ghost small" data-fm-retire="${esc(v.version)}" type="button">Retire…</button>` : ""}
      <button class="ph-btn ghost small" data-fm-revise="${esc(v.version)}" type="button">Revise (new version)…</button></span></div>
      <table class="ph-table"><tbody>${line("In words", v.formulaText)}${line("Expression", v.expression || "(none: text only, cannot be applied)")}${line("Output", `${v.outputCode} ${v.outputUnit || ""}, ${v.precision} decimals`)}${line("Inputs", v.inputs.map(i => `${i.code}${i.unit ? ` (${i.unit})` : ""}${i.aliases?.length ? ` ≈ ${i.aliases.join("/")}` : ""}`).join(", "))}${line("Conditions", v.conditions)}${line("Applies to", v.population)}${line("Reference note", v.referenceNote)}${line("Interpretation", v.interpretation)}${line("Validation rules", v.validationRules)}${line("Limitations", v.limitations)}${line("Source", [v.sourceRef?.title, v.sourceRef?.url].filter(Boolean).join(" · "))}${line("Worked examples", v.examplesCheck ? `${v.examplesCheck.passed} of ${v.examplesCheck.total} pass${v.examplesCheck.failed.length ? ` (first failure: example ${v.examplesCheck.failed[0].example})` : ""}` : "")}${line("Change", v.changeNote)}${line("Validated by", v.validatedBy ? `${v.validatedBy}${v.validatedRole ? `, ${v.validatedRole}` : ""} on ${String(v.validatedAtIso || "").slice(0, 10)}${v.validationNote ? ` — ${v.validationNote}` : ""}` : "")}${line("Retired", v.retiredReason ? `${v.retiredReason} (${String(v.retiredAtIso || "").slice(0, 10)})` : "")}</tbody></table>
      <div id="fmApply${esc(v.version)}" class="ph-muted"></div></div>`).join("");
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
$("fmRows").addEventListener("click", event => { const b = event.target.closest("[data-fm-open]"); if (b) guarded(b, () => openFormula(b.dataset.fmOpen)); });
$("fmDetail").addEventListener("click", event => {
  const t = event.target; if (t.id === "fmClose") { $("fmDetail").hidden = true; return; }
  const id = fm.open?.formula.id; if (!id) return;
  const n = t.dataset.fmValidate || t.dataset.fmApply || t.dataset.fmRetire || t.dataset.fmRevise;
  if (t.dataset.fmValidate) guarded(t, async () => {
    const by = prompt("Name of the qualified person who has checked this formula (required):", ""); if (!by) return;
    const role = prompt("Their role or registration (optional):", "") || ""; const note = prompt("Validation note (optional):", "") || "";
    await api(`/lab-formulas/${encodeURIComponent(id)}/versions/${n}/validate`, { validatedBy: by, validatedRole: role, note }); notify("Version validated.", true); await openFormula(id); await loadFormulas();
  });
  if (t.dataset.fmRetire) guarded(t, async () => { const reason = prompt("Reason for retiring this version:", ""); if (!reason) return; await api(`/lab-formulas/${encodeURIComponent(id)}/versions/${n}/retire`, { reason }); notify("Version retired.", true); await openFormula(id); await loadFormulas(); });
  if (t.dataset.fmApply) guarded(t, async () => {
    const dry = await api(`/lab-formulas/${encodeURIComponent(id)}/versions/${n}/apply`, { dryRun: true });
    const sample = dry.results.slice(0, 8).map(x => `${x.code}: ${x.status === "apply" ? "will apply" : `skipped, ${x.reason}`}`).join("\n");
    $(`fmApply${n}`).textContent = `${dry.willApply} test(s) would change, ${dry.unchanged} already current, ${dry.skipped} skipped.`;
    if (!dry.willApply) return;
    if (!confirm(`Apply version ${n} to ${dry.willApply} master test(s)?\n\n${sample}\n\nEach affected test becomes a new master version (the old one is kept). Laboratories get it when they press "Update definitions from master".`)) return;
    const r = await api(`/lab-formulas/${encodeURIComponent(id)}/versions/${n}/apply`, {}); notify(`Applied to ${r.willApply} master test(s).`, true); $(`fmApply${n}`).textContent = `Applied to ${r.willApply} test(s); ${r.skipped} skipped.`;
  });
  if (t.dataset.fmRevise) openForm(fm.open.versions.find(v => String(v.version) === n), id);
});
function openForm(v, id) {
  $("fmForm").hidden = false; $("fmFormTitle").textContent = id ? `Revise ${id} (creates version ${fm.open.formula.latest + 1})` : "New formula";
  const x = v || { inputs: [], examples: [], precision: 2, sourceRef: {} };
  $("ffId").value = id || ""; $("ffId").disabled = !!id;
  const set = (k, val) => { $(k).value = val ?? ""; };
  set("ffName", x.name); set("ffPanel", x.panel); set("ffOut", x.outputCode); set("ffUnit", x.outputUnit); set("ffPrec", x.precision); set("ffExpr", x.expression); set("ffText", x.formulaText);
  set("ffCond", x.conditions); set("ffPop", x.population); set("ffRef", x.referenceNote); set("ffInterp", x.interpretation); set("ffVal", x.validationRules); set("ffLim", x.limitations); set("ffSrcT", x.sourceRef?.title); set("ffSrcU", x.sourceRef?.url);
  set("ffInputs", JSON.stringify(x.inputs || [], null, 1)); set("ffExamples", JSON.stringify(x.examples || [], null, 1)); set("ffNote", ""); $("ffNote").required = true;
  $("fmForm").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
$("fmNew").addEventListener("click", () => { fm.open = fm.open || null; $("fmForm").dataset.mode = "new"; openForm(null, ""); });
$("ffCancel").addEventListener("click", () => { $("fmForm").hidden = true; });
$("fmForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  let inputs, examples;
  try { inputs = JSON.parse($("ffInputs").value || "[]"); examples = JSON.parse($("ffExamples").value || "[]"); } catch { throw new Error("Inputs and examples must be valid JSON."); }
  const body = { id: $("ffId").value.trim(), name: $("ffName").value, panel: $("ffPanel").value, outputCode: $("ffOut").value, outputUnit: $("ffUnit").value, precision: $("ffPrec").value, expression: $("ffExpr").value, formulaText: $("ffText").value, conditions: $("ffCond").value, population: $("ffPop").value, referenceNote: $("ffRef").value, interpretation: $("ffInterp").value, validationRules: $("ffVal").value, limitations: $("ffLim").value, sourceRef: { title: $("ffSrcT").value, url: $("ffSrcU").value }, inputs, examples };
  const revising = $("ffId").disabled;
  if (revising) { const { id, ...changes } = body; await api(`/lab-formulas/${encodeURIComponent(body.id)}/revise`, { changes, changeNote: $("ffNote").value }); }
  else await api("/lab-formulas", { ...body, changeNote: $("ffNote").value });
  $("fmForm").hidden = true; notify("Saved as a new version. It needs validation before it can be applied.", true); await loadFormulas(); if (revising) await openFormula(body.id);
}); });
$("fmFile").addEventListener("change", () => {
  const file = $("fmFile").files[0]; fm.rows = null; $("fmGo").disabled = true; $("fmOut").textContent = ""; if (!file) return;
  guarded(null, async () => {
    const rows = JSON.parse(await file.text()); if (!Array.isArray(rows)) throw new Error("The file must be a list of formulas.");
    fm.rows = rows; fm.filename = file.name; const r = await api("/lab-formulas/import", { rows, dryRun: true });
    $("fmOut").textContent = `Check: ${r.total} formulas: ${r.created} new, ${r.newVersion} new version, ${r.unchanged} unchanged, ${r.conflicts} already validated (left alone), ${r.duplicates} duplicates, ${r.failed} failed.${r.problems.length ? ` First problem: ${r.problems[0].id || `row ${r.problems[0].row}`}: ${r.problems[0].errors[0]}` : ""}`;
    $("fmGo").disabled = !(r.created || r.newVersion);
  });
});
$("fmGo").addEventListener("click", event => guarded(event.target, async () => {
  if (!confirm("Import these formulas as 'source verified' (not validated)?")) return;
  const r = await api("/lab-formulas/import", { rows: fm.rows, skipInvalid: true, source: fm.filename }); $("fmOut").textContent = `Imported: ${r.created} new, ${r.newVersion} new version, ${r.unchanged} unchanged, ${r.conflicts} left alone, ${r.failed + r.duplicates} skipped.`;
  $("fmGo").disabled = true; $("fmFile").value = ""; fm.rows = null; await loadFormulas();
}));
$("tcRun").addEventListener("click", event => guarded(event.target, async () => {
  let inputs = {}, context = {};
  try { inputs = JSON.parse($("tcInputs").value || "{}"); context = JSON.parse($("tcCtx").value || "{}"); } catch { throw new Error("Inputs and patient must be valid JSON."); }
  const r = await api("/lab-formulas/evaluate", { expression: $("tcExpr").value, inputs, context });
  $("tcOut").textContent = r.ok ? `Result: ${r.value}` : `Not calculable: ${r.reason}`;
}));


/* ================= master data: edit a test, rename a category, parameter library ================= */
let editing = "";
$("mtRows").addEventListener("click", event => { const b = event.target.closest("[data-mt-edit]"); if (!b) return; guarded(b, async () => {
  const code = b.dataset.mtEdit, r = await api(`/lab-master/tests/${encodeURIComponent(code)}`), t = r.test; editing = code;
  $("mtEditCard").hidden = false; $("mtEditTitle").textContent = `Edit ${code} · ${t.name} (now version ${t.version || 1})`;
  const set = (id, v) => { $(id).value = v ?? ""; };
  set("meName", t.name); set("meCat", t.category); set("meSub", t.subcategory); set("meSample", t.sampleType); set("meMethod", t.method); set("meTat", t.turnaroundHours); set("meDesc", t.description); set("mePrep", t.preparation); set("meNote", "");
  $("meParams").value = JSON.stringify(t.parameters || [], null, 1); $("meUsage").textContent = "";
  $("mtEditCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
  api(`/lab-master/tests/${encodeURIComponent(code)}/usage`).then(u => { if (editing === code) $("meUsage").textContent = `${u.adopted} of ${u.labsChecked} laborator${u.labsChecked === 1 ? "y has" : "ies have"} this test${u.detached ? ` (${u.detached} edited it themselves)` : ""}.`; }).catch(() => {});
}); });
$("meCancel").addEventListener("click", () => { $("mtEditCard").hidden = true; editing = ""; });
$("meSave").addEventListener("click", event => guarded(event.target, async () => {
  let parameters; try { parameters = JSON.parse($("meParams").value || "[]"); } catch { throw new Error("Parameters must be valid JSON."); }
  const changes = { name: $("meName").value, category: $("meCat").value, subcategory: $("meSub").value, sampleType: $("meSample").value, method: $("meMethod").value, description: $("meDesc").value, preparation: $("mePrep").value, parameters };
  if ($("meTat").value !== "") changes.turnaroundHours = Number($("meTat").value);
  const r = await api(`/lab-master/tests/${encodeURIComponent(editing)}/definition`, { changes, changeNote: $("meNote").value });
  notify(`Saved as master version ${r.version}. Laboratories get it when they update from master.`, true); $("mtEditCard").hidden = true; editing = ""; master.cats = false; await loadMaster(); await loadMasterTests();
}));
const renamePlan = async dry => api("/lab-master/categories/rename", { from: $("mcFrom").value, to: $("mcTo").value, dryRun: dry });
$("mcPreview").addEventListener("click", event => guarded(event.target, async () => { const r = await renamePlan(true); $("mcOut").textContent = `${r.tests} test(s) would move${r.merging ? " into an existing category" : ""}. Each becomes a new master version.`; $("mcApply").disabled = !r.tests; }));
$("mcApply").addEventListener("click", event => guarded(event.target, async () => {
  if (!confirm(`Move these tests to "${$("mcTo").value}"?`)) return;
  const r = await renamePlan(false); $("mcOut").textContent = `Moved ${r.tests} test(s).`; $("mcApply").disabled = true; master.cats = false; await loadMaster(); await loadMasterTests();
}));
let plTimer;
async function loadParams() {
  const r = await api(`/lab-master/parameters?${new URLSearchParams({ q: $("plQ").value.trim(), mixedUnits: $("plMixed").checked ? "1" : "" })}`);
  $("plCount").textContent = `${r.totals.parameters} parameter names, ${r.totals.mixedUnits} with mixed units${r.total > r.parameters.length ? ` · showing the first ${r.parameters.length} of ${r.total}` : ""}`;
  $("plRows").innerHTML = r.parameters.map(p => `<tr><td>${esc(p.name)}</td><td class="r">${esc(p.tests)}</td><td>${p.units.map(u => `${esc(u.unit || "(none)")} ×${esc(u.count)}`).join(", ")}${p.mixedUnits ? ' <span class="ph-tag warn">mixed</span>' : ""}</td><td class="r">${esc(p.withRanges)}</td><td class="r">${esc(p.withFormula)}</td><td>${p.examples.map(esc).join(", ")}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No parameters.</td></tr>';
}
$("plQ").addEventListener("input", () => { clearTimeout(plTimer); plTimer = setTimeout(() => loadParams().catch(e => notify(e.message)), 300); });
$("plMixed").addEventListener("change", () => loadParams().catch(e => notify(e.message)));
document.querySelector('[data-tab="master"]').addEventListener("click", () => loadParams().catch(() => {}));

/* ================= laboratory usage and billing ================= */
let usageRows = [];
async function loadUsage() {
  const r = await api(`/lab-usage?${new URLSearchParams({ q: $("luQ").value.trim(), state: $("luState").value })}`); usageRows = r.labs;
  const sm = r.summary;
  $("luTotals").innerHTML = [["Laboratories", sm.labs], ["Demo", sm.demo], ["Locked", sm.locked], ["Suspended", sm.suspended], ...Object.entries(sm.byState).map(([k, v]) => [k.replace(/_/g, " "), v])].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
  $("luCount").textContent = `${r.total} laborator${r.total === 1 ? "y" : "ies"}${r.capped ? ` · showing the newest ${r.shown}; narrow with the search or state` : ""}`;
  $("luRows").innerHTML = r.labs.map(l => `<tr><td>${esc(l.name)}${l.demo ? ' <span class="ph-tag">demo</span>' : ""}<br><small class="ph-muted">${esc(l.id)}${l.city ? ` · ${esc(l.city)}` : ""}</small></td><td>${esc(l.state.replace(/_/g, " "))}${l.locked ? ' <span class="ph-tag warn">locked</span>' : ""}</td><td>${esc(l.expiresOn || "—")}</td><td class="r">${esc(l.ordersLast30Days)}</td><td class="r">${esc(l.reportsIssued)}</td><td class="r">${esc(l.tests)}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No laboratories.</td></tr>';
}
let luTimer; $("luQ").addEventListener("input", () => { clearTimeout(luTimer); luTimer = setTimeout(() => loadUsage().catch(e => notify(e.message)), 300); }); $("luState").addEventListener("change", () => loadUsage().catch(e => notify(e.message)));
// A spreadsheet treats a cell starting with = + - @ as a formula, so such text is prefixed with an apostrophe.
const csvCell = v => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
$("luCsv").addEventListener("click", () => {
  const head = ["Laboratory", "Id", "City", "State", "Expires or trial ends", "Locked", "Orders last 30 days", "Reports issued", "Tests", "Demo"];
  const lines = [head, ...usageRows.map(l => [l.name, l.id, l.city, l.state, l.expiresOn, l.locked ? "yes" : "no", l.ordersLast30Days, l.reportsIssued, l.tests, l.demo ? "yes" : "no"])].map(r => r.map(csvCell).join(",")).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([lines], { type: "text/csv" })); a.download = `lab-usage-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
});

/* ================= culture and sensitivity lists ================= */
let cultureData = { specimens: [], organisms: [], antibiotics: [] };
const csDetails = (kind, x) => kind === "organisms" ? [x.gramReaction, x.morphology, x.aerobicity].filter(Boolean).join(" · ") : kind === "antibiotics" ? [x.abbreviation, x.antibioticClass].filter(Boolean).join(" · ") : "";
async function loadCulture() {
  cultureData = await api("/lab-culture");
  $("csTotals").innerHTML = [["Specimens", cultureData.specimens.length], ["Organisms", cultureData.organisms.length], ["Antibiotics", cultureData.antibiotics.length]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
  const kind = $("csKind").value;
  $("csA").placeholder = kind === "organisms" ? "Gram reaction (e.g. Gram Negative)" : kind === "antibiotics" ? "Abbreviation" : "(not used)"; $("csB").placeholder = kind === "organisms" ? "Morphology (e.g. Bacilli)" : kind === "antibiotics" ? "Class" : "(not used)";
  $("csRows").innerHTML = cultureData[kind].map(x => `<tr><td>${esc(x.name)}</td><td>${esc(csDetails(kind, x))}</td><td>${x.active === false ? '<span class="ph-tag">off</span>' : "on"}</td><td><button class="ph-btn ghost small" type="button" data-cs-toggle="${esc(x.id)}" data-on="${x.active === false ? "1" : "0"}">${x.active === false ? "Turn on" : "Turn off"}</button></td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">Nothing here yet. Use the starter list or add one.</td></tr>';
}
$("csKind").addEventListener("change", () => loadCulture().catch(e => notify(e.message)));
$("csStarter").addEventListener("click", async () => { try { const r = await api(`/lab-culture/${$("csKind").value}/starter`, {}); $("csMsg").textContent = `${r.added} added.`; await loadCulture(); } catch (e) { notify(e.message); } });
$("csForm").addEventListener("submit", async event => {
  event.preventDefault(); const kind = $("csKind").value, a = $("csA").value.trim(), b = $("csB").value.trim();
  const body = { name: $("csName").value, ...(kind === "organisms" ? { gramReaction: a, morphology: b } : kind === "antibiotics" ? { abbreviation: a, antibioticClass: b } : {}) };
  try { await api(`/lab-culture/${kind}`, body); $("csForm").reset(); $("csMsg").textContent = "Saved."; await loadCulture(); } catch (e) { notify(e.message); }
});
$("csRows").addEventListener("click", async event => { const b = event.target.closest("[data-cs-toggle]"); if (!b) return; try { await api(`/lab-culture/${$("csKind").value}/${encodeURIComponent(b.dataset.csToggle)}/active`, { active: b.dataset.on === "1" }); await loadCulture(); } catch (e) { notify(e.message); } });
