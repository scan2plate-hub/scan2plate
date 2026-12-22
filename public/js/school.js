import { auth, db } from "./firebase.js?v=s2p-cf52c4273720";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, onSnapshot, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-cf52c4273720";
import { can } from "./rbac.js?v=s2p-cf52c4273720";
import { normalizeBusinessType } from "./business-types.js?v=s2p-cf52c4273720";
import { $, esc, inr, dmy, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-cf52c4273720";
import { outstanding, overdue, todayIST, attendanceSummary } from "./school-core.js?v=s2p-cf52c4273720";

const state = { businessId: "", role: "", business: null, classes: [], students: [], fees: [], charges: [], receipts: [], register: {}, busy: false };

async function api(path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/school/${encodeURIComponent(state.businessId)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function guarded(button, work) {
  if (state.busy) return;
  state.busy = true; if (button) button.disabled = true;
  try { await work(); } catch (error) { notify(error.message); }
  finally { state.busy = false; if (button) button.disabled = false; }
}

onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  state.businessId = sessionBusinessId();
  if (!state.businessId) return location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const data = await (await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const mine = (data.businesses || []).find(b => b.id === state.businessId);
    if (!mine || normalizeBusinessType(mine.businessType) !== "school") return location.replace("./my-businesses.html");
    state.role = mine.role; state.business = mine;
    $("phName").textContent = mine.name || "School"; $("phRole").textContent = mine.role;
    for (const need of ["manage", "collect"]) document.querySelectorAll(`[data-need="${need}"]`).forEach(el => { el.hidden = !can(mine.role, `school.${need}`); });
    $("atDate").value = todayIST(); $("atDate").max = todayIST();
    subscribe();
  } catch { notify("Could not load your school. Check your connection and reload."); }
});

function subscribe() {
  const base = `restaurants/${state.businessId}`;
  const fail = what => error => notify(`Could not load ${what}: ${error.code === "permission-denied" ? "you do not have access." : error.message}`);
  const rows = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
  onSnapshot(collection(db, `${base}/school_classes`), s => { state.classes = rows(s).sort((a, b) => a.label.localeCompare(b.label)); renderClasses(); }, fail("classes"));
  onSnapshot(collection(db, `${base}/school_students`), s => { state.students = rows(s).sort((a, b) => String(a.admissionNo).localeCompare(String(b.admissionNo))); renderStudents(); renderAttendance(); renderFees(); }, fail("students"));
  onSnapshot(collection(db, `${base}/school_fees`), s => { state.fees = rows(s).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate))); renderFeeItems(); }, fail("fee items"));
  if (can(state.role, "school.collect")) {
    onSnapshot(collection(db, `${base}/school_charges`), s => { state.charges = rows(s); renderFees(); }, fail("fees"));
    onSnapshot(query(collection(db, `${base}/school_receipts`), orderBy("createdAt", "desc"), limit(100)), s => { state.receipts = rows(s); renderReceipts(); }, fail("receipts"));
  }
  onSnapshot(collection(db, `${base}/school_attendance`), s => { state.register = Object.fromEntries(rows(s).map(r => [`${r.classId}_${r.date}`, r.marks || {}])); renderAttendance(); }, fail("attendance"));
}

