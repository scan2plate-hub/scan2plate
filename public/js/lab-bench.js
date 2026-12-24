/* Laboratory bench: the day's samples (collect, receive, process, complete, reject, recollect), barcode labels, and result entry.
   The rules (sample states, formulas, ranges, flags, barcode) live in lab-results-core.js, shared with the server, which
   recomputes and enforces everything: what this screen shows while typing is only a preview of the server's numbers. */
import { buildSheet, FLAG_LABEL, nextSampleStatus, code39Svg, code39Valid } from "./lab-results-core.js?v=s2p-aea9290dfb7b";

const STEP = { pending: "Collected", collected: "Received", received: "Start processing", processing: "Complete" };
const TO = { pending: "collected", collected: "received", received: "processing", processing: "completed" };
const TAG = { pending: "warn", collected: "", received: "", processing: "", completed: "ok", rejected: "bad" };
const LABEL = { pending: "Waiting", collected: "Collected", received: "Received", processing: "Processing", completed: "Completed", rejected: "Rejected" };

export function initBench({ $, esc, notify, api, guarded, todayIST, canEnter }) {
  const ui = { samples: [], orders: new Map(), timer: null, rc: null, seq: 0 };

  /* ---------- the worklist ---------- */
  async function load() {
    const seq = ++ui.seq;
    $("sCount").textContent = "Loading samples…";
    try {
      const date = $("sDate").value || todayIST();
      const [s, o] = await Promise.all([api(`/samples?date=${encodeURIComponent(date)}&status=${encodeURIComponent($("sStatus").value)}`), api(`/orders?date=${encodeURIComponent(date)}`).catch(() => ({ orders: [] }))]);
      if (seq !== ui.seq) return;
      ui.samples = s.samples; ui.orders = new Map((o.orders || []).map(x => [x.id, x]));
      render();
    } catch (error) { if (seq === ui.seq) { $("sCount").textContent = ""; notify(`Could not load samples: ${error.message}`); } }
  }
  function render() {
    const q = $("sFilter").value.trim().toLowerCase();
    const rows = ui.samples.filter(s => !q || `${s.accession} ${s.labNo}`.toLowerCase().includes(q));
    $("sCount").textContent = rows.length ? `${rows.length} sample(s).` : "No samples match. Samples appear when an order is registered.";
    $("sRows").innerHTML = rows.map(s => {
      const order = ui.orders.get(s.orderId), name = order ? ` <small>${esc(order.patientName)}</small>` : "";
      const next = TO[s.status];
      return `<tr><td><strong>${esc(s.accession)}</strong>${s.recollectOf ? " <small>recollected</small>" : ""}</td><td>${esc(s.labNo)}${name}</td><td>${esc(s.sampleType)}</td><td>${esc(s.testIds.length)}</td><td><span class="ph-tag ${TAG[s.status]}">${esc(LABEL[s.status] || s.status)}</span>${s.rejectedReason ? `<br><small>${esc(s.rejectedReason)}</small>` : ""}</td><td class="lab-acts">
        ${next ? `<button class="ph-btn" data-move="${esc(s.id)}" data-to="${esc(next)}" type="button">${esc(STEP[s.status])}</button>` : ""}
        ${["collected", "received", "processing"].includes(s.status) ? `<button class="ph-btn ghost" data-reject="${esc(s.id)}" type="button">Reject</button>` : ""}
        ${s.status === "rejected" && !s.recollected ? `<button class="ph-btn" data-recollect="${esc(s.id)}" type="button">Recollect</button>` : ""}
        ${canEnter() && ["received", "processing", "completed"].includes(s.status) ? `<button class="ph-btn ghost" data-results="${esc(s.id)}" type="button">Results</button>` : ""}
        ${code39Valid(s.accession) ? `<button class="ph-btn ghost" data-label="${esc(s.id)}" type="button" aria-label="Print label for ${esc(s.accession)}">Label</button>` : ""}</td></tr>`;
    }).join("") || '<tr><td colspan="6" class="ph-muted">Nothing to show.</td></tr>';
  }
  $("sDate").addEventListener("change", load); $("sStatus").addEventListener("change", load);
  $("sFilter").addEventListener("input", () => { clearTimeout(ui.timer); ui.timer = setTimeout(render, 200); });
  $("sRows").addEventListener("click", event => {
    const b = event.target.closest("button"); if (!b) return;
    const id = b.dataset.move || b.dataset.reject || b.dataset.recollect || b.dataset.results || b.dataset.label, sample = ui.samples.find(s => s.id === id);
    if (!sample) return;
    if (b.dataset.move) guarded(b, async () => { await api(`/samples/${encodeURIComponent(id)}/status`, { status: b.dataset.to }); notify(`${sample.accession}: ${LABEL[b.dataset.to] || b.dataset.to}.`, true); await load(); });
    else if (b.dataset.reject) { $("sReasonForm").hidden = false; $("sReasonId").value = id; $("sReasonTitle").textContent = `Reject ${sample.accession}`; $("sReason").value = ""; $("sReason").focus(); }
    else if (b.dataset.recollect) guarded(b, async () => { const r = await api(`/samples/${encodeURIComponent(id)}/recollect`, {}); notify(`New sample ${r.accession} is waiting to be collected.`, true); await load(); });
    else if (b.dataset.results) openResults(sample);
    else if (b.dataset.label) printLabel(sample);
  });
  $("sReasonCancel").addEventListener("click", () => { $("sReasonForm").hidden = true; });
  $("sReasonForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => { await api(`/samples/${encodeURIComponent($("sReasonId").value)}/status`, { status: "rejected", reason: $("sReason").value }); $("sReasonForm").hidden = true; notify("Sample rejected. Use Recollect to request a new one.", true); await load(); });
  });

  function printLabel(sample) {
    const order = ui.orders.get(sample.orderId), w = window.open("", "_blank", "width=420,height=320");
    if (!w) return notify("Allow pop-ups for this site to print labels.");
    const svg = code39Svg(sample.accession, { height: 46 });
    w.document.write(`<!doctype html><title>Label ${esc(sample.accession)}</title><body style="font:14px sans-serif;margin:12px">${svg}<div><strong>${esc(sample.accession)}</strong> · ${esc(sample.sampleType)}</div><div>${esc(sample.labNo)}${order ? ` · ${esc(order.patientName)}` : ""} · ${esc(sample.date)}</div><script>setTimeout(()=>print(),200)<\/script>`);
    w.document.close();
  }

  /* ---------- result entry ---------- */
  const rangeText = r => {
    if (!r) return "<small>none set</small>";
    if (r.expected !== undefined) return `Expected: ${esc(r.expected)}`;
    const main = r.low !== null && r.low !== undefined ? (r.high !== null && r.high !== undefined ? `${esc(r.low)} – ${esc(r.high)}` : `> ${esc(r.low)}`) : `< ${esc(r.high)}`;
    const crit = [r.criticalLow !== null && r.criticalLow !== undefined ? `≤ ${esc(r.criticalLow)}` : "", r.criticalHigh !== null && r.criticalHigh !== undefined ? `≥ ${esc(r.criticalHigh)}` : ""].filter(Boolean).join(", ");
    return `${main}${crit ? `<br><small>critical ${crit}</small>` : ""}`;
  };
  const flagTag = row => row.flag ? `<span class="ph-tag ${row.flag === "normal" ? "ok" : row.flag.startsWith("critical") ? "bad" : "warn"}">${esc(FLAG_LABEL[row.flag] || row.flag)}</span>` : "";

  async function openResults(sample, testId) {
    $("rCard").hidden = false; $("rCard").scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const bench = await api(`/orders/${encodeURIComponent(sample.orderId)}/bench`);
      const tests = bench.order.tests.filter(t => sample.testIds.includes(t.id));
      ui.rc = { orderId: sample.orderId, tests, resultsByTest: new Map(bench.results.map(r => [r.testId, r])), sample, order: bench.order };
      $("rTitle").textContent = `Results · ${sample.accession}`;
      $("rWho").textContent = `${bench.order.patientName} (${bench.order.labNo})`;
      renderTestButtons(testId || tests[0]?.id);
      if (tests.length) await loadSheet(testId || tests[0].id); else { $("rRows").innerHTML = ""; $("rNotice").textContent = "This sample has no tests."; }
    } catch (error) { notify(error.message); }
  }
  function renderTestButtons(active) {
    $("rTests").innerHTML = ui.rc.tests.map(t => { const r = ui.rc.resultsByTest.get(t.id); return `<button class="ph-btn ${t.id === active ? "" : "ghost"}" data-rtest="${esc(t.id)}" type="button">${esc(t.name)}${r ? (r.complete ? " ✓" : " …") : ""}</button>`; }).join("");
  }
  $("rTests").addEventListener("click", event => { const b = event.target.closest("[data-rtest]"); if (b) { renderTestButtons(b.dataset.rtest); loadSheet(b.dataset.rtest); } });
  $("rClose").addEventListener("click", () => { $("rCard").hidden = true; ui.rc = null; });

  async function loadSheet(testId) {
    const rc = ui.rc; rc.testId = testId; $("rRows").innerHTML = '<tr><td colspan="5" class="ph-muted" role="status">Loading…</td></tr>'; $("rNotice").textContent = "";
    try {
      const data = await api(`/orders/${encodeURIComponent(rc.orderId)}/results/${encodeURIComponent(testId)}`);
      if (ui.rc !== rc || rc.testId !== testId) return;
      Object.assign(rc, { data, saved: { ...data.entered } });
      $("rNotice").textContent = !data.parameters.length ? "This test has no parameters yet. Add them in the Test catalogue." : data.canEnter ? "" : "Receive the sample before entering results.";
      $("rHistory").innerHTML = data.history.length ? data.history.map(h => `<div>${esc(new Date(h.at).toLocaleString("en-IN"))} · ${esc(h.changes.length)} value(s)${h.reason ? ` · reason: ${esc(h.reason)}` : ""}</div>`).join("") : "No changes saved yet.";
      draw(); $("rSave").disabled = !data.canEnter || !data.parameters.length;
    } catch (error) { $("rRows").innerHTML = ""; notify(error.message); }
  }
  const patientFor = data => ({ gender: data.patient.gender, ageDays: data.patient.ageDays });
  function draw(keepFocus) {
    const { data } = ui.rc, entered = current(), sheet = buildSheet(data.parameters, entered, patientFor(data));
    const active = keepFocus ? document.activeElement?.dataset?.code : "";
    $("rRows").innerHTML = sheet.rows.map(r => {
      const input = r.calculated ? `<strong data-calc="${esc(r.code)}">${r.value === null ? "—" : esc(r.value)}</strong>${r.note ? `<br><small>${esc(r.note)}</small>` : ""}`
        : r.kind === "choice" ? `<select data-code="${esc(r.code)}" ${data.canEnter ? "" : "disabled"}><option value=""></option>${r.choices.map(c => `<option ${String(entered[r.code]) === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`
        : `<input data-code="${esc(r.code)}" ${r.kind === "number" ? 'inputmode="decimal"' : 'maxlength="200"'} value="${esc(entered[r.code] ?? "")}" ${data.canEnter ? "" : "disabled"} aria-label="${esc(r.name)}" />`;
      return `<tr><td><strong>${esc(r.name)}</strong>${r.calculated ? ' <small>calculated</small>' : ""}</td><td>${input}</td><td>${esc(r.unit)}</td><td>${rangeText(r.range)}</td><td>${flagTag(r)}</td></tr>`;
    }).join("");
    if (active) $("rRows").querySelector(`[data-code="${CSS.escape(active)}"]`)?.focus();
    const changed = Object.keys(ui.rc.saved).some(code => ui.rc.saved[code] !== undefined && ui.rc.saved[code] !== "" && String(entered[code] ?? "") !== String(ui.rc.saved[code]));
    $("rReasonBox").hidden = !changed;
  }
  const current = () => { const out = { ...ui.rc.saved }; for (const el of $("rRows").querySelectorAll("[data-code]")) { if (el.value === "") delete out[el.dataset.code]; else out[el.dataset.code] = el.value; } return out; };
  $("rRows").addEventListener("input", () => { if (ui.rc) draw(true); });
  $("rRows").addEventListener("change", () => { if (ui.rc) draw(true); });
  $("rSave").addEventListener("click", event => {
    const rc = ui.rc; if (!rc) return;
    const entered = current(), values = {};
    for (const p of rc.data.parameters) if (!p.formula) values[p.code] = entered[p.code] ?? "";
    guarded(event.target, async () => {
      const r = await api(`/orders/${encodeURIComponent(rc.orderId)}/results/${encodeURIComponent(rc.testId)}`, { values, reason: $("rReason").value });
      $("rReason").value = "";
      notify(r.unchanged ? "Nothing changed." : r.complete ? "Results saved. All values entered." : "Results saved. Some values are still missing.", true);
      rc.resultsByTest.set(rc.testId, { testId: rc.testId, complete: r.complete === true });
      renderTestButtons(rc.testId); await loadSheet(rc.testId);
    });
  });

  return { load };
}
