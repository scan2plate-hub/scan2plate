/* Laboratory bench: the day's samples (collect, receive, process, complete, reject, recollect), barcode labels, and result entry.
   The rules (sample states, formulas, ranges, flags, barcode) live in lab-results-core.js, shared with the server, which
   recomputes and enforces everything: what this screen shows while typing is only a preview of the server's numbers. */
import { buildSheet, FLAG_LABEL, nextSampleStatus, code39Svg, code39Valid } from "./lab-results-core.js?v=s2p-47b788e24152";

const STEP = { pending: "Collected", collected: "Received", received: "Start processing", processing: "Complete" };
const TO = { pending: "collected", collected: "received", received: "processing", processing: "completed" };
const TAG = { pending: "warn", collected: "", received: "", processing: "", completed: "ok", rejected: "bad" };
const LABEL = { pending: "Waiting", collected: "Collected", received: "Received", processing: "Processing", completed: "Completed", rejected: "Rejected" };

export function initBench({ $, esc, notify, api, guarded, todayIST, canEnter, canVerify, canApprove, culture }) {
  const ui = { samples: [], orders: new Map(), timer: null, rc: null, seq: 0, signatories: null };
  const STATE_TAG = { entered: "", verified: "ok", approved: "ok" };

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
      if (await culture.isCulture(testId)) {
        const d = await culture.show(rc, testId); if (ui.rc !== rc || rc.testId !== testId) return;
        Object.assign(rc, { isCulture: true, data: { parameters: [], entered: {}, remarks: "", history: d.history, status: d.status, complete: d.complete, canEnter: d.canEnter, verifiedAt: d.verifiedAt, approvedAt: d.approvedAt }, saved: {}, amending: false });
        $("rRows").closest(".ph-scroll").hidden = true; $("rRemarkBox").hidden = true; $("rReason").value = "";
        $("rNotice").textContent = d.canEnter ? "" : d.status ? "" : "Receive the sample before entering results.";
        $("rHistory").innerHTML = d.history.length ? d.history.map(h => `<div>${esc(new Date(h.at).toLocaleString("en-IN"))} · ${esc(h.action || "")}${h.reason ? ` · ${esc(h.reason)}` : ""}</div>`).join("") : "No changes yet.";
        $("rReasonBox").hidden = !(d.complete && d.canEnter); updateControls(); return;
      }
      culture.hide(); rc.isCulture = false; $("rRows").closest(".ph-scroll").hidden = false; $("rRemarkBox").hidden = false;
      const data = await api(`/orders/${encodeURIComponent(rc.orderId)}/results/${encodeURIComponent(testId)}`);
      if (ui.rc !== rc || rc.testId !== testId) return;
      Object.assign(rc, { data, saved: { ...data.entered }, amending: false });
      $("rRemarks").value = data.remarks || ""; $("rReason").value = "";
      $("rNotice").textContent = !data.parameters.length ? "This test has no parameters yet. Add them in the Test catalogue." : data.canEnter ? "" : "Receive the sample before entering results.";
      $("rHistory").innerHTML = data.history.length ? data.history.map(h => `<div>${esc(new Date(h.at).toLocaleString("en-IN"))} · ${h.action ? esc(h.action) : `${esc((h.changes || []).length)} value(s)${h.amended ? " amended" : ""}`}${h.reason ? ` · reason: ${esc(h.reason)}` : ""}</div>`).join("") : "No changes saved yet.";
      draw(); updateControls();
    } catch (error) { $("rRows").innerHTML = ""; notify(error.message); }
  }
  const patientFor = data => ({ gender: data.patient.gender, ageDays: data.patient.ageDays });
  function draw(keepFocus) {
    const { data } = ui.rc, entered = current(), sheet = buildSheet(data.parameters, entered, patientFor(data)), editable = data.canEnter || ui.rc.amending;
    const active = keepFocus ? document.activeElement?.dataset?.code : "";
    $("rRows").innerHTML = sheet.rows.map(r => {
      const input = r.calculated ? `<strong data-calc="${esc(r.code)}">${r.value === null ? "—" : esc(r.value)}</strong>${r.note ? `<br><small>${esc(r.note)}</small>` : ""}`
        : r.kind === "choice" ? `<select data-code="${esc(r.code)}" ${editable ? "" : "disabled"}><option value=""></option>${r.choices.map(c => `<option ${String(entered[r.code]) === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`
        : `<input data-code="${esc(r.code)}" ${r.kind === "number" ? 'inputmode="decimal"' : 'maxlength="200"'} value="${esc(entered[r.code] ?? "")}" ${editable ? "" : "disabled"} aria-label="${esc(r.name)}" />`;
      return `<tr><td><strong>${esc(r.name)}</strong>${r.calculated ? ` <small class="lab-calc" title="${esc(r.formula ? `Calculated by the system, not typed: ${r.formula}${r.formulaId ? ` (${r.formulaId} v${r.formulaVersion})` : ""}` : "Calculated by the system, not typed")}">calculated ƒ</small>` : ""}</td><td>${input}</td><td>${esc(r.unit)}</td><td>${rangeText(r.range)}</td><td>${flagTag(r)}</td></tr>`;
    }).join("");
    if (active) $("rRows").querySelector(`[data-code="${CSS.escape(active)}"]`)?.focus();
    const changed = Object.keys(ui.rc.saved).some(code => ui.rc.saved[code] !== undefined && ui.rc.saved[code] !== "" && String(entered[code] ?? "") !== String(ui.rc.saved[code]));
    const remarksChanged = !!data.remarks && $("rRemarks").value !== data.remarks;
    $("rReasonBox").hidden = !(changed || remarksChanged || ui.rc.amending);
  }
  const current = () => { const out = { ...ui.rc.saved }; for (const el of $("rRows").querySelectorAll("[data-code]")) { if (el.value === "") delete out[el.dataset.code]; else out[el.dataset.code] = el.value; } return out; };
  $("rRemarks").addEventListener("input", () => { if (ui.rc) draw(true); });
  $("rRows").addEventListener("input", () => { if (ui.rc) draw(true); });
  $("rRows").addEventListener("change", () => { if (ui.rc) draw(true); });
  $("rSave").addEventListener("click", event => {
    const rc = ui.rc; if (!rc) return;
    if (rc.isCulture) return guarded(event.target, async () => {
      const r = await api(`/orders/${encodeURIComponent(rc.orderId)}/culture/${encodeURIComponent(rc.testId)}${rc.amending ? "/amend" : ""}`, { culture: culture.entry(), reason: $("rReason").value });
      $("rReason").value = ""; notify(r.unchanged ? "Nothing changed." : r.complete ? "Culture result saved." : `Saved. Not complete yet: ${r.problem || "check the result"}`, true);
      if (r.overrides?.length) notify(`${r.overrides.length} result(s) differ from your breakpoint and are marked "changed".`);
      rc.resultsByTest.set(rc.testId, { testId: rc.testId, complete: r.complete === true, status: "entered" }); renderTestButtons(rc.testId); await loadSheet(rc.testId);
    });
    const entered = current(), values = {};
    for (const p of rc.data.parameters) if (!p.formula) values[p.code] = entered[p.code] ?? "";
    guarded(event.target, async () => {
      const r = await api(`/orders/${encodeURIComponent(rc.orderId)}/results/${encodeURIComponent(rc.testId)}${rc.amending ? "/amend" : ""}`, { values, remarks: $("rRemarks").value, reason: $("rReason").value });
      $("rReason").value = "";
      notify(r.unchanged ? "Nothing changed." : r.complete ? "Results saved. All values entered." : "Results saved. Some values are still missing.", true);
      rc.resultsByTest.set(rc.testId, { testId: rc.testId, complete: r.complete === true, status: "entered" });
      renderTestButtons(rc.testId); await loadSheet(rc.testId);
    });
  });

  /* ---------- review, amendment and reports ---------- */
  function updateControls() {
    const rc = ui.rc, d = rc.data, status = d.status || "";
    $("rStatus").innerHTML = status ? `Status: <span class="ph-tag ${STATE_TAG[status] || ""}">${esc(status)}</span>${d.verifiedAt && status !== "entered" ? ` · verified ${esc(new Date(d.verifiedAt).toLocaleString("en-IN"))}` : ""}${d.approvedAt ? ` · approved ${esc(new Date(d.approvedAt).toLocaleString("en-IN"))}` : ""}${d.revision ? ` · revision ${esc(d.revision)}` : ""}` : "Nothing saved yet.";
    $("rRemarks").disabled = !(d.canEnter || rc.amending);
    $("rSave").hidden = !(d.canEnter || rc.amending); $("rSave").disabled = !d.parameters.length && !rc.isCulture; culture.setEditable(!!(d.canEnter || rc.amending));
    $("rSave").textContent = rc.amending ? "Save amendment" : "Save results";
    $("rVerify").hidden = !(canVerify() && status === "entered" && d.complete);
    $("rApprove").hidden = !(canApprove() && status === "verified");
    $("rAmend").hidden = !(canApprove() && !!status && !d.canEnter && !rc.amending);   // locked or past the entry stage: an approver amends, with a reason
    $("rIssue").hidden = !canApprove();
    if (canApprove()) loadReports();
  }
  async function loadReports() {
    const rc = ui.rc; if (!rc) return;
    try {
      if (!ui.signatories) { const { settings } = await api("/settings/report"); ui.signatories = settings.signatories || []; }
      $("rSig").innerHTML = ui.signatories.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("") || '<option value="">No signatory yet (see Report design)</option>';
      const { reports } = await api(`/orders/${encodeURIComponent(rc.orderId)}/reports`);
      $("rReports").innerHTML = reports.length ? reports.map(r => `<div><a href="./lab-report.html?o=${encodeURIComponent(rc.orderId)}&n=${esc(r.revision)}" target="_blank" rel="noopener">${esc(r.reportNo)}${r.revision > 1 ? `-R${esc(r.revision - 1)}` : ""}</a> · issued ${esc(r.issuedOn)}${r.current ? "" : " · replaced"}</div>`).join("") : '<p class="ph-muted">No report issued yet.</p>';
    } catch (error) { $("rReports").textContent = error.message; }
  }
  const review = (button, verb, done) => guarded(button, async () => {
    const rc = ui.rc; await api(`/orders/${encodeURIComponent(rc.orderId)}/results/${encodeURIComponent(rc.testId)}/${verb}`, {});
    notify(done, true); rc.resultsByTest.set(rc.testId, { ...(rc.resultsByTest.get(rc.testId) || { testId: rc.testId, complete: true }), status: verb === "verify" ? "verified" : "approved" });
    renderTestButtons(rc.testId); await loadSheet(rc.testId);
  });
  $("rVerify").addEventListener("click", event => review(event.target, "verify", "Result verified."));
  $("rApprove").addEventListener("click", event => review(event.target, "approve", "Result approved. It is now locked."));
  $("rAmend").addEventListener("click", () => { ui.rc.amending = true; if (!ui.rc.isCulture) draw(); else $("rReasonBox").hidden = false; updateControls(); $("rReason").focus(); });
  $("rIssueBtn").addEventListener("click", event => {
    const rc = ui.rc; if (!rc) return;
    guarded(event.target, async () => {
      const r = await api(`/orders/${encodeURIComponent(rc.orderId)}/report`, { signatoryId: $("rSig").value });
      notify(`Report ${r.reportNo}${r.revision > 1 ? ` revision ${r.revision}` : ""} issued.`, true);
      await loadReports(); window.open(`./lab-report.html?o=${encodeURIComponent(rc.orderId)}&n=${r.revision}`, "_blank", "noopener");
    });
  });

  return { load };
}
