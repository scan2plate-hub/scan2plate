/* Beds and inpatients: the bed board, admit, transfer, discharge, and the doctor's discharge summary. Everything is read and
   written through /api/hospital/:id; the bed it shows is decided by the server in one transaction, so two people cannot take
   the same bed. Nothing here calculates a bill or interprets clinical text. */
import { DISCHARGE_TYPES, ADMISSION_TYPES, CHARGE_TYPES, IPD_PAYMENT_MODES } from "./hospital-core.js?v=s2p-c861bbe30cf1";
import { printIpdBill } from "./hospital-print.js?v=s2p-c861bbe30cf1";

export function initIpd({ $, esc, notify, api, guarded, getState, hospitalCan, orderTest = () => {}, openChart = () => {} }) {
  const ui = { board: null, admissions: [], picked: null, bill: null, tariffs: [], view: "admitted" };
  const inr = paise => `₹${((Number(paise) || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
      <td>${may("hospital.bill") ? `<button class="ph-btn ghost small" type="button" data-bl="${esc(a.id)}">Bill</button> ` : ""}${may("hospital.nursing") || may("hospital.clinical") ? `<button class="ph-btn ghost small" type="button" data-ob="${esc(a.id)}">Chart</button> ` : ""}${may("hospital.consult") && a.status === "admitted" ? `<button class="ph-btn ghost small" type="button" data-ot="${esc(a.id)}">Order test</button> ` : ""}${may("hospital.admit") && a.status === "admitted" ? `<button class="ph-btn ghost small" type="button" data-tr="${esc(a.id)}">Transfer</button> <button class="ph-btn ghost small" type="button" data-dc="${esc(a.id)}">Discharge</button>` : ""}${canDoc ? ` <button class="ph-btn ghost small" type="button" data-sm="${esc(a.id)}">Summary</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No inpatients right now.</td></tr>';
    $("adDoctor").innerHTML = getState().doctors.filter(d => d.active !== false).map(d => `<option value="${esc(d.id)}">Dr ${esc(d.name)}${d.speciality ? ` — ${esc(d.speciality)}` : ""}</option>`).join("");
  }
  async function load() {
    try { ui.board = await api("/beds/board"); ui.admissions = (await api(`/admissions?status=${ui.view}`)).admissions; drawBoard(); drawAdmissions(); }
    catch (error) { notify(`Could not load beds: ${error.message}`); }
  }
  function applyAccess() {
    $("adForm").hidden = !may("hospital.admit"); $("bdCard").hidden = !may("hospital.beds"); $("tfCard").hidden = !may("hospital.bill");
    document.querySelectorAll("#blCard [data-mgr]").forEach(el => { el.hidden = !may("hospital.manage"); });
    $("tfForm").hidden = !may("hospital.manage");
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
    const bl = event.target.closest("[data-bl]"); if (bl) openBill(bl.dataset.bl);
    const ob = event.target.closest("[data-ob]"); if (ob) openChart(ui.admissions.find(x => x.id === ob.dataset.ob));
    const ot = event.target.closest("[data-ot]"); if (ot) orderTest(ui.admissions.find(x => x.id === ot.dataset.ot));
  });
  $("trForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api(`/admissions/${encodeURIComponent(ui.picked)}/transfer`, { toBedId: $("trBed").value, reason: $("trReason").value }); $("trCard").hidden = true; $("trReason").value = ""; notify("Patient moved."); await load(); }); });
  $("dcForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { const body = { dischargeType: $("dcType").value, note: $("dcNote").value };
    try { await api(`/admissions/${encodeURIComponent(ui.picked)}/discharge`, body); }
    catch (error) {
      if (!/outstanding/.test(error.message) || !may("hospital.manage") || !confirm(`${error.message}\n\nDischarge anyway and leave the balance open? The note you typed is kept.`)) throw error;
      await api(`/admissions/${encodeURIComponent(ui.picked)}/discharge`, { ...body, allowOutstanding: true });
    }
     $("dcCard").hidden = true; $("dcNote").value = ""; notify("Bed released for cleaning."); await load(); }); });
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
  /* ----- billing (slice 4): every figure comes from the server; the browser adds nothing up except what it displays ----- */
  $("chTariff").innerHTML = ""; $("tfType").innerHTML = CHARGE_TYPES.map(t => `<option value="${t}">${t}</option>`).join(""); $("pyMode").innerHTML = IPD_PAYMENT_MODES.map(m => `<option value="${m}">${m}</option>`).join("");
  $("ipView").addEventListener("change", () => { ui.view = $("ipView").value; $("blCard").hidden = true; load(); });
  async function loadTariffs() {
    if (!may("hospital.bill")) return;
    try {
      ui.tariffs = (await api("/tariffs")).tariffs;
      $("tfRows").innerHTML = ui.tariffs.map(t => `<tr><td>${esc(t.code)}</td><td>${esc(t.name)}${t.active === false ? " (off)" : ""}</td><td>${esc(t.chargeType)}</td><td>${esc(inr(t.ratePaise))}${Object.entries(t.rateByClass || {}).map(([k, v]) => `<br><small>${esc(k)}: ${esc(inr(v))}</small>`).join("")}</td><td>${esc(t.gstPercent)}%</td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">The price list is empty.</td></tr>';
      $("chTariff").innerHTML = ui.tariffs.filter(t => t.active !== false).map(t => `<option value="${esc(t.id)}">${esc(t.name)} — ${esc(inr(t.ratePaise))}</option>`).join("") || '<option value="">Add charges to the price list first</option>';
    } catch (error) { notify(`Could not load the price list: ${error.message}`); }
  }
  function drawBill() {
    const b = ui.bill, sm = b.summary, a = b.admission;
    $("blWho").textContent = `${a.patientName} (${a.uhid}), ${a.admissionNo}, bed ${a.bedNo}${a.status !== "admitted" ? `, ${a.status}` : ""}`;
    $("blKpis").innerHTML = [["Charges", inr(sm.gross)], ["Received", inr(sm.received)], [sm.refundDue > 0 ? "Refund due" : "Balance", inr(sm.refundDue > 0 ? sm.refundDue : sm.balance)]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
    $("blRows").innerHTML = b.charges.map(c => `<tr ${c.isReversed ? 'style="text-decoration:line-through;opacity:.6"' : ""}><td>${esc(c.dayKey)}</td><td>${esc(c.name)}${c.reversalOf && c.reason ? ` <small>(${esc(c.reason)})</small>` : ""}</td><td>${esc(c.quantity)}</td><td>${esc(inr(c.ratePaise))}</td><td>${esc(inr(c.amountPaise))}</td><td>${may("hospital.void") && !c.isReversed && !c.reversalOf ? `<button class="ph-btn ghost small" type="button" data-rv="${esc(c.id)}">Reverse</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No charges yet.</td></tr>';
    $("blPays").innerHTML = b.receipts.map(r => `<tr><td>${esc(r.receiptNo)}</td><td>${esc(r.date)}</td><td>${esc(r.kind)}</td><td>${esc(r.mode)}${r.reference ? ` (${esc(r.reference)})` : ""}</td><td>${r.kind === "refund" ? "-" : ""}${esc(inr(r.amountPaise))}</td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No receipts yet.</td></tr>';
    const open = a.status === "admitted"; $("chForm").hidden = !open; $("chBed").hidden = !open;
    document.querySelectorAll('#pyKind option[data-mgr]').forEach(o => { o.hidden = !may("hospital.void"); o.disabled = !may("hospital.void"); });
  }
  async function openBill(id) {
    try { ui.picked = id; ui.bill = await api(`/admissions/${encodeURIComponent(id)}/bill`); $("blCard").hidden = false; drawBill(); applyAccess(); await loadTariffs(); $("blCard").scrollIntoView?.(); }
    catch (error) { notify(error.message); }
  }
  const reloadBill = async () => { ui.bill = await api(`/admissions/${encodeURIComponent(ui.picked)}/bill`); drawBill(); };
  $("blClose").addEventListener("click", () => { $("blCard").hidden = true; });
  $("blPrint").addEventListener("click", () => { const biz = getState().business || {}; if (!printIpdBill({ hospital: { name: biz.name, address: biz.address, gstin: getState().profile?.gstin || biz.gstNumber || biz.gstin, registration: getState().profile?.registrationNumber, footer: getState().profile?.printFooter }, ...ui.bill })) notify("Allow pop-ups to print the bill."); });
  $("chForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api(`/admissions/${encodeURIComponent(ui.picked)}/charges`, { tariffId: $("chTariff").value, quantity: $("chQty").value, discount: $("chDisc").value, reason: $("chReason").value }); $("chDisc").value = ""; $("chReason").value = ""; $("chQty").value = "1"; await reloadBill(); }); });
  $("chBed").addEventListener("click", event => guarded(event.currentTarget, async () => { const r = await api(`/admissions/${encodeURIComponent(ui.picked)}/bed-charges`, {}); notify(r.posted ? `${r.posted} bed and nursing line(s) added.` : "Bed charges are already up to date."); await reloadBill(); }));
  $("pyForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { const r = await api(`/admissions/${encodeURIComponent(ui.picked)}/payments`, { kind: $("pyKind").value, amount: $("pyAmount").value, mode: $("pyMode").value, reference: $("pyRef").value, note: $("pyNote").value }); $("pyAmount").value = ""; $("pyRef").value = ""; $("pyNote").value = ""; notify(`Receipt ${r.receiptNo} saved.`); await reloadBill(); }); });
  $("blRows").addEventListener("click", event => { const b = event.target.closest("[data-rv]"); if (!b) return; const reason = prompt("Why is this charge being cancelled? It stays on the bill, struck through.") || ""; if (reason.length < 3) return; guarded(b, async () => { await api(`/charges/${encodeURIComponent(b.dataset.rv)}/reverse`, { reason }); await reloadBill(); }); });
  $("tfForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { const rateByClass = {}; if ($("tfPrivate").value !== "") rateByClass.private = $("tfPrivate").value; if ($("tfIcu").value !== "") rateByClass.icu = $("tfIcu").value; await api("/tariffs", { code: $("tfCode").value, name: $("tfName").value, chargeType: $("tfDept").value ? "investigation" : $("tfType").value, rate: $("tfRate").value, rateByClass, gstPercent: $("tfGst").value, department: $("tfDept").value }); $("tfForm").reset(); await loadTariffs(); }); });
  return { load, applyAccess: () => { applyAccess(); loadTariffs(); } };
}
