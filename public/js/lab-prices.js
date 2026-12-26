/* Prices tab: the laboratory's own price list, the master catalogue, bulk changes, a price file in and out, and price history.
   Every figure comes from the server; the server also checks who may change a price. */
import { pricesToCsv, preparePriceRows } from "./lab-price-core.js?v=s2p-4e5e8e9d27b6";
import { parseCsv } from "./lab-catalogue-core.js?v=s2p-4e5e8e9d27b6";

export function initPrices({ $, esc, notify, api, guarded, inr }) {
  const ui = { rows: [], edited: new Map(), page: 0, loaded: false, file: null };
  const PAGE = 50;
  const num = v => (v === "" || v === null || v === undefined ? null : Number(v));
  const FIELDS = [["price", "price"], ["discountPercent", "disc"], ["offerPrice", "offer"], ["offerFrom", "from"], ["offerTo", "to"], ["emergencyPrice", "emerg"]];

  const view = () => {
    const q = $("prQ").value.trim().toLowerCase(), cat = $("prCat").value;
    return ui.rows.filter(r => (!cat || r.category === cat) && (!q || `${r.code} ${r.name}`.toLowerCase().includes(q)));
  };
  function drawMaster(s) {
    const parts = [["In master", s.master], ["Added to this lab", s.adopted], ["Not added yet", s.missing], ["Updated in master", s.outdated], ["Edited here (kept)", s.detached], ["Same code, own test", s.conflicts]];
    $("prMaster").innerHTML = parts.map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
    $("prAdopt").disabled = !s.master; $("prSync").disabled = !s.adopted;
    $("prMasterNote").textContent = s.master ? "Adding tests copies their definitions and sets your price to the master price. Your own tests are never overwritten. Prices you set are never changed by a master update." : "The platform has not published a master catalogue yet.";
  }
  function draw() {
    const rows = view(), pages = Math.max(1, Math.ceil(rows.length / PAGE));
    ui.page = Math.min(ui.page, pages - 1);
    const cat = $("prCat"), keep = cat.value;
    if (cat.options.length <= 1) cat.insertAdjacentHTML("beforeend", [...new Set(ui.rows.map(r => r.category).filter(Boolean))].sort().map(c => `<option>${esc(c)}</option>`).join(""));
    cat.value = keep;
    if ($("pbScope").options.length <= 1) $("pbScope").insertAdjacentHTML("beforeend", [...cat.options].slice(1).map(o => `<option>${esc(o.value)}</option>`).join(""));
    const cell = (r, key, type, w) => { const v = (ui.edited.get(r.code) || {})[key] ?? r[key]; return `<td><input data-pr="${esc(key)}" data-code="${esc(r.code)}" type="${type}" ${type === "number" ? 'min="0" step="0.01"' : ""} value="${esc(v ?? "")}" style="width:${w}" aria-label="${esc(key)} for ${esc(r.name)}"></td>`; };
    $("prRows").innerHTML = rows.slice(ui.page * PAGE, ui.page * PAGE + PAGE).map(r => `<tr class="${ui.edited.has(r.code) ? "edited" : ""}"><td>${esc(r.code || "—")}</td><td>${esc(r.name)}${r.active === false ? ' <span class="ph-tag">off</span>' : ""}</td><td class="r">${r.masterPrice === null ? "—" : esc(inr(r.masterPrice))}</td>${cell(r, "price", "number", "5.5em")}${cell(r, "discountPercent", "number", "4em")}${cell(r, "offerPrice", "number", "5.5em")}${cell(r, "offerFrom", "date", "9em")}${cell(r, "offerTo", "date", "9em")}${cell(r, "emergencyPrice", "number", "5.5em")}<td>${r.code ? `<button class="ph-btn ghost small" data-hist="${esc(r.code)}" type="button">History</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="10" class="ph-muted">No tests match.</td></tr>';
    $("prCount").textContent = `${rows.length} test${rows.length === 1 ? "" : "s"} · page ${ui.page + 1} of ${pages}${ui.edited.size ? ` · ${ui.edited.size} edited, not saved` : ""}`;
    $("prPrev").disabled = ui.page === 0; $("prNext").disabled = ui.page >= pages - 1; $("prSave").disabled = !ui.edited.size;
  }
  async function load() {
    const [status, list] = await Promise.all([api("/master/status"), api("/prices")]);
    ui.rows = list.rows; ui.loaded = true; ui.edited.clear(); drawMaster(status); draw();
  }

  $("prRows").addEventListener("input", event => {
    const el = event.target.closest("[data-pr]"); if (!el) return;
    const code = el.dataset.code, row = ui.rows.find(r => r.code === code), entry = ui.edited.get(code) || {};
    entry[el.dataset.pr] = el.value; ui.edited.set(code, entry);
    const same = Object.entries(entry).every(([k, v]) => String(row[k] ?? "") === String(v));
    if (same) ui.edited.delete(code);
    el.closest("tr").classList.toggle("edited", ui.edited.has(code)); $("prSave").disabled = !ui.edited.size;
    $("prCount").textContent = `${view().length} tests · ${ui.edited.size} edited, not saved`;
  });
  for (const id of ["prQ", "prCat"]) $(id).addEventListener("input", () => { ui.page = 0; draw(); });
  $("prPrev").addEventListener("click", () => { ui.page--; draw(); });
  $("prNext").addEventListener("click", () => { ui.page++; draw(); });

  $("prSave").addEventListener("click", event => guarded(event.target, async () => {
    const reason = $("prReason").value.trim();
    if (reason.length < 3) throw new Error("Enter the reason for the price change first.");
    const rows = [...ui.edited].map(([code, e]) => ({ code, ...Object.fromEntries(Object.entries(e).map(([k, v]) => [k, k === "offerFrom" || k === "offerTo" ? v : v === "" ? (k === "price" ? v : null) : v])) }));
    const r = await api("/prices/apply", { rows, reason });
    notify(`${r.changed} price${r.changed === 1 ? "" : "s"} saved.`, true); $("prReason").value = "";
  }));

  const bulkBody = dryRun => ({ mode: $("pbMode").value, value: Number($("pbValue").value), round: $("pbRound").value, category: $("pbScope").value === "all" ? "" : $("pbScope").value, all: $("pbScope").value === "all", reason: $("pbReason").value.trim(), dryRun });
  $("pbPreview").addEventListener("click", event => guarded(event.target, async () => {
    const r = await api("/prices/bulk", bulkBody(true));
    $("pbOut").textContent = r.changed ? `${r.changed} price${r.changed === 1 ? "" : "s"} would change. For example: ${r.sample.slice(0, 3).map(s => `${s.name} ${inr(s.from)} → ${inr(s.to)}`).join("; ")}.` : "No price would change.";
    $("pbApply").disabled = !r.changed;
  }));
  $("pbApply").addEventListener("click", event => guarded(event.target, async () => {
    if (!confirm("Apply this price change to your price list? Orders already placed keep their prices.")) return;
    const r = await api("/prices/bulk", bulkBody(false));
    notify(`${r.changed} price${r.changed === 1 ? "" : "s"} changed.`, true); $("pbOut").textContent = ""; $("pbApply").disabled = true;
  }));
  $("pbReset").addEventListener("click", event => guarded(event.target, async () => {
    const reason = $("pbReason").value.trim();
    const dry = await api("/prices/reset-to-master", { dryRun: true });
    if (!dry.changed) return notify("Every added test is already at its master price.", true);
    if (reason.length < 3) throw new Error("Enter the reason for the price change first.");
    if (!confirm(`Put ${dry.changed} test${dry.changed === 1 ? "" : "s"} back on the master price?`)) return;
    await api("/prices/reset-to-master", { reason }); notify(`${dry.changed} price${dry.changed === 1 ? "" : "s"} reset to master.`, true);
  }));

  $("prAdopt").addEventListener("click", event => guarded(event.target, async () => {
    const dry = await api("/master/adopt", { dryRun: true });
    if (!dry.willAdd) return notify("Nothing new to add from the master catalogue.", true);
    if (!confirm(`Add ${dry.willAdd} test${dry.willAdd === 1 ? "" : "s"} from the master catalogue at the master price?${dry.conflicts ? ` ${dry.conflicts} master code(s) match your own tests and are skipped.` : ""}`)) return;
    await api("/master/adopt", {}); notify(`${dry.willAdd} tests added.`, true);
  }));
  $("prSync").addEventListener("click", event => guarded(event.target, async () => {
    const dry = await api("/master/adopt", { mode: "sync", dryRun: true });
    if (!dry.willSync) return notify(`Nothing to update.${dry.detached ? ` ${dry.detached} test(s) you edited are left as they are.` : ""}`, true);
    if (!confirm(`Update the definitions of ${dry.willSync} test${dry.willSync === 1 ? "" : "s"} from the master catalogue? Your prices are not changed.${dry.detached ? ` ${dry.detached} test(s) you edited are skipped.` : ""}`)) return;
    await api("/master/adopt", { mode: "sync" }); notify(`${dry.willSync} tests updated.`, true);
  }));

  $("prExport").addEventListener("click", event => guarded(event.target, async () => {
    const list = await api("/prices");
    const blob = new Blob([pricesToCsv(list.rows)], { type: "text/csv;charset=utf-8" }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `price-list-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }));
  $("prFile").addEventListener("change", async () => {
    const file = $("prFile").files[0]; ui.file = null; $("prFileOut").textContent = ""; $("prFileGo").disabled = true;
    if (!file) return;
    try {
      const text = await file.text();
      const rows = /\.json$/i.test(file.name) ? JSON.parse(text) : parseCsv(text.replace(/^\ufeff/, ""));
      const p = preparePriceRows(rows);
      if (!p.ok) throw new Error(p.error);
      ui.file = rows;
      const dry = await api("/prices/apply", { rows, dryRun: true });
      $("prFileOut").textContent = `${dry.total} rows: ${dry.changed} would change, ${dry.unchanged} unchanged, ${dry.unknown} codes not in your catalogue, ${dry.invalid} with problems.${dry.problems.length ? ` First problem: row ${dry.problems[0].row}: ${dry.problems[0].errors[0]}` : ""}`;
      $("prFileGo").disabled = !dry.changed;
    } catch (error) { notify(error.message); }
  });
  $("prFileGo").addEventListener("click", event => guarded(event.target, async () => {
    const reason = $("pfReason").value.trim();
    if (reason.length < 3) throw new Error("Enter the reason for the price change first.");
    const r = await api("/prices/apply", { rows: ui.file, reason, skipInvalid: true });
    notify(`${r.changed} price${r.changed === 1 ? "" : "s"} changed.`, true); $("prFile").value = ""; $("prFileOut").textContent = ""; $("prFileGo").disabled = true; ui.file = null;
  }));

  $("prRows").addEventListener("click", event => {
    const b = event.target.closest("[data-hist]"); if (!b) return;
    guarded(b, async () => {
      const r = await api(`/prices/history?code=${encodeURIComponent(b.dataset.hist)}`);
      const box = $("prHist"); box.hidden = false;
      const line = h => Object.entries(h.changes || {}).map(([k, d]) => `${k}: ${d.from ?? "—"} → ${d.to ?? "—"}`).join(", ");
      box.innerHTML = `<h3>Price history · ${esc(b.dataset.hist)}</h3>${r.history.length ? `<table class="ph-table"><thead><tr><th>When</th><th>Change</th><th>Reason</th></tr></thead><tbody>${r.history.map(h => `<tr><td>${esc(String(h.at || "").slice(0, 16).replace("T", " "))}</td><td>${esc(line(h))}</td><td>${esc(h.reason || "")}</td></tr>`).join("")}</tbody></table>` : '<p class="ph-muted">No price changes recorded yet.</p>'}<div class="ph-actions"><button class="ph-btn ghost" id="prHistClose" type="button">Close</button></div>`;
      $("prHistClose").addEventListener("click", () => { box.hidden = true; });
    });
  });

  return { load: () => load().catch(error => notify(error.message)), loaded: () => ui.loaded };
}
