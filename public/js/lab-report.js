// The printable report. It only renders what the server stored when the report was issued (never today's catalogue or settings),
// so a reprint is always identical to the original. "Save as PDF" is the browser's print dialog.
import { auth } from "./firebase.js?v=s2p-3f869ace932d";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-3f869ace932d";
import { sessionBusinessId } from "./counter-ui.js?v=s2p-3f869ace932d";
import { renderReportHtml, verifyUrl } from "./lab-report-core.js?v=s2p-3f869ace932d";
import { qrSvg } from "./lab-qr.js?v=s2p-3f869ace932d";

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search), orderId = params.get("o") || "";
let businessId = "";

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
    let qr = ""; try { qr = qrSvg(verifyUrl(location.origin, report.token), { module: 3 }); } catch { /* the report still prints without it */ }
    $("rpPaper").innerHTML = renderReportHtml(report.content, { reportNo: report.reportNo, revision: report.revision, issuedOn: report.issuedOn, qrSvg: qr, current: report.current });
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
$("rpPrint").addEventListener("click", () => window.print());