function showTab(name) {
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== name; });
}
$("phTabs").addEventListener("click", event => { const b = event.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

const classOptions = (blank = "") => (blank ? `<option value="">${esc(blank)}</option>` : "") + state.classes.filter(c => c.active !== false).map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("");

/* ================= attendance ================= */
let draft = {};
function renderAttendance() {
  const keepClass = $("atClass").value;
  $("atClass").innerHTML = classOptions() || '<option value="">Add a class first</option>';
  if (keepClass) $("atClass").value = keepClass;
  const classId = $("atClass").value, date = $("atDate").value || todayIST();
  const saved = state.register[`${classId}_${date}`] || {};
  const roster = state.students.filter(s => s.classId === classId && s.status !== "left");
  $("atRows").innerHTML = roster.map(s => {
    const cur = draft[s.id] || saved[s.id] || "";
    const radio = code => `<td><input type="radio" name="at_${esc(s.id)}" value="${code}" data-student="${esc(s.id)}" aria-label="${code} for ${esc(s.name)}" ${cur === code ? "checked" : ""}></td>`;
    return `<tr><td>${esc(s.name)} <small>${esc(s.admissionNo)}</small></td>${radio("P")}${radio("A")}${radio("L")}</tr>`;
  }).join("") || '<tr><td colspan="4" class="ph-muted">No students in this class.</td></tr>';
  const s = attendanceSummary({ ...saved, ...draft });
  $("atSummary").textContent = `${s.present} present · ${s.absent} absent · ${s.leave} on leave · ${roster.length - s.total} not marked`;
}
$("atClass").addEventListener("change", () => { draft = {}; renderAttendance(); });
$("atDate").addEventListener("change", () => { draft = {}; renderAttendance(); });
$("atRows").addEventListener("change", event => { const r = event.target.closest("[data-student]"); if (r) { draft[r.dataset.student] = r.value; renderAttendance(); } });
$("atAllP").addEventListener("click", () => { for (const s of state.students.filter(x => x.classId === $("atClass").value && x.status !== "left")) draft[s.id] = "P"; renderAttendance(); });
$("atSave").addEventListener("click", event => guarded(event.currentTarget, async () => {
  if (!Object.keys(draft).length) throw new Error("Mark at least one student first.");
  await api("/attendance", { classId: $("atClass").value, date: $("atDate").value, marks: draft });
  draft = {}; notify("Attendance saved.", true);
}));

/* ================= fees ================= */
const owedBy = id => state.charges.filter(c => c.studentId === id && outstanding(c) > 0);
function renderFees() {
  if (!can(state.role, "school.collect")) return;
  const today = todayIST(), q = $("fFilter").value.trim().toLowerCase(), onlyLate = $("fOverdue").checked;
  const list = state.students.map(s => ({ s, open: owedBy(s.id) })).filter(x => x.open.length)
    .filter(x => (!q || `${x.s.name} ${x.s.admissionNo}`.toLowerCase().includes(q)) && (!onlyLate || x.open.some(c => overdue(c, today))));
  const sum = open => open.reduce((n, c) => n + outstanding(c), 0);
  const all = state.students.flatMap(s => owedBy(s.id));
  $("fKpis").innerHTML = [["Total outstanding", inr(sum(all))], ["Overdue", inr(sum(all.filter(c => overdue(c, today))))], ["Students with dues", new Set(all.map(c => c.studentId)).size]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  $("fRows").innerHTML = list.map(({ s, open }) => {
    const oldest = open.map(c => c.dueDate).sort()[0];
    return `<tr><td><strong>${esc(s.name)}</strong> <small>${esc(s.admissionNo)}</small></td><td>${esc(s.className)}</td><td>${inr(sum(open))}</td><td>${dmy(oldest)}${oldest < today ? ' <span class="ph-tag bad">overdue</span>' : ""}</td><td><button class="ph-btn small" type="button" data-pay="${esc(s.id)}">Collect</button></td></tr>`;
  }).join("") || '<tr><td colspan="5" class="ph-muted">No pending fees.</td></tr>';
}
$("fFilter").addEventListener("input", renderFees); $("fOverdue").addEventListener("change", renderFees);
$("fRows").addEventListener("click", event => {
  const b = event.target.closest("[data-pay]"); if (!b) return;
  const s = state.students.find(x => x.id === b.dataset.pay), open = owedBy(s.id).sort((a, c) => a.dueDate.localeCompare(c.dueDate));
  $("payForm").hidden = false; $("payStudent").value = s.id; $("payTitle").textContent = `Collect fee from ${s.name} (${s.admissionNo})`;
  $("payCharges").innerHTML = open.map(c => `<div>${esc(c.name)} — due ${dmy(c.dueDate)} — owed ${inr(outstanding(c))}</div>`).join("");
  $("payAmount").value = open.reduce((n, c) => n + outstanding(c), 0).toFixed(2); $("payBy").value = s.guardianName; $("payRef").value = ""; $("payMode").value = "cash";
  $("payForm").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("payCancel").addEventListener("click", () => { $("payForm").hidden = true; });
$("payForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api("/payments", { studentId: $("payStudent").value, amount: Number($("payAmount").value), payerName: $("payBy").value, payment: { mode: $("payMode").value, reference: $("payRef").value } });
  $("payForm").hidden = true; notify(`Receipt ${r.receipt.receiptNo} issued.`, true); showReceipt({ id: r.id, ...r.receipt });
}); });

function showReceipt(r) {
  if (!r) return;
  $("phInvoice").innerHTML = `<div class="ph-sheet"><h2 style="margin:0">${esc(r.schoolName || state.business?.name)}</h2>
    <p style="margin:6px 0 10px"><strong>Fee receipt ${esc(r.receiptNo)}</strong> · ${dmy(r.date)}${r.status === "void" ? ' · <span class="ph-tag bad">VOID</span>' : ""}<br>Student: ${esc(r.studentName)} (${esc(r.admissionNo)}) · ${esc(r.className)}<br>Received from: ${esc(r.payerName)}</p>
    <table><thead><tr><th>Fee</th><th class="r">Amount</th></tr></thead><tbody>${r.allocations.map(a => `<tr><td>${esc(a.name)}</td><td class="r">${inr(a.amount)}</td></tr>`).join("")}</tbody></table>
    <p style="text-align:right;margin:10px 0 0"><strong style="font-size:18px">Total ${inr(r.total)}</strong><br>${esc(r.payment?.mode)}${r.payment?.reference ? ` · ref ${esc(r.payment.reference)}` : ""}</p>
    <div class="ph-actions ph-noprint"><button class="ph-btn" type="button" id="invPrint">Print</button><button class="ph-btn ghost" type="button" id="invClose">Close</button></div></div>`;
  $("phInvoice").hidden = false; $("invPrint").onclick = () => window.print(); $("invClose").onclick = () => { $("phInvoice").hidden = true; };
}

/* ================= students ================= */
function renderStudents() {
  const keep = $("sClassFilter").value;
  $("sClassFilter").innerHTML = `<option value="">All classes</option>${state.classes.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("")}`; $("sClassFilter").value = keep;
  const q = $("sFilter").value.trim().toLowerCase(), cls = $("sClassFilter").value;
  $("sRows").innerHTML = state.students.filter(s => (!q || `${s.name} ${s.admissionNo}`.toLowerCase().includes(q)) && (!cls || s.classId === cls)).map(s =>
    `<tr><td><strong>${esc(s.name)}</strong> <small>${esc(s.admissionNo)}</small>${s.status === "left" ? ' <span class="ph-tag">left</span>' : ""}</td><td>${esc(s.className)}</td><td>${esc(s.guardianName)}<br><small>${esc(s.guardianPhone)}</small></td><td>${s.concessionPercent ? `${esc(s.concessionPercent)}%` : "—"}</td><td><button class="ph-btn ghost small" type="button" data-edit="${esc(s.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No students.</td></tr>';
}
$("sFilter").addEventListener("input", renderStudents); $("sClassFilter").addEventListener("change", renderStudents);
function openStudent(s) {
  $("sForm").hidden = false; $("sId").value = s?.id || ""; $("sFormTitle").textContent = s ? `Edit ${s.name}` : "Admit student"; $("sClass").innerHTML = classOptions();
  $("sName").value = s?.name || ""; $("sClass").value = s?.classId || $("sClass").value; $("sRoll").value = s?.rollNo || ""; $("sGuardian").value = s?.guardianName || ""; $("sPhone").value = s?.guardianPhone || ""; $("sGender").value = s?.gender || ""; $("sDob").value = s?.dob || ""; $("sConc").value = s?.concessionPercent || 0; $("sStatus").value = s?.status === "left" ? "left" : "active"; $("sAddr").value = s?.address || "";
  $("sForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("sNew").addEventListener("click", () => openStudent(null)); $("sCancel").addEventListener("click", () => { $("sForm").hidden = true; });
$("sRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) openStudent(state.students.find(s => s.id === b.dataset.edit)); });
$("sForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  const r = await api("/students", { id: $("sId").value, name: $("sName").value, classId: $("sClass").value, rollNo: $("sRoll").value, guardianName: $("sGuardian").value, guardianPhone: $("sPhone").value, gender: $("sGender").value, dob: $("sDob").value, concessionPercent: $("sConc").value, status: $("sStatus").value, address: $("sAddr").value });
  $("sForm").hidden = true; notify(r.admissionNo ? `Student admitted. Admission number ${r.admissionNo}.` : "Student saved.", true);
}); });

/* ================= classes and fee items ================= */
function renderClasses() {
  $("cList").innerHTML = state.classes.map(c => `<span class="ph-tag ${c.active === false ? "" : "ok"}" style="margin:4px">${esc(c.label)}${c.active === false ? " (off)" : ""}</span>`).join("") || '<p class="ph-muted">No classes yet.</p>';
  renderStudents(); renderAttendance();
}
$("cForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => { await api("/classes", { name: $("cName").value, section: $("cSection").value }); $("cName").value = ""; $("cSection").value = ""; notify("Class added.", true); }); });
function renderFeeItems() {
  $("feRows").innerHTML = state.fees.map(f => `<tr><td><strong>${esc(f.name)}</strong>${f.active === false ? ' <span class="ph-tag">off</span>' : ""}</td><td>${esc(state.classes.find(c => c.id === f.classId)?.label || "All classes")}</td><td>${inr(f.amount)}</td><td>${dmy(f.dueDate)}</td><td><button class="ph-btn small" type="button" data-assign="${esc(f.id)}">Raise for students</button> <button class="ph-btn ghost small" type="button" data-edit="${esc(f.id)}">Edit</button></td></tr>`).join("") || '<tr><td colspan="5" class="ph-muted">No fee items yet.</td></tr>';
}
function openFee(f) {
  $("feForm").hidden = false; $("feId").value = f?.id || ""; $("feFormTitle").textContent = f ? `Edit ${f.name}` : "Add fee";
  $("feClass").innerHTML = classOptions("All classes"); $("feName").value = f?.name || ""; $("feAmount").value = f?.amount || ""; $("feDue").value = f?.dueDate || ""; $("feClass").value = f?.classId || "";
}
$("feNew").addEventListener("click", () => openFee(null)); $("feCancel").addEventListener("click", () => { $("feForm").hidden = true; });
$("feRows").addEventListener("click", event => {
  const e = event.target.closest("[data-edit]"); if (e) return openFee(state.fees.find(f => f.id === e.dataset.edit));
  const a = event.target.closest("[data-assign]"); if (!a) return;
  const fee = state.fees.find(f => f.id === a.dataset.assign);
  if (confirm(`Raise "${fee.name}" (${inr(fee.amount)}) for ${state.classes.find(c => c.id === fee.classId)?.label || "all classes"}? Students already charged are skipped.`)) guarded(a, async () => { const r = await api(`/fees/${encodeURIComponent(fee.id)}/assign`, {}); notify(`${r.created} charged, ${r.skipped} already had it.`, true); });
});
$("feForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
  await api("/fees", { id: $("feId").value, name: $("feName").value, amount: $("feAmount").value, dueDate: $("feDue").value, classId: $("feClass").value });
  $("feForm").hidden = true; notify("Fee saved. Use “Raise for students” to charge it.", true);
}); });

/* ================= receipts ================= */
function renderReceipts() {
  const today = todayIST(), day = state.receipts.filter(r => r.date === today && r.status !== "void");
  const sum = list => list.reduce((n, r) => n + Number(r.total || 0), 0);
  $("phToday").innerHTML = [["Receipts", day.length], ["Collected", inr(sum(day))], ["Cash", inr(sum(day.filter(r => r.payment?.mode === "cash")))], ["UPI / card", inr(sum(day.filter(r => r.payment?.mode !== "cash")))]].map(([l, v]) => `<div class="ph-kpi"><b>${esc(v)}</b><span>${l}</span></div>`).join("");
  const canVoid = can(state.role, "school.void");
  $("rRows").innerHTML = state.receipts.map(r => `<tr><td>${esc(r.receiptNo)}</td><td>${dmy(r.date)}</td><td>${esc(r.studentName)} <small>${esc(r.admissionNo)}</small></td><td>${esc(r.payment?.mode)}</td><td>${inr(r.total)}</td><td>${r.status === "void" ? '<span class="ph-tag bad">void</span>' : '<span class="ph-tag ok">paid</span>'}</td><td><button class="ph-btn ghost small" type="button" data-view="${esc(r.id)}">View</button> ${canVoid && r.status !== "void" ? `<button class="ph-btn ghost small" type="button" data-void="${esc(r.id)}">Void</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="ph-muted">No receipts yet.</td></tr>';
}
$("rRows").addEventListener("click", event => {
  const v = event.target.closest("[data-view]"); if (v) return showReceipt(state.receipts.find(r => r.id === v.dataset.view));
  const x = event.target.closest("[data-void]"); if (!x) return;
  const reason = prompt("Why is this receipt being voided? (the fees become due again)"); if (!reason) return;
  guarded(x, async () => { await api(`/receipts/${encodeURIComponent(x.dataset.void)}/void`, { reason }); notify("Receipt voided.", true); });
});
