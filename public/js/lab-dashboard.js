/* Dashboard: counts of work waiting and, for those allowed, today's money and latest orders. Every figure comes from /dashboard. */
export function initDashboard({ $, esc, api, inr, lcan, showTab, notify }) {
  const ui = { timer: null, data: null, active: false };
  const kpi = ([label, value, tab, warn]) => `<${tab ? `button type="button" data-go="${esc(tab)}"` : "div"} class="ph-kpi${warn ? " warn" : ""}"><b>${esc(value)}</b><span>${esc(label)}</span></${tab ? "button" : "div"}>`;
  const STATUS = { registered: "Registered", collected: "Sample collected", processing: "Processing", ready: "Report ready", delivered: "Delivered" };
  function draw() {
    const d = ui.data; if (!d) return;
    const t = d.today, a = d.attention, by = t.byStatus || {};
    $("dbToday").innerHTML = [["Orders today", t.orders], ["Registered", by.registered || 0], ["In the lab", (by.collected || 0) + (by.processing || 0)], ["Report ready", by.ready || 0], ["Delivered", by.delivered || 0], ["Cancelled", t.cancelled]].map(kpi).join("");
    $("dbAttention").innerHTML = [
      ["Samples to collect", a.samplesToCollect, "bench", a.samplesToCollect > 0], ["Samples to receive", a.samplesToReceive, "bench", false],
      ["Results to verify", a.resultsToVerify, "bench", false], ["Results to approve", a.resultsToApprove, "bench", false],
      ["Results not complete", a.resultsIncomplete, "bench", false], ["Overdue orders", a.overdueOrders, lcan("lab.register") ? "orders" : "", a.overdueOrders > 0]
    ].map(kpi).join("");
    $("dbMoneyCard").hidden = !d.money;
    if (d.money) $("dbMoney").innerHTML = [["Billed", inr(d.money.billedToday), "dues"], ["Received", inr(d.money.receivedToday), "collection"], ["Refunded", inr(d.money.refundedToday), "collection"], ["Balance due (all days)", `${inr(d.money.duesAmount)} · ${d.money.duesCount}`, "dues", d.money.duesCount > 0]].map(kpi).join("");
    $("dbLatestCard").hidden = !d.latest;
    if (d.latest) $("dbLatest").innerHTML = d.latest.map(o => `<tr><td><strong>${esc(o.sampleNo)}</strong></td><td>${esc(o.patientName)}<br><small>${esc(o.labNo)}</small></td><td>${esc(o.tests)}</td><td>${esc(STATUS[o.status] || o.status)}</td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No orders yet today.</td></tr>';
    $("dbNote").textContent = d.truncated ? "Some counts are capped at 300 because there is a lot waiting." : "";
  }
  function actions() {
    const list = [["lab.bill", "new", "New order"], ["lab.register", "patients", "Find a patient"], ["lab.collect", "bench", "Samples & results"], ["lab.bill", "collection", "Today's collection"], ["lab.manage", "tests", "Test catalogue"]];
    $("dbActions").innerHTML = list.filter(([perm]) => lcan(perm)).map(([, tab, label]) => `<button class="ph-btn ghost" type="button" data-go="${tab}">${esc(label)}</button>`).join("");
  }
  async function reload() {
    if (!ui.active || document.querySelector('[data-panel="dashboard"]').hidden) return;
    try { ui.data = await api("/dashboard"); draw(); } catch (error) { notify(`Could not load the dashboard: ${error.message}`); }
  }
  document.querySelector('[data-panel="dashboard"]').addEventListener("click", event => { const b = event.target.closest("[data-go]"); if (b) showTab(b.dataset.go); });
  return {
    reload,
    open() {
      ui.active = true; actions(); reload(); clearInterval(ui.timer);
      ui.timer = setInterval(() => { if (!document.hidden && !document.querySelector('[data-panel="dashboard"]').hidden) reload(); }, 60_000);
    }
  };
}
