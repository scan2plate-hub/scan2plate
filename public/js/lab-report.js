// The printable report. It only renders what the server stored when the report was issued (never today's catalogue or settings),
// so a reprint is always identical to the original. "Save as PDF" is the browser's print dialog.
import { auth } from "./firebase.js?v=s2p-47b788e24152";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-47b788e24152";
import { sessionBusinessId } from "./counter-ui.js?v=s2p-47b788e24152";
import { renderReportHtml, verifyUrl, REPORT_TEMPLATES, PAPER_SIZES, normaliseDesign } from "./lab-report-core.js?v=s2p-47b788e24152";
import { qrSvg } from "./lab-qr.js?v=s2p-47b788e24152";

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search), orderId = params.get("o") || "";
let businessId = "", current = null;
// The page size for printing follows the chosen paper (the layout and paper are presentation only: the issued results never change).
const pageStyle = document.head.appendChild(document.createElement("style"));
for (const t of REPORT_TEMPLATES) $("rpTpl").add(new Option(t.name, t.id, false, false));
for (const [id, p] of Object.entries(PAPER_SIZES)) $("rpPaper2").add(new Option(p.label, id));
function draw() {
  if (!current) return;
  const design = normaliseDesign({ ...current.design, template: $("rpTpl").value, paper: $("rpPaper2").value });
  let qr = ""; try { qr = qrSvg(verifyUrl(location.origin, current.token), { module: 3 }); } catch { /* the report still prints without it */ }
  $("rpPaper").innerHTML = renderReportHtml(current.content, { reportNo: current.reportNo, revision: current.revision, issuedOn: current.issuedOn, qrSvg: qr, current: current.current, design });
  pageStyle.textContent = `@media print{@page{size:${design.paper === "Letter" ? "letter" : design.paper};margin:10mm}}`;
}

async function api(path) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/lab/${encodeURIComponent(businessId)}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function show(revision) {
  $("rpMsg").textContent = "Loading the report…"; $("rpPaper").innerHTML = "";
  try {
    const { report } = await api(`/orders/${encodeURIComponent(orderId)}/reports/${revision}`);
    current = report; const d = normaliseDesign(report.design); $("rpTpl").value = d.template; $("rpPaper2").value = d.paper; draw();
    $("rpMsg").textContent = ""; document.title = `Report ${report.reportNo}`;
  } catch (error) { $("rpMsg").textContent = error.message; }
}
onAuthStateChanged(auth, async user => {
  if (!user) return location.replace("./my-businesses.html");
  businessId = sessionBusinessId();
  if (!businessId || !orderId) { $("rpMsg").textContent = "Open a report from the laboratory screen."; return; }
  try {
    const { reports } = await api(`/orders/${encodeURIComponent(orderId)}/reports`);
    if (!reports.length) { $("rpMsg").textContent = "No report has been issued for this order yet."; return; }
    $("rpRev").innerHTML = reports.map(r => `<option value="${r.revision}">${r.revision}${r.current ? " (current)" : ""}</option>`).join("");
    const wanted = Number(params.get("n")) || reports[reports.length - 1].revision;
    $("rpRev").value = String(wanted); show(wanted);
  } catch (error) { $("rpMsg").textContent = error.message; }
});
$("rpRev").addEventListener("change", () => show($("rpRev").value));
$("rpTpl").addEventListener("change", draw); $("rpPaper2").addEventListener("change", draw);
$("rpPrint").addEventListener("click", () => window.print());
