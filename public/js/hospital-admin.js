/* Reports (counts and money as recorded, CSV and print) and staff with daily attendance. The server decides who may see
   what; these screens only follow it. CSV cells are protected against spreadsheet formulas in hospital-core.toCsv. */
import { toCsv, eachDay, STAFF_DEPARTMENTS } from "./hospital-core.js?v=s2p-b04cf782819b";

export function initAdmin({ $, esc, notify, api, guarded, getState, todayIST }) {
  const rupees = paise => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const download = (name, csv) => { const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" })), a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000); };
  const hospitalName = () => getState().business?.restaurantName || getState().business?.name || "Hospital";

  /* ---- reports ---- */
  let last = null;
  const COLS = [["day", "Day"], ["opdVisits", "OPD visits"], ["opdCollectedPaise", "OPD collected (₹)", 1], ["admissions", "Admissions"], ["discharges", "Discharges"], ["ipdReceivedPaise", "IPD received (₹)", 1], ["ipdRefundedPaise", "IPD refunded (₹)", 1], ["pharmacyPaise", "Pharmacy sales (₹)", 1], ["labOrders", "Lab orders"], ["radiologyOrders", "Imaging orders"], ["emergencyCases", "Emergency cases"], ["operations", "Operations"]];
  const cell = (r, [key, , money]) => money ? rupees(r[key] || 0) : r[key];
  async function runReport() {
    try {
      const from = $("rpFrom").value, to = $("rpTo").value, r = await api(`/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`); last = r;
      $("rpRows").innerHTML = [...r.days, r.totals].map(d => `<tr${d.day === "Total" ? ' style="font-weight:700"' : ""}>${COLS.map(c => `<td>${esc(cell(d, c))}</td>`).join("")}</tr>`).join("");
      $("rpBeds").textContent = `Beds in service: ${r.beds.total}. Occupied now: ${r.beds.occupied}.`;
      const modes = Object.entries(r.collectionsByMode).map(([m, v]) => `${m}: ₹${rupees(v)}`).join(" · "); $("rpModes").textContent = modes ? `Collected by mode (OPD plus IPD, refunds subtracted): ${modes}. IPD net: ₹${rupees(r.totals.ipdNetPaise)}.` : "";
    } catch (error) { notify(error.message); }
  }
  $("rpRun").addEventListener("click", runReport);
  $("rpCsv").addEventListener("click", () => {
    if (!last) return notify("Show a report first.");
    download(`hospital-summary-${last.from}-to-${last.to}.csv`, toCsv(COLS.map(c => ({ label: c[1], value: r => (c[2] ? ((r[c[0]] || 0) / 100).toFixed(2) : r[c[0]]) })), [...last.days, last.totals]));
  });
  $("rpPrint").addEventListener("click", () => {
    if (!last) return notify("Show a report first.");
    const head = COLS.map(c => `<th>${esc(c[1])}</th>`).join(""), body = [...last.days, last.totals].map(d => `<tr>${COLS.map(c => `<td>${esc(cell(d, c))}</td>`).join("")}</tr>`).join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Hospital summary</title><style>body{font:12px system-ui,Arial,sans-serif;padding:20px;color:#111}h1{font-size:18px;border-bottom:2px solid #f39a2b;padding-bottom:6px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:right}th:first-child,td:first-child{text-align:left}.m{color:#555;margin-top:10px}@media print{body{padding:0}}</style></head><body><h1>${esc(hospitalName())} — summary ${esc(last.from)} to ${esc(last.to)}</h1><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table><p class="m">${esc($("rpModes").textContent)}</p><p class="m">Counts and totals of what was recorded. Not a GST return or audited statement.</p></body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" })), w = window.open(url, "_blank");
    if (!w) return notify("Allow pop-ups to print."); w.addEventListener("load", () => { w.print(); setTimeout(() => URL.revokeObjectURL(url), 60_000); });
  });
  $("rpReg").addEventListener("click", async () => {
    try {
      const from = $("rpFrom").value, to = $("rpTo").value, r = await api(`/reports/admissions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      download(`admission-register-${from}-to-${to}.csv`, toCsv([["admissionNo", "Admission no."], ["uhid", "UHID"], ["patientName", "Patient"], ["doctorName", "Doctor"], ["admittedDay", "Admitted"], ["dischargedDay", "Left"], ["status", "Status"]].map(([key, label]) => ({ key, label })), r.rows));
    } catch (error) { notify(error.message); }
  });

  /* ---- staff and attendance ---- */
  const ui = { staff: [], marks: new Map(), editing: "" };
  $("sfDept").innerHTML = STAFF_DEPARTMENTS.map(d => `<option value="${d}">${d[0].toUpperCase()}${d.slice(1)}</option>`).join("");
  const STATUS = { present: "Present", absent: "Absent", leave: "Leave", half_day: "Half day" };
  function drawStaff() {
    $("sfRows").innerHTML = ui.staff.map(s => `<tr${s.active ? "" : ' style="opacity:.55"'}><td><b>${esc(s.name)}</b><br><small>${esc(s.designation)}${s.qualification ? ` · ${esc(s.qualification)}` : ""}</small></td><td>${esc(s.department)}</td><td>${esc([s.registrationBody, s.registrationNumber].filter(Boolean).join(" · "))}</td><td>${esc(s.phone)}</td><td>${s.active ? `<select data-mark="${esc(s.id)}" aria-label="Attendance for ${esc(s.name)}"><option value="">—</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${ui.marks.get(s.id) === k ? " selected" : ""}>${v}</option>`).join("")}</select>` : "Inactive"}</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(s.id)}">Edit</button> <button class="ph-btn ghost small" type="button" data-act="${esc(s.id)}">${s.active ? "Deactivate" : "Reactivate"}</button></td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">No staff added yet.</td></tr>';
  }
  async function loadStaff() {
    try {
      $("sfDay").value ||= todayIST(); ui.staff = (await api("/staff")).staff;
      ui.marks = new Map((await api(`/attendance?day=${encodeURIComponent($("sfDay").value)}`)).marks.map(m => [m.staffId, m.status])); drawStaff();
    } catch (error) { notify(`Could not load staff: ${error.message}`); }
  }
  $("sfDay").addEventListener("change", loadStaff);
  $("sfNew").addEventListener("click", () => { ui.editing = ""; $("sfForm").reset(); $("sfTitle").textContent = "Add staff member"; $("sfForm").hidden = false; });
  $("sfCancel").addEventListener("click", () => { $("sfForm").hidden = true; });
  $("sfRows").addEventListener("change", e => { const sel = e.target.closest("[data-mark]"); if (sel) { if (sel.value) ui.marks.set(sel.dataset.mark, sel.value); else ui.marks.delete(sel.dataset.mark); } });
  $("sfRows").addEventListener("click", e => {
    const ed = e.target.closest("[data-edit]"), ac = e.target.closest("[data-act]");
    if (ed) { const s = ui.staff.find(x => x.id === ed.dataset.edit); ui.editing = s.id; $("sfTitle").textContent = `Edit ${s.name}`; $("sfName").value = s.name; $("sfDesig").value = s.designation; $("sfDept").value = s.department; $("sfQual").value = s.qualification; $("sfBody").value = s.registrationBody; $("sfReg").value = s.registrationNumber; $("sfPhone").value = s.phone; $("sfJoin").value = s.joinDay; $("sfNote").value = s.note; $("sfForm").hidden = false; }
    if (ac) { const s = ui.staff.find(x => x.id === ac.dataset.act); guarded(ac, async () => { await api(`/staff/${encodeURIComponent(s.id)}/active`, { active: !s.active }); await loadStaff(); }); }
  });
  $("sfForm").addEventListener("submit", e => {
    e.preventDefault();
    guarded(e.submitter, async () => { await api("/staff", { id: ui.editing, name: $("sfName").value, designation: $("sfDesig").value, department: $("sfDept").value, qualification: $("sfQual").value, registrationBody: $("sfBody").value, registrationNumber: $("sfReg").value, phone: $("sfPhone").value, joinDay: $("sfJoin").value, note: $("sfNote").value }); $("sfForm").hidden = true; notify("Saved."); await loadStaff(); });
  });
  $("sfSave").addEventListener("click", e => guarded(e.currentTarget, async () => {
    const marks = [...ui.marks].map(([staffId, status]) => ({ staffId, status })); if (!marks.length) return notify("Choose at least one person's attendance first.");
    const r = await api("/attendance", { day: $("sfDay").value, marks }); notify(`Attendance saved for ${r.saved}.`);
  }));
  $("sfMonth").addEventListener("click", async () => {
    try {
      const month = ($("sfDay").value || todayIST()).slice(0, 7), r = await api(`/attendance/month?month=${month}`);
      download(`attendance-${month}.csv`, toCsv([["staffName", "Name"], ["present", "Present"], ["halfDay", "Half days"], ["leave", "Leave"], ["absent", "Absent"]].map(([key, label]) => ({ key, label })), r.rows));
    } catch (error) { notify(error.message); }
  });
  return { loadStaff, initReports: () => { if (!$("rpFrom").value) { const t = todayIST(); $("rpTo").value = t; $("rpFrom").value = eachDay(t, t).length ? new Date(Date.parse(`${t}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10) : t; } runReport(); } };
}
