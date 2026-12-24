/* Collection tab: what was received and handed back, by day or month and payment mode. All figures come from the server's ledger. */
export function initCollection({ $, esc, notify, api, guarded, todayIST, inr }) {
  const ui = { data: null };
  const modes = ["cash", "upi", "card"];
  const firstOfMonth = () => `${todayIST().slice(0, 8)}01`;
  function setRange(from, to, group) { $("cFrom").value = from; $("cTo").value = to; $("cGroup").value = group; }
  function draw() {
    const d = ui.data; if (!d) return;
    const head = `<tr><th>${d.group === "month" ? "Month" : "Date"}</th><th class="r">Bills</th><th class="r">Billed</th><th class="r">Cash</th><th class="r">UPI</th><th class="r">Card</th><th class="r">Received</th><th class="r">Refunded</th><th class="r">Net</th></tr>`;
    const line = r => `<td class="r">${esc(inr(r.collected.cash))}</td><td class="r">${esc(inr(r.collected.upi))}</td><td class="r">${esc(inr(r.collected.card))}</td><td class="r">${esc(inr(r.collectedTotal))}</td><td class="r">${esc(inr(r.refundedTotal))}</td><td class="r"><strong>${esc(inr(r.net))}</strong></td>`;
    const rows = d.rows.map(r => `<tr><td>${esc(r.period)}</td><td class="r">${esc(r.bills)}${r.voided ? `<br><small>${esc(r.voided)} cancelled</small>` : ""}</td><td class="r">${esc(inr(r.billed))}</td>${line(r)}</tr>`).join("");
    const t = d.total, kpi = ([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
    $("cOut").innerHTML = `${d.truncated ? '<p class="ph-notice">There is more data than can be shown. Choose a shorter period.</p>' : ""}
      <div class="ph-kpis">${[["Billed", inr(t.billed)], ["Net received", inr(t.net)], ["Cash (net)", inr(t.netByMode.cash)], ["UPI (net)", inr(t.netByMode.upi)], ["Card (net)", inr(t.netByMode.card)], ["Refunded", inr(t.refundedTotal)]].map(kpi).join("")}</div>
      <div class="ph-scroll"><table class="ph-table"><thead>${head}</thead><tbody>${rows || '<tr><td colspan="9" class="ph-muted">Nothing in this period.</td></tr>'}</tbody></table></div>
      <p class="ph-muted">${esc(d.from)} to ${esc(d.to)}. Concessions given: ${esc(inr(t.discount))}.</p>`;
  }
  async function load() {
    const q = new URLSearchParams({ from: $("cFrom").value, to: $("cTo").value, group: $("cGroup").value });
    ui.data = await api(`/collection?${q}`); draw();
  }
  $("cForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, load); });
  $("cToday").addEventListener("click", event => { setRange(todayIST(), todayIST(), "day"); guarded(event.target, load); });
  $("cMonth").addEventListener("click", event => { setRange(firstOfMonth(), todayIST(), "day"); guarded(event.target, load); });
  $("cPrint").addEventListener("click", () => window.print());
  $("cCsv").addEventListener("click", () => {
    const d = ui.data; if (!d) return notify("Press Show first.");
    const cell = v => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [["Period", "Bills", "Cancelled bills", "Billed", ...modes.map(m => `Received ${m}`), "Received", ...modes.map(m => `Refunded ${m}`), "Refunded", "Net"]];
    for (const r of [...d.rows]) lines.push([r.period, r.bills, r.voided, r.billed, ...modes.map(m => r.collected[m]), r.collectedTotal, ...modes.map(m => r.refunded[m]), r.refundedTotal, r.net]);
    const blob = new Blob([lines.map(l => l.map(cell).join(",")).join("\n")], { type: "text/csv" }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `collection-${d.from}-to-${d.to}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  return { open() { if (!$("cFrom").value) setRange(todayIST(), todayIST(), "day"); if (!ui.data) guarded($("cToday"), load); } };
}
