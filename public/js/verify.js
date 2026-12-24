// Public report check. No sign-in, no cookies, no storage: it reads a token from the link and asks the server one question.
const API = "https://scan2plate.onrender.com";
const box = document.getElementById("vfResult");
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const token = new URLSearchParams(location.search).get("t") || "";

function show(kind, title, body) { box.className = `vf-${kind}`; box.innerHTML = `<h1>${esc(title)}</h1>${body}`; }
(async () => {
  if (!/^[a-f0-9]{32}$/.test(token)) return show("bad", "This link is not valid", "<p>The report code is missing or damaged. Scan the QR code on the report again.</p>");
  try {
    const response = await fetch(`${API}/api/lab-verify/${token}`, { cache: "no-store" });
    if (response.status === 404) return show("bad", "No such report", "<p>We could not find a report with this code. It may be a mistyped link, or the report may not be genuine. Please contact the laboratory.</p>");
    if (!response.ok) throw new Error("service");
    const r = await response.json();
    const rows = `<dl><div><dt>Laboratory</dt><dd>${esc(r.labName)}</dd></div><div><dt>Report no.</dt><dd>${esc(r.reportNo)}${r.revision > 1 ? ` (revision ${esc(r.revision)})` : ""}</dd></div><div><dt>Issued on</dt><dd>${esc(r.issuedOn)}</dd></div></dl>`;
    if (r.current) show("ok", "This report is genuine", `${rows}<p>This is the latest issued version of the report.</p>`);
    else show("warn", "Genuine, but replaced", `${rows}<p>This report was issued by the laboratory, but a newer revision (revision ${esc(r.supersededByRevision)}) has replaced it. Ask the laboratory for the current report.</p>`);
  } catch { show("bad", "Could not check right now", "<p>The check service is not reachable. Please try again in a few minutes.</p>"); }
})();
