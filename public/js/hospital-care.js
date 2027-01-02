/* Emergency board, operation theatre and the nursing observation chart. All values are typed by staff and shown as entered;
   nothing is scored, flagged or decided here. What a role may do is decided by the server; buttons only follow it. */
export function initCare({ $, esc, notify, api, guarded, getState, hospitalCan, todayIST }) {
  const may = p => { const s = getState(); return hospitalCan(s.role, s.hospitalRole, p); };
  const num = id => $(id).value.trim();

  /* ---- emergency ---- */
  const ER = { 1: "Immediate", 2: "Very urgent", 3: "Urgent", 4: "Standard", 5: "Non-urgent" }, OUTCOMES = { admitted: "Admitted", discharged: "Discharged", referred: "Referred", lama: "Left against advice", expired: "Expired" };
  async function loadEr() {
    try {
      const closed = $("erClosed").checked, rows = (await api(`/emergency${closed ? "?closed=1" : ""}`)).cases;
      $("erRows").innerHTML = rows.map(c => `<tr><td><span class="ph-tag ${c.triage && c.triage <= 2 ? "bad" : ""}">${c.triage ? `${c.triage} ${esc(ER[c.triage])}` : "Not triaged"}</span></td><td><b>${esc(c.number)}</b>${c.isMedicoLegal ? ' <span class="ph-tag bad">MLC</span>' : ""}<br><small>${esc(c.status.replace("_", " "))}${c.status !== "waiting" && c.status !== "in_treatment" ? ` · ${esc(OUTCOMES[c.status] || "")}` : ""}</small></td><td>${esc(c.name)}<br><small>${esc([c.age, c.gender, c.uhid].filter(Boolean).join(" · "))}</small></td><td>${esc(c.complaint)}<br><small>${esc(c.arrivalMode.replace("_", " "))}${c.broughtBy ? ` · ${esc(c.broughtBy)}` : ""}</small></td><td>${esc(c.arrivedTime)}</td><td>${closed ? "" : [
        may("hospital.nursing") || may("hospital.consult") ? `<select data-tri="${esc(c.id)}" aria-label="Triage level"><option value="">Triage…</option>${[1, 2, 3, 4, 5].map(n => `<option value="${n}">${n} ${ER[n]}</option>`).join("")}</select>` : "",
        c.status === "waiting" && (may("hospital.nursing") || may("hospital.consult")) ? `<button class="ph-btn ghost small" type="button" data-start="${esc(c.id)}">Start treatment</button>` : "",
        may("hospital.consult") ? `<button class="ph-btn ghost small" type="button" data-end="${esc(c.id)}">Close…</button>` : ""].join(" ")}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No cases.</td></tr>';
    } catch (error) { notify(`Could not load the emergency board: ${error.message}`); }
  }
  $("erClosed").addEventListener("change", loadEr);
  $("erNew").addEventListener("click", () => { $("erForm").hidden = false; });
  $("erCancelNew").addEventListener("click", () => { $("erForm").hidden = true; });
  $("erForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => {
      let patientId = "";
      if (num("erUhid")) { const hit = (await api(`/patients?q=${encodeURIComponent(num("erUhid"))}`)).patients.find(p => String(p.uhid).toUpperCase() === num("erUhid").toUpperCase()); if (!hit) throw new Error("No registered patient has that UHID."); patientId = hit.id; }
      const r = await api("/emergency", { name: num("erName"), patientId, age: num("erAge"), gender: $("erGender").value, complaint: num("erComplaint"), arrivalMode: $("erMode").value, triage: $("erTriage").value, broughtBy: num("erBy"), isMedicoLegal: $("erMlc").checked });
      $("erForm").reset(); $("erForm").hidden = true; notify(`Registered (${r.number}).`); await loadEr();
    });
  });
  $("erRows").addEventListener("change", event => { const sel = event.target.closest("[data-tri]"); if (sel && sel.value) guarded(sel, async () => { await api(`/emergency/${encodeURIComponent(sel.dataset.tri)}/triage`, { triage: sel.value }); await loadEr(); }); });
  $("erRows").addEventListener("click", event => {
    const st = event.target.closest("[data-start]"), en = event.target.closest("[data-end]");
    if (st) guarded(st, async () => { await api(`/emergency/${encodeURIComponent(st.dataset.start)}/start`, {}); await loadEr(); });
    if (en) {
      const status = (prompt("How did the visit end? Type: admitted, discharged, referred, lama or expired") || "").trim().toLowerCase(); if (!status) return;
      let admissionId = "", note = "";
      if (status === "admitted") admissionId = (prompt("Enter the admission number's record id shown in Beds & IPD (admit the patient first).") || "").trim();
      if (["lama", "referred", "expired"].includes(status)) note = prompt("Short note for this outcome:") || "";
      guarded(en, async () => { await api(`/emergency/${encodeURIComponent(en.dataset.end)}/close`, { status, admissionId, note }); await loadEr(); });
    }
  });

  /* ---- theatre ---- */
  const ui = { open: null };
  async function loadOt() {
    try {
      const day = $("thDay").value || todayIST(); $("thDay").value = day;
      const rows = (await api(`/ot?day=${encodeURIComponent(day)}`)).bookings;
      $("thRows").innerHTML = rows.map(b => `<tr><td>${esc(b.time || "—")}</td><td>${esc(b.theatre)}</td><td>${esc(b.procedure)}<br><small>${esc(b.number)}</small></td><td>${esc(b.patientName)}<br><small>${esc(b.uhid)} · ${esc(b.admissionNo)}</small></td><td>Dr ${esc(b.doctorName)}</td><td>${esc(b.status.replace("_", " "))}</td><td><button class="ph-btn ghost small" type="button" data-th="${esc(b.id)}">Open</button></td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No bookings for this day.</td></tr>';
    } catch (error) { notify(`Could not load the theatre list: ${error.message}`); }
  }
  $("thDay").addEventListener("change", loadOt);
  $("thNew").addEventListener("click", async () => {
    try {
      const adm = (await api("/admissions?status=admitted")).admissions;
      $("thAdm").innerHTML = adm.map(a => `<option value="${esc(a.id)}">${esc(a.patientName)} (${esc(a.uhid)}) · bed ${esc(a.bedNo)}</option>`).join("") || '<option value="">No admitted patients</option>';
      $("thSurgeon").innerHTML = '<option value="">Consultant of the admission</option>' + getState().doctors.filter(d => d.active !== false).map(d => `<option value="${esc(d.id)}">Dr ${esc(d.name)}</option>`).join("");
      $("thDate").value = $("thDay").value || todayIST(); $("thForm").hidden = false;
    } catch (error) { notify(error.message); }
  });
  $("thCancelNew").addEventListener("click", () => { $("thForm").hidden = true; });
  $("thForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => {
      const r = await api("/ot", { admissionId: $("thAdm").value, procedure: num("thProc"), theatre: num("thTheatre"), day: $("thDate").value, time: $("thTime").value, doctorId: $("thSurgeon").value, anaesthesia: num("thAn"), teamNote: num("thTeam") });
      const day = $("thDate").value; $("thForm").reset(); $("thForm").hidden = true; notify(`Booked (${r.number}).`); $("thDay").value = day; await loadOt();
    });
  });
  async function openOt(id) {
    try {
      const b = (await api(`/ot/${encodeURIComponent(id)}`)).booking, r = b.record || {}; ui.open = b; $("thCard").hidden = false;
      $("thTitle").textContent = `${b.number} — ${b.procedure}`; $("thWho").textContent = `${b.patientName} (${b.uhid}), ${b.theatre}, ${b.day}${b.time ? ` ${b.time}` : ""}, Dr ${b.doctorName}${b.anaesthesia ? `, anaesthesia: ${b.anaesthesia}` : ""}${b.teamNote ? `. ${b.teamNote}` : ""}. Status: ${b.status.replace("_", " ")}${b.cancelReason ? ` (${b.cancelReason})` : ""}`;
      $("thPre").value = r.preOpNote || ""; $("thOpn").value = r.operativeNote || ""; $("thPost").value = r.postOpNote || ""; $("thConsent").checked = r.consentTaken === true;
      const doc = may("hospital.consult"), live = ["in_progress", "completed"].includes(b.status);
      for (const el of $("thRec").querySelectorAll("textarea,input")) el.disabled = !doc || !live; $("thSave").hidden = !doc || !live; for (const el of $("thRec").querySelectorAll(".ph-grid,.ph-check")) el.style.display = b.notesWithheld ? "none" : ""; if (b.notesWithheld) $("thWho").textContent += ". The surgeon's notes are shown to clinical staff only.";
      $("thStart").hidden = b.status !== "scheduled"; $("thDone").hidden = b.status !== "in_progress"; $("thCancel").hidden = b.status !== "scheduled";
    } catch (error) { notify(error.message); }
  }
  $("thRows").addEventListener("click", event => { const b = event.target.closest("[data-th]"); if (b) openOt(b.dataset.th); });
  $("thClose").addEventListener("click", () => { $("thCard").hidden = true; });
  const otStatus = (status, reason) => guarded(null, async () => { await api(`/ot/${encodeURIComponent(ui.open.id)}/status`, { status, reason }); await loadOt(); await openOt(ui.open.id); });
  $("thStart").addEventListener("click", () => otStatus("in_progress")); $("thDone").addEventListener("click", () => otStatus("completed"));
  $("thCancel").addEventListener("click", () => { const reason = prompt("Why is this booking being cancelled?") || ""; if (reason.length >= 3) otStatus("cancelled", reason); });
  $("thRec").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api(`/ot/${encodeURIComponent(ui.open.id)}/record`, { preOpNote: $("thPre").value, operativeNote: $("thOpn").value, postOpNote: $("thPost").value, consentTaken: $("thConsent").checked }); notify("Notes saved."); }); });

  /* ---- observation chart, opened from an inpatient's row ---- */
  let chartFor = null;
  async function openChart(admission) {
    chartFor = admission; $("obCard").hidden = false; $("obTitle").textContent = `Observations — ${admission.patientName} (${admission.uhid}), bed ${admission.bedNo}`;
    $("obForm").hidden = !(may("hospital.nursing") && admission.status === "admitted"); await loadChart();
    $("obCard").scrollIntoView?.();
  }
  async function loadChart() {
    try {
      const rows = (await api(`/admissions/${encodeURIComponent(chartFor.id)}/observations`)).observations, v = x => (x === "" || x == null ? "—" : esc(x));
      $("obRows").innerHTML = rows.map(o => `<tr><td>${esc(o.day)} ${esc(o.time)}</td><td>${v(o.temperatureC)}</td><td>${v(o.pulse)}</td><td>${o.systolic === "" ? "—" : `${esc(o.systolic)}/${esc(o.diastolic)}`}</td><td>${v(o.respiratoryRate)}</td><td>${v(o.spo2)}</td><td>${v(o.painScore)}</td><td>${v(o.intakeMl)}/${v(o.outputMl)}</td><td>${esc(o.note)}</td><td>${esc(o.recordedByRole.replace("_", " "))}</td></tr>`).join("") || '<tr><td colspan="10" class="ph-muted">Nothing recorded yet.</td></tr>';
    } catch (error) { notify(error.message); }
  }
  $("obClose").addEventListener("click", () => { $("obCard").hidden = true; });
  $("obForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => {
      await api(`/admissions/${encodeURIComponent(chartFor.id)}/observations`, { temperatureC: num("obTemp"), pulse: num("obPulse"), systolic: num("obSys"), diastolic: num("obDia"), respiratoryRate: num("obRr"), spo2: num("obSpo2"), weightKg: num("obWt"), painScore: num("obPain"), intakeMl: num("obIn"), outputMl: num("obOut"), note: num("obNote") });
      $("obForm").reset(); notify("Recorded."); await loadChart();
    });
  });
  return { loadEr, loadOt, openChart };
}
