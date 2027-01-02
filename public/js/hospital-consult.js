/* The doctor's consultation screen: vital signs, the note, and the prescription for one visit. Opened from the queue.
   Everything is read and written through /api/hospital/:id (the browser holds no clinical data of its own). What is
   shown follows the server's permissions: a nurse can read but the form is locked; a receptionist never reaches it. */
import { VITAL_LIMITS, VITAL_LABEL } from "./hospital-core.js?v=s2p-c861bbe30cf1";
import { printPrescription } from "./hospital-print.js?v=s2p-c861bbe30cf1";

export function initConsult({ $, esc, notify, api, guarded, getState, showTab, hospitalCan }) {
  const ui = { visit: null, consultation: null, prescriptions: [] };
  const may = permission => { const s = getState(); return hospitalCan(s.role, s.hospitalRole, permission); };
  $("cnVitals").innerHTML = Object.keys(VITAL_LIMITS).map(k => `<div><label for="cnV_${k}">${esc(VITAL_LABEL[k])}</label><input id="cnV_${k}" type="number" step="0.1" /></div>`).join("");

  const rxRow = (m = {}) => `<tr>${[["name", 80], ["strength", 30], ["form", 20], ["dose", 40], ["frequency", 30]].map(([k, max]) => `<td><input data-rx="${k}" maxlength="${max}" value="${esc(m[k] || "")}" /></td>`).join("")}<td><input data-rx="durationDays" type="number" min="0" max="365" step="1" value="${esc(m.durationDays || "")}" style="width:70px" /></td><td><input data-rx="quantity" type="number" min="0" max="9999" step="1" value="${esc(m.quantity || "")}" style="width:70px" /></td><td><input data-rx="instruction" maxlength="100" value="${esc(m.instruction || "")}" /></td><td><button class="ph-btn ghost small" type="button" data-rxdel>×</button></td></tr>`;
  const addRow = () => $("rxRows").insertAdjacentHTML("beforeend", rxRow());

  function lock() {
    const write = may("hospital.consult");
    for (const el of $("cnForm").querySelectorAll("textarea,input")) el.disabled = !write;
    $("cnSave").hidden = !write; $("rxForm").hidden = !write && !ui.prescriptions.length;
    for (const el of $("rxForm").querySelectorAll("input,button[type=submit],#rxAdd,[data-rxdel]")) el.hidden = !write;
  }
  function draw() {
    const c = ui.consultation || {}, v = c.vitals || {};
    $("cnComplaints").value = c.complaints || ""; $("cnHistoryText").value = c.history || ""; $("cnExam").value = c.examination || "";
    $("cnDx").value = c.diagnosis || ""; $("cnAdvice").value = c.advice || ""; $("cnFollow").value = c.followUpDate || "";
    for (const k of Object.keys(VITAL_LIMITS)) $(`cnV_${k}`).value = v[k] ?? "";
    $("rxRows").innerHTML = rxRow();
    $("rxList").innerHTML = ui.prescriptions.length ? `<h3>Issued</h3><table class="ph-table"><tbody>${ui.prescriptions.map(p => `<tr><td><b>${esc(p.number)}</b>${p.status === "cancelled" ? ' <span class="ph-tag bad">cancelled</span>' : ""}<br><small>${esc((p.items || []).map(m => m.name).join(", "))}</small></td><td><button class="ph-btn ghost small" type="button" data-print="${esc(p.id)}">Print</button>${p.status !== "cancelled" && may("hospital.consult") ? ` <button class="ph-btn ghost small" type="button" data-cancel="${esc(p.id)}">Cancel</button>` : ""}</td></tr>`).join("")}</tbody></table>` : "";
    lock();
  }
  async function open(visit) {
    try {
      const data = await api(`/visits/${encodeURIComponent(visit.id)}/clinical`);
      ui.visit = data.visit; ui.consultation = data.consultation; ui.prescriptions = data.prescriptions;
      $("cnTitle").textContent = `Consultation — token #${data.visit.token}`;
      $("cnWho").textContent = `${data.visit.patientName} (${data.visit.uhid}) with Dr ${data.visit.doctorName}, ${data.visit.date}`;
      draw(); showTab("consult");
      api(`/patients/${encodeURIComponent(data.visit.patientId)}/clinical`).then(h => {
        const rows = h.history.filter(x => x.visitId !== data.visit.id);
        $("cnHistory").innerHTML = rows.length ? `<b>Earlier visits</b><ul>${rows.map(x => `<li>${esc(x.date)} — Dr ${esc(x.doctorName)}${x.diagnosis ? ` — ${esc(x.diagnosis)}` : ""}${x.prescriptions ? ` (${x.prescriptions} prescription${x.prescriptions > 1 ? "s" : ""})` : ""}</li>`).join("")}</ul>` : "No earlier visits on record.";
      }).catch(() => { $("cnHistory").textContent = ""; });
    } catch (error) { notify(error.message); }
  }
  $("cnClose").addEventListener("click", () => showTab("queue"));
  $("cnForm").addEventListener("submit", event => {
    event.preventDefault();
    const vitals = Object.fromEntries(Object.keys(VITAL_LIMITS).map(k => [k, $(`cnV_${k}`).value]));
    guarded(event.submitter, async () => { await api(`/visits/${encodeURIComponent(ui.visit.id)}/consultation`, { complaints: $("cnComplaints").value, history: $("cnHistoryText").value, examination: $("cnExam").value, diagnosis: $("cnDx").value, advice: $("cnAdvice").value, followUpDate: $("cnFollow").value, vitals }); ui.consultation = (await api(`/visits/${encodeURIComponent(ui.visit.id)}/clinical`)).consultation; notify("Note saved.", true); });
  });
  $("rxAdd").addEventListener("click", addRow);
  $("rxRows").addEventListener("click", event => { const b = event.target.closest("[data-rxdel]"); if (b) b.closest("tr").remove(); });
  $("rxForm").addEventListener("submit", event => {
    event.preventDefault();
    const items = [...$("rxRows").querySelectorAll("tr")].map(tr => Object.fromEntries([...tr.querySelectorAll("[data-rx]")].map(i => [i.dataset.rx, i.value])));
    guarded(event.submitter, async () => { await api(`/visits/${encodeURIComponent(ui.visit.id)}/prescriptions`, { items }); const data = await api(`/visits/${encodeURIComponent(ui.visit.id)}/clinical`); ui.prescriptions = data.prescriptions; draw(); notify("Prescription issued.", true); });
  });
  $("rxList").addEventListener("click", event => {
    const print = event.target.closest("[data-print]"), cancel = event.target.closest("[data-cancel]");
    if (print) {
      const p = ui.prescriptions.find(x => x.id === print.dataset.print), b = getState().business || {};
      if (!printPrescription({ hospital: { name: b.name, address: b.address, phone: b.phone, ...(getState().profile ? { registration: getState().profile.registrationNumber, footer: getState().profile.printFooter } : {}) }, patient: { name: ui.visit.patientName, uhid: ui.visit.uhid }, prescription: p, consultation: ui.consultation })) notify("Allow pop-ups for this site to print.");
    }
    if (cancel) { const reason = prompt("Reason for cancelling this prescription?") || ""; if (reason.length < 3) return; guarded(cancel, async () => { await api(`/prescriptions/${encodeURIComponent(cancel.dataset.cancel)}/cancel`, { reason }); ui.prescriptions = (await api(`/visits/${encodeURIComponent(ui.visit.id)}/clinical`)).prescriptions; draw(); }); }
  });
  return { open };
}
