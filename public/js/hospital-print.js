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
    <div class="top"><h1>${esc(hospital.name || "Hospital")}</h1>${hospital.registration ? `<div class="muted">Reg. No. ${esc(hospital.registration)}</div>` : ""}${hospital.address ? `<div class="muted">${esc(hospital.address)}</div>` : ""}${hospital.phone ? `<div class="muted">Phone: ${esc(hospital.phone)}</div>` : ""}</div>
    <div><b>Prescription ${esc(prescription.number)}</b> &nbsp; Date: ${esc(dmy(prescription.date))}</div>
    ${cancelled ? '<div class="void">CANCELLED</div>' : ""}
    <div>Patient: <b>${esc(patient.name)}</b> &nbsp; UHID: ${esc(prescription.uhid || patient.uhid)}${patient.age !== undefined && patient.age !== "" ? ` &nbsp; Age: ${esc(patient.age)}` : ""}${patient.gender ? ` &nbsp; ${esc(patient.gender)}` : ""}</div>
    ${consultation?.diagnosis ? `<p><b>Diagnosis:</b> ${esc(consultation.diagnosis)}</p>` : ""}
    <div class="rx">&#8478;</div>
    <table><thead><tr><th>#</th><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Days</th><th>Instruction</th></tr></thead><tbody>${items.map((m, i) => `<tr><td>${i + 1}</td><td><b>${esc(m.name)}</b>${m.strength ? ` ${esc(m.strength)}` : ""}${m.form ? ` <span class="muted">(${esc(m.form)})</span>` : ""}${m.isSos ? " <i>SOS</i>" : ""}</td><td>${esc(m.dose)}</td><td>${esc(m.frequency)}</td><td>${m.durationDays ? esc(m.durationDays) : ""}</td><td>${esc(m.instruction)}</td></tr>`).join("")}</tbody></table>
    ${consultation?.advice ? `<p><b>Advice:</b> ${esc(consultation.advice)}</p>` : ""}
    ${consultation?.followUpDate ? `<p><b>Review on ${esc(dmy(consultation.followUpDate))}</b></p>` : ""}
    <div class="sign"><div>&nbsp;</div><b>Dr ${esc(prescription.doctorName)}</b><br>${prescription.doctorRegistration ? `Reg. No. ${esc(prescription.doctorRegistration)}` : '<span class="muted">Registration number not on record</span>'}</div>
    ${hospital.footer ? `<p class="muted">${esc(hospital.footer)}</p>` : ""}</body></html>`;
}

export function printPrescription(data) {
  const blob = new Blob([renderPrescriptionHtml(data)], { type: "text/html" }), url = URL.createObjectURL(blob);
  const w = window.open(url, "_blank");
  if (w) { w.addEventListener("load", () => { w.print(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }); }
  return Boolean(w);
}

/* Printable inpatient bill or receipt. Pure. Money arrives as whole paise and is shown as rupees with two decimals.
   A reversed charge is printed with its reversal (struck through), never hidden. */
const inr = paise => `₹${((Number(paise) || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function renderIpdBillHtml({ hospital = {}, admission = {}, charges = [], receipts = [], summary = {} } = {}) {
  const kindLabel = { deposit: "Deposit", payment: "Payment", refund: "Refund" };
  return `<!doctype html><html><head><meta charset="utf-8"><title>Bill ${esc(admission.admissionNo)}</title><style>
    body{font:13px/1.45 system-ui,Arial,sans-serif;margin:0;padding:24px;color:#111}.top{border-bottom:2px solid #f39a2b;padding-bottom:8px;margin-bottom:12px}.top h1{margin:0;font-size:20px}.muted{color:#555}
    table{width:100%;border-collapse:collapse;margin:8px 0}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid #ddd}td.n,th.n{text-align:right}.rev{text-decoration:line-through;color:#777}
    .tot td{font-weight:700;border-top:2px solid #111}@media print{body{padding:0}}</style></head><body>
    <div class="top"><h1>${esc(hospital.name || "Hospital")}</h1>${hospital.registration ? `<div class="muted">Reg. No. ${esc(hospital.registration)}</div>` : ""}${hospital.address ? `<div class="muted">${esc(hospital.address)}</div>` : ""}${hospital.gstin ? `<div class="muted">GSTIN: ${esc(hospital.gstin)}</div>` : ""}</div>
    <div><b>Inpatient bill</b> &nbsp; Admission ${esc(admission.admissionNo)} &nbsp; Admitted: ${esc(dmy(admission.admittedDay))}${admission.dischargedDay ? ` &nbsp; Left: ${esc(dmy(admission.dischargedDay))}` : ""}</div>
    <div>Patient: <b>${esc(admission.patientName)}</b> &nbsp; UHID: ${esc(admission.uhid)}</div>
    <table><thead><tr><th>Date</th><th>Description</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th></tr></thead><tbody>${charges.map(c => `<tr class="${c.isReversed ? "rev" : ""}"><td>${esc(dmy(c.dayKey))}</td><td>${esc(c.name)}${c.reason && c.reversalOf ? ` <small>(${esc(c.reason)})</small>` : ""}</td><td class="n">${esc(c.quantity)}</td><td class="n">${esc(inr(c.ratePaise))}</td><td class="n">${esc(inr(c.amountPaise))}</td></tr>`).join("") || '<tr><td colspan="5">No charges.</td></tr>'}
    <tr class="tot"><td colspan="4">Total charges</td><td class="n">${esc(inr(summary.gross))}</td></tr></tbody></table>
    <table><thead><tr><th>Receipt</th><th>Date</th><th>Type</th><th>Mode</th><th class="n">Amount</th></tr></thead><tbody>${receipts.map(r => `<tr><td>${esc(r.receiptNo)}</td><td>${esc(dmy(r.date))}</td><td>${esc(kindLabel[r.kind] || r.kind)}</td><td>${esc(r.mode)}${r.reference ? ` (${esc(r.reference)})` : ""}</td><td class="n">${esc(r.kind === "refund" ? "-" : "")}${esc(inr(r.amountPaise))}</td></tr>`).join("") || '<tr><td colspan="5">No receipts.</td></tr>'}
    <tr class="tot"><td colspan="4">Received</td><td class="n">${esc(inr(summary.received))}</td></tr></tbody></table>
    <p><b>${summary.refundDue > 0 ? `Refund due to patient: ${esc(inr(summary.refundDue))}` : `Balance to pay: ${esc(inr(summary.balance))}`}</b></p>
    <p class="muted">Rates are before tax; each amount includes any tax on that item (most clinical services carry none). This is a computer-generated bill.</p>${hospital.footer ? `<p class="muted">${esc(hospital.footer)}</p>` : ""}</body></html>`;
}
export function printIpdBill(data) {
  const blob = new Blob([renderIpdBillHtml(data)], { type: "text/html" }), url = URL.createObjectURL(blob), w = window.open(url, "_blank");
  if (w) { w.addEventListener("load", () => { w.print(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }); }
  return Boolean(w);
}


/* Printable laboratory or imaging report: exactly what the person who did the test typed, with who and when. No flags, no comments added. */
export function renderInvestigationHtml({ hospital = {}, investigation = {} } = {}) {
  const r = investigation.result || {}, rows = Array.isArray(r.rows) ? r.rows : [];
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(investigation.number)}</title><style>
    body{font:13px/1.45 system-ui,Arial,sans-serif;margin:0;padding:24px;color:#111}.top{border-bottom:2px solid #f39a2b;padding-bottom:8px;margin-bottom:12px}.top h1{margin:0;font-size:20px}.muted{color:#555}
    table{width:100%;border-collapse:collapse;margin:8px 0}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid #ddd}.pre{white-space:pre-wrap}@media print{body{padding:0}}</style></head><body>
    <div class="top"><h1>${esc(hospital.name || "Hospital")}</h1>${hospital.registration ? `<div class="muted">Reg. No. ${esc(hospital.registration)}</div>` : ""}${hospital.address ? `<div class="muted">${esc(hospital.address)}</div>` : ""}</div>
    <div><b>${investigation.department === "radiology" ? "Imaging report" : "Laboratory report"} ${esc(investigation.number)}</b> &nbsp; Ordered: ${esc(dmy(investigation.orderedDay))}${investigation.reportedDay ? ` &nbsp; Reported: ${esc(dmy(investigation.reportedDay))}` : ""}</div>
    <div>Patient: <b>${esc(investigation.patientName)}</b> &nbsp; UHID: ${esc(investigation.uhid)}${investigation.doctorName ? ` &nbsp; Ordered by: Dr ${esc(investigation.doctorName)}` : ""}</div>
    <div>Test: <b>${esc(investigation.testName)}</b>${investigation.external ? ` &nbsp; <span class="muted">Performed by: ${esc(investigation.externalLab)}</span>` : ""}</div>
    ${rows.length ? `<table><thead><tr><th>Test</th><th>Result</th><th>Unit</th><th>Reference range (as entered)</th></tr></thead><tbody>${rows.map(x => `<tr><td>${esc(x.parameter)}</td><td>${esc(x.value)}</td><td>${esc(x.unit)}</td><td>${esc(x.referenceRange)}</td></tr>`).join("")}</tbody></table>` : ""}
    ${r.findings ? `<p><b>Findings</b></p><div class="pre">${esc(r.findings)}</div>` : ""}${r.impression ? `<p><b>Impression</b></p><div class="pre">${esc(r.impression)}</div>` : ""}${r.note ? `<p class="muted pre">${esc(r.note)}</p>` : ""}
    <p class="muted">Values are as entered by the person who reported this test. This report is not interpreted by the software.</p>${hospital.footer ? `<p class="muted">${esc(hospital.footer)}</p>` : ""}</body></html>`;
}
export function printInvestigation(data) {
  const blob = new Blob([renderInvestigationHtml(data)], { type: "text/html" }), url = URL.createObjectURL(blob), w = window.open(url, "_blank");
  if (w) { w.addEventListener("load", () => { w.print(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }); }
  return Boolean(w);
}
