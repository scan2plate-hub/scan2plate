/* Laboratory and imaging orders: the worklist, the result the technician or doctor types, and the print. Results are shown exactly
   as typed: nothing is flagged, compared with a range or interpreted. What a role may do is decided by the server. */
import { printInvestigation } from "./hospital-print.js?v=s2p-c861bbe30cf1";

export function initTests({ $, esc, notify, api, guarded, getState, hospitalCan }) {
  const ui = { list: [], open: null };
  const may = p => { const s = getState(); return hospitalCan(s.role, s.hospitalRole, p); };
  const LABEL = { ordered: "Waiting", in_progress: "In progress", reported: "Reported", cancelled: "Cancelled" };
  const line = (r = {}) => `<tr><td><input data-k="parameter" maxlength="80" value="${esc(r.parameter || "")}" /></td><td><input data-k="value" maxlength="80" value="${esc(r.value || "")}" /></td><td><input data-k="unit" maxlength="20" value="${esc(r.unit || "")}" /></td><td><input data-k="referenceRange" maxlength="60" value="${esc(r.referenceRange || "")}" /></td><td><button class="ph-btn ghost small" type="button" data-del>×</button></td></tr>`;

  async function load() {
    try {
      ui.list = (await api(`/investigations?status=${$("tsStatus").value}&department=${$("tsDept").value}`)).investigations;
      $("tsRows").innerHTML = ui.list.map(o => `<tr><td><b>${esc(o.number)}</b>${o.priority === "urgent" ? ' <span class="ph-tag bad">urgent</span>' : ""}<br><small>${esc(o.department === "radiology" ? "Imaging" : "Laboratory")}${o.external ? ` · sent to ${esc(o.externalLab)}` : ""}</small></td><td>${esc(o.testName)}</td><td>${esc(o.patientName)}<br><small>${esc(o.uhid)}${o.admissionNo ? ` · ${esc(o.admissionNo)}` : ""}</small></td><td>${esc(o.orderedDay)}${o.doctorName ? `<br><small>Dr ${esc(o.doctorName)}</small>` : ""}</td><td><button class="ph-btn ghost small" type="button" data-open="${esc(o.id)}">Open</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">Nothing here.</td></tr>';
    } catch (error) { notify(`Could not load orders: ${error.message}`); }
  }
  async function open(id) {
    try {
      const o = (await api(`/investigations/${encodeURIComponent(id)}`)).investigation; ui.open = o; $("tsCard").hidden = false;
      $("tsTitle").textContent = `${o.number} — ${o.testName}${o.priority === "urgent" ? " (urgent)" : ""}`; $("tsWho").textContent = `${o.patientName} (${o.uhid})${o.doctorName ? `, ordered by Dr ${o.doctorName}` : ""}, status: ${LABEL[o.status]}${o.external ? `, sent to ${o.externalLab}` : ""}`;
      $("tsNote").textContent = o.clinicalNote ? `Clinical note: ${o.clinicalNote}` : "";
      const rad = o.department === "radiology", r = o.result || {};
      $("tsLab").hidden = rad; $("tsRad").hidden = !rad; $("tsRes").innerHTML = (r.rows?.length ? r.rows : [{}, {}, {}]).map(line).join("");
      $("tsFind").value = r.findings || ""; $("tsImpr").value = r.impression || ""; $("tsRemark").value = r.note || ""; $("tsReason").value = ""; $("tsReasonBox").hidden = o.status !== "reported";
      const write = may("hospital.investigate") || may("hospital.consult"), live = ["ordered", "in_progress", "reported"].includes(o.status);
      for (const el of $("tsForm").querySelectorAll("input,textarea")) el.disabled = !write || !live; $("tsSave").hidden = !write || !live; $("tsAdd").hidden = !write || !live || rad;
      $("tsStart").hidden = !(o.status === "ordered" && (may("hospital.investigate") || may("hospital.nursing"))); $("tsSend").hidden = !(["ordered", "in_progress"].includes(o.status) && !o.external && write);
      $("tsCancel").hidden = !(["ordered", "in_progress"].includes(o.status) && (may("hospital.consult") || may("hospital.void"))); $("tsPrint").hidden = o.status !== "reported";
    } catch (error) { notify(error.message); }
  }
  $("tsStatus").addEventListener("change", load); $("tsDept").addEventListener("change", load);
  $("tsRows").addEventListener("click", e => { const b = e.target.closest("[data-open]"); if (b) open(b.dataset.open); });
  $("tsAdd").addEventListener("click", () => $("tsRes").insertAdjacentHTML("beforeend", line()));
  $("tsRes").addEventListener("click", e => { if (e.target.closest("[data-del]")) e.target.closest("tr").remove(); });
  $("tsClose").addEventListener("click", () => { $("tsCard").hidden = true; });
  $("tsForm").addEventListener("submit", e => {
    e.preventDefault();
    const rows = [...$("tsRes").querySelectorAll("tr")].map(tr => Object.fromEntries([...tr.querySelectorAll("[data-k]")].map(i => [i.dataset.k, i.value])));
    guarded(e.submitter, async () => { await api(`/investigations/${encodeURIComponent(ui.open.id)}/result`, { rows, findings: $("tsFind").value, impression: $("tsImpr").value, note: $("tsRemark").value, reason: $("tsReason").value }); notify("Result saved."); await load(); await open(ui.open.id); });
  });
  $("tsStart").addEventListener("click", e => guarded(e.currentTarget, async () => { await api(`/investigations/${encodeURIComponent(ui.open.id)}/start`, {}); await load(); await open(ui.open.id); }));
  $("tsSend").addEventListener("click", e => {
    const labName = prompt("Name of the outside laboratory?") || ""; if (labName.length < 2) return;
    if (!confirm(`Has the patient (or guardian) agreed to the sample and the details needed for this test being shared with ${labName}?`)) return;
    guarded(e.currentTarget, async () => { await api(`/investigations/${encodeURIComponent(ui.open.id)}/send-out`, { labName, consent: true }); await load(); await open(ui.open.id); });
  });
  $("tsCancel").addEventListener("click", e => { const reason = prompt("Why is this order being cancelled? The charge is reversed and the reason kept.") || ""; if (reason.length < 3) return; guarded(e.currentTarget, async () => { await api(`/investigations/${encodeURIComponent(ui.open.id)}/cancel`, { reason }); $("tsCard").hidden = true; await load(); }); });
  $("tsPrint").addEventListener("click", () => { const b = getState().business || {}; if (!printInvestigation({ hospital: { name: b.name, address: b.address, registration: getState().profile?.registrationNumber, footer: getState().profile?.printFooter }, investigation: ui.open })) notify("Allow pop-ups to print."); });

  /* ordering, from an inpatient's row */
  let catalogue = [], target = null;
  async function startOrder(admission) {
    try { if (!catalogue.length) catalogue = (await api("/investigations/catalogue")).tests; } catch (error) { return notify(error.message); }
    target = admission; $("otCard").hidden = false; $("otWho").textContent = `${admission.patientName} (${admission.uhid}), bed ${admission.bedNo}`;
    $("otTest").innerHTML = catalogue.map(t => `<option value="${esc(t.id)}">${esc(t.name)} (${t.department === "radiology" ? "imaging" : "lab"})</option>`).join("") || '<option value="">No tests in the price list yet</option>';
    $("otCard").scrollIntoView?.();
  }
  $("otCancel").addEventListener("click", () => { $("otCard").hidden = true; });
  $("otCard").addEventListener("submit", e => { e.preventDefault(); guarded(e.submitter, async () => { const r = await api(`/admissions/${encodeURIComponent(target.id)}/investigations`, { tariffId: $("otTest").value, priority: $("otPri").value, clinicalNote: $("otNote").value }); $("otCard").hidden = true; $("otNote").value = ""; notify(`Ordered (${r.number}).`); }); });
  return { load, startOrder };
}
