/* Printable prescription. Pure: takes the data, returns an HTML string (no I/O), so it can be tested.
   Everything that came from a person is escaped. The doctor's name and registration number are the ones copied onto the
   prescription when it was issued. Nothing is added that the doctor did not write: no interaction notes, no advice. */
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dmy = iso => (iso ? String(iso).split("-").reverse().join("-") : "");

export function renderPrescriptionHtml({ hospital = {}, patient = {}, prescription = {}, consultation = null } = {}) {
  const items = Array.isArray(prescription.items) ? prescription.items : [];
  const cancelled = prescription.status === "cancelled";
  return `<!doctype html><html><head><meta charset="utf-8"><title>Prescription ${esc(prescription.number)}</title><style>
    body{font:14px/1.45 system-ui,Arial,sans-serif;margin:0;padding:24px;color:#111}
    .top{border-bottom:2px solid #f39a2b;padding-bottom:8px;margin-bottom:12px}.top h1{margin:0;font-size:20px}.muted{color:#555}
    table{width:100%;border-collapse:collapse;margin:10px 0}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #ddd;vertical-align:top}
    .rx{font-size:26px;margin-top:10px}.sign{margin-top:48px;text-align:right}.void{color:#b00020;font-weight:700;border:2px solid #b00020;display:inline-block;padding:2px 10px;margin:6px 0}
    @media print{body{padding:0}}</style></head><body>
    <div class="top"><h1>${esc(hospital.name || "Hospital")}</h1>${hospital.address ? `<div class="muted">${esc(hospital.address)}</div>` : ""}${hospital.phone ? `<div class="muted">Phone: ${esc(hospital.phone)}</div>` : ""}</div>
    <div><b>Prescription ${esc(prescription.number)}</b> &nbsp; Date: ${esc(dmy(prescription.date))}</div>
    ${cancelled ? '<div class="void">CANCELLED</div>' : ""}
    <div>Patient: <b>${esc(patient.name)}</b> &nbsp; UHID: ${esc(prescription.uhid || patient.uhid)}${patient.age !== undefined && patient.age !== "" ? ` &nbsp; Age: ${esc(patient.age)}` : ""}${patient.gender ? ` &nbsp; ${esc(patient.gender)}` : ""}</div>
    ${consultation?.diagnosis ? `<p><b>Diagnosis:</b> ${esc(consultation.diagnosis)}</p>` : ""}
    <div class="rx">&#8478;</div>
    <table><thead><tr><th>#</th><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Days</th><th>Instruction</th></tr></thead><tbody>${items.map((m, i) => `<tr><td>${i + 1}</td><td><b>${esc(m.name)}</b>${m.strength ? ` ${esc(m.strength)}` : ""}${m.form ? ` <span class="muted">(${esc(m.form)})</span>` : ""}${m.isSos ? " <i>SOS</i>" : ""}</td><td>${esc(m.dose)}</td><td>${esc(m.frequency)}</td><td>${m.durationDays ? esc(m.durationDays) : ""}</td><td>${esc(m.instruction)}</td></tr>`).join("")}</tbody></table>
    ${consultation?.advice ? `<p><b>Advice:</b> ${esc(consultation.advice)}</p>` : ""}
    ${consultation?.followUpDate ? `<p><b>Review on ${esc(dmy(consultation.followUpDate))}</b></p>` : ""}
    <div class="sign"><div>&nbsp;</div><b>Dr ${esc(prescription.doctorName)}</b><br>${prescription.doctorRegistration ? `Reg. No. ${esc(prescription.doctorRegistration)}` : '<span class="muted">Registration number not on record</span>'}</div>
    </body></html>`;
}

export function printPrescription(data) {
  const blob = new Blob([renderPrescriptionHtml(data)], { type: "text/html" }), url = URL.createObjectURL(blob);
  const w = window.open(url, "_blank");
  if (w) { w.addEventListener("load", () => { w.print(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }); }
  return Boolean(w);
}
