/* Beds and inpatients: the bed board, admit, transfer, discharge, and the doctor's discharge summary. Everything is read and
   written through /api/hospital/:id; the bed it shows is decided by the server in one transaction, so two people cannot take
   the same bed. Nothing here calculates a bill or interprets clinical text. */
import { DISCHARGE_TYPES, ADMISSION_TYPES } from "./hospital-core.js?v=s2p-a1c8a71fb500";

export function initIpd({ $, esc, notify, api, guarded, getState, hospitalCan }) {
  const ui = { board: null, admissions: [], picked: null };
  const may = permission => { const s = getState(); return hospitalCan(s.role, s.hospitalRole, permission); };
  const TONE = { available: "ok", occupied: "bad", cleaning: "warn", blocked: "" };

  function drawBoard() {
    const b = ui.board; if (!b) return;
    const t = b.totals;
    $("ipKpis").innerHTML = [["Beds", t.total], ["Occupied", t.occupied], ["Available", t.available], ["Cleaning", t.cleaning], ["Blocked", t.blocked], ["Occupancy", `${t.occupancyPercent}%`]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
    const canSet = may("hospital.admit");
    $("ipBoard").innerHTML = b.wards.map(w => `<div class="ph-card"><h3>${esc(w.ward.name)}${w.ward.active === false ? " (not in service)" : ""} <small class="ph-muted">${esc(w.counts.occupied)}/${esc(w.counts.usable)} occupied · ${esc(w.counts.occupancyPercent)}%</small></h3>
      <div class="ph-scroll"><table class="ph-table"><tbody>${w.beds.map(x => `<tr><td><b>${esc(x.bedNo)}</b></td><td><span class="ph-tag ${TONE[x.status] || ""}">${esc(x.status)}</span>${x.active === false ? " (out of service)" : ""}</td>
        <td>${x.status === "occupied" ? `${esc(x.patientName)} <small>${esc(x.uhid)}</small>` : x.status === "blocked" && x.blockedReason ? `<small>${esc(x.blockedReason)}</small>` : ""}</td>
        <td>${canSet && x.status !== "occupied" ? ["available", "cleaning", "blocked"].filter(s => s !== x.status).map(s => `<button class="ph-btn ghost small" type="button" data-bed="${esc(x.id)}" data-set="${s}">${s === "blocked" ? "Block" : s === "cleaning" ? "Needs cleaning" : "Mark available"}</button>`).join(" ") : ""}</td></tr>`).join("") || '<tr><td class="ph-muted">No beds yet.</td></tr>'}</tbody></table></div></div>`).join("") || '<p class="ph-muted">No wards yet. Add a ward and its beds below.</p>';
    const freeBeds = b.wards.flatMap(w => w.beds.filter(x => x.status === "available" && x.active !== false && w.ward.active !== false).map(x => ({ id: x.id, label: `${w.ward.name} — ${x.bedNo}` })));
    const options = freeBeds.map(x => `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join("") || '<option value="">No bed is free</option>';
    $("adBed").innerHTML = options; $("trBed").innerHTML = options;
    $("bdWard").innerHTML = b.wards.map(w => `<option value="${esc(w.ward.id)}">${esc(w.ward.name)}</option>`).join("");
  }
  function drawAdmissions() {
    const canDoc = may("hospital.consult") || may("hospital.clinical");
    $("ipRows").innerHTML = ui.admissions.map(a => `<tr><td><b>${esc(a.bedNo)}</b></td><td>${esc(a.patientName)}<br><small>${esc(a.uhid)} · ${esc(a.admissionNo)}</small></td><td>Dr ${esc(a.doctorName)}</td><td>${esc(a.admittedDay)}<br><small>Day ${esc(a.days)}</small></td>
      <td>${may("hospital.admit") ? `<button class="ph-btn ghost small" type="button" data-tr="${esc(a.id)}">Transfer</button> <button class="ph-btn ghost small" type="button" data-dc="${esc(a.id)}">Discharge</button>` : ""}${canDoc ? ` <button class="ph-btn ghost small" type="button" data-sm="${esc(a.id)}">Summary</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No inpatients right now.</td></tr>';
    $("adDoctor").innerHTML = getState().doctors.filter(d => d.active !== false).map(d => `<option value="${esc(d.id)}">Dr ${esc(d.name)}${d.speciality ? ` — ${esc(d.speciality)}` : ""}</option>`).join("");
  }
  async function load() {
    try { ui.board = await api("/beds/board"); ui.admissions = (await api("/admissions")).admissions; drawBoard(); drawAdmissions(); }
    catch (error) { notify(`Could not load beds: ${error.message}`); }
  }
  function applyAccess() {
    $("adForm").hidden = !may("hospital.admit"); $("bdCard").hidden = !may("hospital.beds");
  }
  $("adType").innerHTML = ADMISSION_TYPES.map(t => `<option value="${t}">${t}</option>`).join("");
  $("dcType").innerHTML = DISCHARGE_TYPES.map(t => `<option value="${t.value}">${esc(t.label)}</option>`).join("");

  // Find the patient by search, as everywhere else: the browser never holds the patient list.
  let timer = 0;
  $("adFind").addEventListener("input", () => {
    clearTimeout(timer); const q = $("adFind").value.trim();
    timer = setTimeout(async () => {
      if (q.length < 2) { $("adPick").innerHTML = ""; return; }
      try { const r = await api(`/patients?q=${encodeURIComponent(q)}`); $("adPick").innerHTML = r.patients.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.uhid)})</option>`).join("") || '<option value="">No match</option>'; } catch (error) { notify(error.message); }
    }, 300);
  });
  $("adForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => {
      await api("/admissions", { patientId: $("adPick").value, bedId: $("adBed").value, doctorId: $("adDoctor").value, admissionType: $("adType").value, attendantName: $("adAtt").value, attendantPhone: $("adAttPhone").value, attendantRelation: $("adAttRel").value, schemeName: $("adScheme").value });
      $("adForm").reset(); $("adPick").innerHTML = ""; notify("Patient admitted."); await load();
    });
  });
  $("ipBoard").addEventListener("click", event => {
    const b = event.target.closest("[data-set]"); if (!b) return;
    let reason = ""; if (b.dataset.set === "blocked") { reason = prompt("Why is this bed being blocked?") || ""; if (reason.length < 3) return; }
    guarded(b, async () => { await api(`/beds/${encodeURIComponent(b.dataset.bed)}/status`, { status: b.dataset.set, reason }); await load(); });
  });
  $("ipRows").addEventListener("click", event => {
    const tr = event.target.closest("[data-tr]"), dc = event.target.closest("[data-dc]"), sm = event.target.closest("[data-sm]");
    if (tr) { ui.picked = tr.dataset.tr; $("trCard").hidden = false; $("dcCard").hidden = true; $("trCard").scrollIntoView?.(); }
    if (dc) { ui.picked = dc.dataset.dc; $("dcCard").hidden = false; $("trCard").hidden = true; $("dcCard").scrollIntoView?.(); }
    if (sm) openSummary(sm.dataset.sm);
  });
  $("trForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api(`/admissions/${encodeURIComponent(ui.picked)}/transfer`, { toBedId: $("trBed").value, reason: $("trReason").value }); $("trCard").hidden = true; $("trReason").value = ""; notify("Patient moved."); await load(); }); });
  $("dcForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api(`/admissions/${encodeURIComponent(ui.picked)}/discharge`, { dischargeType: $("dcType").value, note: $("dcNote").value }); $("dcCard").hidden = true; $("dcNote").value = ""; notify("Bed released for cleaning."); await load(); }); });
  $("trCancel").addEventListener("click", () => { $("trCard").hidden = true; });
  $("dcCancel").addEventListener("click", () => { $("dcCard").hidden = true; });

  async function openSummary(id) {
    try {
      const d = await api(`/admissions/${encodeURIComponent(id)}/clinical`), s = d.summary || {};
      ui.picked = id; $("smCard").hidden = false; $("smWho").textContent = `${d.admission.patientName} (${d.admission.uhid}), ${d.admission.admissionNo}`;
      for (const [k, el] of [["finalDiagnosis", "smDx"], ["course", "smCourse"], ["treatment", "smTreat"], ["conditionAtDischarge", "smCond"], ["advice", "smAdvice"], ["followUpDate", "smFollow"]]) $(el).value = s[k] || "";
      const write = may("hospital.consult"); for (const el of $("smForm").querySelectorAll("textarea,input")) el.disabled = !write; $("smSave").hidden = !write;
    } catch (error) { notify(error.message); }
  }
  $("smForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => { await api(`/admissions/${encodeURIComponent(ui.picked)}/discharge-summary`, { finalDiagnosis: $("smDx").value, course: $("smCourse").value, treatment: $("smTreat").value, conditionAtDischarge: $("smCond").value, advice: $("smAdvice").value, followUpDate: $("smFollow").value }); notify("Discharge summary saved."); });
  });
  $("smClose").addEventListener("click", () => { $("smCard").hidden = true; });

  // Ward, room and bed set-up for those allowed (hospital.beds).
  $("wdForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api("/wards", { name: $("wdName").value, gender: $("wdGender").value, bedChargePerDay: $("wdRate").value }); $("wdForm").reset(); await load(); }); });
  $("bdForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api("/beds", { wardId: $("bdWard").value, bedNo: $("bdNo").value, bedChargePerDay: $("bdRate").value }); $("bdNo").value = ""; await load(); }); });
  return { load, applyAccess };
}
