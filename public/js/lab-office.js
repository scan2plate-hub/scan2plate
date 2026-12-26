/* Office screens: expenses, referring doctors (and the orders-by-doctor count), the day book under Collection, and the doctor picker on a new order.
   All figures come from the server; the browser only shows them. Referral commission is deliberately not calculated. */
import { EXPENSE_CATEGORIES } from "./lab-office-core.js?v=s2p-2a21474955f9";

export function initOffice({ $, esc, notify, api, guarded, todayIST, inr, lcan }) {
  const monthStart = () => `${todayIST().slice(0, 8)}01`;
  const q = (from, to, group = "day") => new URLSearchParams({ from, to, group });
  $("xCat").innerHTML = `<option value="">Choose…</option>${EXPENSE_CATEGORIES.map(c => `<option>${esc(c)}</option>`).join("")}`;

  /* ----- expenses ----- */
  async function loadExpenses() {
    const r = await api(`/expenses?${q($("xFrom").value, $("xTo").value, $("xGroup").value)}`), t = r.total;
    const kpi = ([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
    const canVoid = lcan("lab.manage");
    $("xOut").innerHTML = `${r.truncated ? '<p class="ph-notice">There are more entries than can be shown. Choose a shorter period.</p>' : ""}
      <div class="ph-kpis">${[["Spent", inr(t.total)], ["Cash", inr(t.byMode.cash)], ["UPI", inr(t.byMode.upi)], ["Card", inr(t.byMode.card)], ["Bank", inr(t.byMode.bank)], ["Entries", t.count]].map(kpi).join("")}</div>
      ${r.categories.length ? `<p class="ph-muted">By category: ${r.categories.map(c => `${esc(c.category)} ${esc(inr(c.total))}`).join(" · ")}</p>` : ""}
      <div class="ph-scroll"><table class="ph-table"><thead><tr><th>Date</th><th>Category</th><th>For</th><th>Paid to</th><th>By</th><th class="r">Amount</th><th></th></tr></thead><tbody>${r.expenses.map(e => `<tr${e.status === "void" ? ' style="opacity:.55"' : ""}><td>${esc(e.date)}</td><td>${esc(e.category)}</td><td>${esc(e.note)}${e.status === "void" ? `<br><small>Cancelled: ${esc(e.voidReason || "")}</small>` : ""}</td><td>${esc(e.payee || "")}</td><td>${esc(e.mode)}</td><td class="r">${esc(inr(e.amount))}</td><td>${e.status !== "void" && canVoid ? `<button class="ph-btn ghost small" data-x-void="${esc(e.id)}" type="button">Cancel</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No expenses in this period.</td></tr>'}</tbody></table></div>
      ${r.count > r.shown ? `<p class="ph-muted">Showing the latest ${esc(r.shown)} of ${esc(r.count)}. The totals above count all of them.</p>` : ""}`;
  }
  $("xForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
    await api("/expenses", { date: $("xDate").value, category: $("xCat").value, amount: $("xAmt").value, mode: $("xMode").value, payee: $("xPayee").value, reference: $("xRef").value, note: $("xNote").value });
    for (const id of ["xAmt", "xPayee", "xRef", "xNote"]) $(id).value = ""; notify("Expense saved.", true); await loadExpenses();
  }); });
  $("xShow").addEventListener("click", event => guarded(event.target, loadExpenses));
  $("xMonth").addEventListener("click", event => { $("xFrom").value = monthStart(); $("xTo").value = todayIST(); guarded(event.target, loadExpenses); });
  $("xOut").addEventListener("click", event => { const b = event.target.closest("[data-x-void]"); if (!b) return; const reason = prompt("Why is this expense being cancelled? It stays on record, marked as cancelled.", ""); if (!reason) return; guarded(b, async () => { await api(`/expenses/${encodeURIComponent(b.dataset.xVoid)}/void`, { reason }); notify("Expense cancelled.", true); await loadExpenses(); }); });

  /* ----- doctors ----- */
  let doctors = [];
  const fillPicker = () => { const keep = $("nDoctor").value; $("nDoctor").innerHTML = `<option value="">Not in the list (type below)</option>${doctors.filter(d => d.active !== false).map(d => `<option value="${esc(d.id)}">${esc(d.name)}${d.speciality ? ` (${esc(d.speciality)})` : ""}</option>`).join("")}`; $("nDoctor").value = keep; };
  async function loadDoctors() {
    doctors = (await api("/doctors")).doctors; fillPicker(); const canEdit = lcan("lab.manage");
    $("drRows").innerHTML = doctors.map(d => `<tr${d.active === false ? ' style="opacity:.55"' : ""}><td>${esc(d.name)}${d.active === false ? ' <span class="ph-tag">off</span>' : ""}<br><small>${esc([d.speciality, d.registrationNo].filter(Boolean).join(" · "))}</small></td><td>${esc(d.qualification || "")}</td><td>${esc(d.phone || "")}</td><td>${esc(d.clinic || "")}</td><td>${canEdit ? `<button class="ph-btn ghost small" data-dr-active="${esc(d.id)}" data-on="${d.active === false ? "1" : "0"}" type="button">${d.active === false ? "Turn on" : "Turn off"}</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No doctors yet.</td></tr>';
  }
  $("drForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
    await api("/doctors", { name: $("drName").value, qualification: $("drQual").value, registrationNo: $("drReg").value, speciality: $("drSpec").value, phone: $("drPhone").value, clinic: $("drClinic").value });
    $("drForm").reset(); notify("Doctor added.", true); await loadDoctors();
  }); });
  $("drRows").addEventListener("click", event => { const b = event.target.closest("[data-dr-active]"); if (b) guarded(b, async () => { await api(`/doctors/${encodeURIComponent(b.dataset.drActive)}`, { active: b.dataset.on === "1" }); await loadDoctors(); }); });
  async function loadReferrals() {
    const r = await api(`/doctors/report?${q($("drFrom").value, $("drTo").value)}`);
    $("drOut").innerHTML = `${r.truncated ? '<p class="ph-notice">Only the first part of a very large period is counted. Choose a shorter period.</p>' : ""}<div class="ph-scroll"><table class="ph-table"><thead><tr><th>Referred by</th><th class="r">Orders</th><th class="r">Billed</th></tr></thead><tbody>${r.doctors.map(d => `<tr><td>${esc(d.name)}${d.doctorId ? "" : ' <small class="ph-muted">(typed)</small>'}</td><td class="r">${esc(d.orders)}</td><td class="r">${esc(inr(d.billed))}</td></tr>`).join("") || '<tr><td colspan="3" class="ph-muted">No referred orders in this period.</td></tr>'}</tbody></table></div><p class="ph-muted">Counts and billed amounts only.</p>`;
  }
  $("drShow").addEventListener("click", event => guarded(event.target, loadReferrals));
  $("drMonth").addEventListener("click", event => { $("drFrom").value = monthStart(); $("drTo").value = todayIST(); guarded(event.target, loadReferrals); });
  // a doctor picked from the list replaces the typed name
  $("nDoctor").addEventListener("change", () => { $("nRef").disabled = !!$("nDoctor").value; if ($("nDoctor").value) $("nRef").value = ""; });

  /* ----- day book, under Collection ----- */
  async function loadDayBook() {
    if (!lcan("lab.bill")) return;
    const box = $("cBook"); box.hidden = false;
    try {
      const r = await api(`/daybook?${q($("cFrom").value, $("cTo").value, $("cGroup").value)}`), t = r.total, kpi = ([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
      box.innerHTML = `<h2>Day book</h2><p class="ph-muted">What was received (net of refunds) less what was spent. <strong>Cash in hand</strong> is net cash received less cash expenses; UPI, card and bank are not cash.</p>
        <div class="ph-kpis">${[["Net received", inr(t.netReceived)], ["Expenses", inr(t.expenses)], ["Result", inr(t.result)], ["Cash in hand", inr(t.cashInHand)]].map(kpi).join("")}</div>
        <div class="ph-scroll"><table class="ph-table"><thead><tr><th>${r.group === "month" ? "Month" : "Date"}</th><th class="r">Billed</th><th class="r">Net received</th><th class="r">Expenses</th><th class="r">Result</th><th class="r">Cash in hand</th></tr></thead><tbody>${r.rows.map(x => `<tr><td>${esc(x.period)}</td><td class="r">${esc(inr(x.billed))}</td><td class="r">${esc(inr(x.netReceived))}</td><td class="r">${esc(inr(x.expenses))}</td><td class="r">${esc(inr(x.result))}</td><td class="r">${esc(inr(x.cashInHand))}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">Nothing in this period.</td></tr>'}</tbody></table></div>`;
    } catch (error) { box.innerHTML = `<p class="ph-muted">The day book could not be loaded: ${esc(error.message)}</p>`; }
  }
  for (const id of ["cForm"]) $(id).addEventListener("submit", () => setTimeout(loadDayBook, 0));
  for (const id of ["cToday", "cMonth"]) $(id).addEventListener("click", () => setTimeout(loadDayBook, 0));

  return {
    openExpenses() { if (!$("xFrom").value) { $("xFrom").value = monthStart(); $("xTo").value = todayIST(); $("xDate").value = todayIST(); } guarded(null, loadExpenses); },
    openDoctors() { if (!$("drFrom").value) { $("drFrom").value = monthStart(); $("drTo").value = todayIST(); } guarded(null, async () => { await loadDoctors(); if (lcan("lab.bill")) await loadReferrals(); }); },
    openCollection() { setTimeout(loadDayBook, 150); },
    loadPicker() { return api("/doctors?active=1").then(r => { doctors = r.doctors; fillPicker(); }).catch(() => {}); }
  };
}
