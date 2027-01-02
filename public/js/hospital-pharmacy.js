/* Pharmacy: stock by batch, goods received, dispensing to an inpatient or against an issued prescription. Every figure and every
   rule (first-expiry-first-out, no expired stock, no half-filled dispense) is decided by the server; this screen only shows it.
   It never suggests, substitutes or doses a medicine. */
import { DRUG_FORMS } from "./hospital-core.js?v=s2p-c861bbe30cf1";

export function initPharmacy({ $, esc, notify, api, guarded, getState, hospitalCan }) {
  const ui = { drugs: [], admissions: [], rx: null };
  const inr = paise => `₹${((Number(paise) || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const may = p => { const s = getState(); return hospitalCan(s.role, s.hospitalRole, p); };
  const TONE = { ok: "ok", expiring: "warn", expired: "bad", unknown: "" };
  $("phmForm").innerHTML = DRUG_FORMS.map(f => `<option value="${f}">${f}</option>`).join("");

  function draw() {
    $("phmRows").innerHTML = ui.drugs.map(d => `<tr><td><b>${esc(d.drug.name)}</b> ${esc(d.drug.strength)}<br><small>${esc(d.drug.form)}${d.drug.isScheduleH ? " · Schedule H" : ""}${d.drug.isNarcotic ? " · narcotic" : ""}${d.drug.active === false ? " · off" : ""}</small></td>
      <td>${esc(d.usable)}${d.reorder ? ' <span class="ph-tag warn">reorder</span>' : ""}</td><td>${d.expired ? `<span class="ph-tag bad">${esc(d.expired)} expired</span>` : "0"}</td>
      <td>${d.batches.filter(b => b.quantity > 0).map(b => `<div><span class="ph-tag ${TONE[b.state] || ""}">${esc(b.batchNo)} · ${esc(b.expiryMonth)}</span> ${esc(b.quantity)} @ ${esc(inr(b.ratePaise))} <button class="ph-btn ghost small" type="button" data-adj="${esc(b.id)}">Correct</button></div>`).join("") || '<small class="ph-muted">no stock</small>'}</td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No drugs yet. Add one below.</td></tr>';
    const opts = ui.drugs.filter(d => d.drug.active !== false).map(d => `<option value="${esc(d.drug.id)}">${esc(d.drug.name)} ${esc(d.drug.strength)} (${esc(d.usable)} in stock)</option>`).join("") || '<option value="">Add a drug first</option>';
    $("rcDrug").innerHTML = opts; $("dsDrug").innerHTML = opts;
    $("dsAdm").innerHTML = ui.admissions.map(a => `<option value="${esc(a.id)}">${esc(a.bedNo)} — ${esc(a.patientName)} (${esc(a.uhid)})</option>`).join("") || '<option value="">No inpatients</option>';
  }
  async function load() {
    if (!may("hospital.pharmacy")) return;
    try {
      ui.drugs = (await api("/pharmacy/drugs")).drugs; ui.admissions = may("hospital.view") ? (await api("/admissions?status=admitted")).admissions : []; draw();
      const d = await api("/pharmacy/dispenses");
      $("dsRows").innerHTML = d.dispenses.map(x => `<tr><td>${esc(x.number)}</td><td>${esc(x.drugName)} × ${esc(x.quantity)}</td><td>${esc(x.patientName)}<br><small>${esc(x.uhid)}${x.admissionNo ? ` · ${esc(x.admissionNo)}` : ""}${x.prescriptionNumber ? ` · ${esc(x.prescriptionNumber)}` : ""}</small></td><td>${esc(inr(x.amountPaise))}${x.billedToAdmission ? "<br><small>on inpatient bill</small>" : ""}</td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">Nothing dispensed today.</td></tr>';
    } catch (error) { notify(`Could not load the pharmacy: ${error.message}`); }
  }
  $("dsMode").addEventListener("change", () => { const rx = $("dsMode").value === "rx"; $("dsAdmBox").hidden = rx; $("dsRxBox").hidden = !rx; $("dsNoteBox").hidden = false; });
  $("dsLookup").addEventListener("click", event => guarded(event.currentTarget, async () => {
    const r = await api(`/pharmacy/prescription?number=${encodeURIComponent($("dsRxNo").value.trim())}`); ui.rx = r.prescription;
    $("dsRxInfo").innerHTML = `<b>${esc(r.prescription.number)}</b> ${r.prescription.status === "cancelled" ? '<span class="ph-tag bad">cancelled</span>' : ""}<br>${esc(r.prescription.patientName)} (${esc(r.prescription.uhid)}) · Dr ${esc(r.prescription.doctorName)} · ${esc(r.prescription.date)}<ul>${r.prescription.items.map(i => `<li>${esc(i.name)} ${esc(i.strength || "")} — ${esc(i.dose || "")} ${esc(i.frequency || "")} × ${esc(i.durationDays || "")} days${i.quantity ? ` (qty ${esc(i.quantity)})` : ""}</li>`).join("")}</ul>${r.dispensed.length ? `Already dispensed: ${r.dispensed.map(x => `${esc(x.drugName)} × ${esc(x.quantity)}`).join(", ")}` : ""}`;
  }));
  $("dsForm").addEventListener("submit", event => {
    event.preventDefault();
    const rx = $("dsMode").value === "rx";
    if (rx && !ui.rx) return notify("Look up the prescription first.");
    guarded(event.submitter, async () => {
      const r = await api("/pharmacy/dispense", { drugId: $("dsDrug").value, quantity: $("dsQty").value, orderNote: $("dsNote").value, ...(rx ? { prescriptionId: ui.rx.id } : { admissionId: $("dsAdm").value }) });
      $("dsQty").value = ""; $("dsNote").value = ""; notify(`Dispensed (${r.number}), ${inr(r.amountPaise)}${r.billedToAdmission ? ", added to the inpatient bill" : ""}.`); await load();
    });
  });
  $("rcForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { const r = await api("/pharmacy/batches", { drugId: $("rcDrug").value, batchNo: $("rcBatch").value, expiry: $("rcExpiry").value, quantity: $("rcQty").value, rate: $("rcRate").value, mrp: $("rcMrp").value, costRate: $("rcCost").value, supplier: $("rcSupplier").value, invoiceNo: $("rcInvoice").value }); notify(`Stock received. The batch now holds ${r.quantity}.`); $("rcQty").value = ""; await load(); }); });
  $("dgForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api("/pharmacy/drugs", { name: $("dgName").value, strength: $("dgStrength").value, form: $("phmForm").value, gstPercent: $("dgGst").value, reorderLevel: $("dgReorder").value, isScheduleH: $("dgH").checked, isNarcotic: $("dgN").checked }); $("dgForm").reset(); await load(); }); });
  $("phmRows").addEventListener("click", event => {
    const b = event.target.closest("[data-adj]"); if (!b) return;
    const q = prompt("Counted quantity in this batch (whole number; 0 writes it off)?"); if (q === null) return;
    const reason = prompt("Reason for the correction? (kept on record)") || ""; if (reason.length < 3) return notify("A reason is needed.");
    guarded(b, async () => { await api(`/pharmacy/batches/${encodeURIComponent(b.dataset.adj)}/adjust`, { quantity: q, reason }); await load(); });
  });
  return { load };
}
