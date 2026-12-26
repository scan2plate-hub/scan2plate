/* Report design screen: the laboratory's own name, contact lines, logo, signatories and footer. The server validates it all again. */
import { MAX_SIGNATORIES, MAX_LOGO_CHARS, REPORT_TEMPLATES, PAPER_SIZES, normaliseDesign, renderReportHtml } from "./lab-report-core.js?v=s2p-8eea3849a4f8";

export function initDesign({ $, esc, notify, api, guarded }) {
  const ui = { logo: "", loaded: false };
  const sigHtml = (s = {}) => `<div class="lab-sig" data-id="${esc(s.id || "")}">
    <div><label>Name *</label><input data-f="name" maxlength="80" value="${esc(s.name || "")}" /></div>
    <div><label>Qualification</label><input data-f="qualification" maxlength="100" value="${esc(s.qualification || "")}" /></div>
    <div><label>Designation</label><input data-f="designation" maxlength="60" value="${esc(s.designation || "")}" /></div>
    <div><label>Registration no.</label><input data-f="regNo" maxlength="40" value="${esc(s.regNo || "")}" /></div>
    <button type="button" class="lab-x" data-del aria-label="Remove this signatory">×</button></div>`;
  for (const t of REPORT_TEMPLATES) $("dTpl").add(new Option(t.name, t.id));
  for (const [id, p] of Object.entries(PAPER_SIZES)) $("dPaper").add(new Option(p.label, id));
  const designValues = () => ({ template: $("dTpl").value, paper: $("dPaper").value, fontSize: $("dFs").value, accent: $("dAccent").value, reportPrefix: $("dPrefix").value, letterheadSpace: $("dSpace").value, showQr: $("dQr").checked, showLetterhead: $("dHead").checked });
  const note = () => { $("dTplNote").textContent = REPORT_TEMPLATES.find(t => t.id === $("dTpl").value)?.description || ""; };
  $("dTpl").addEventListener("change", note);
  // Obviously made-up sample (not a real patient, not clinical values) so the layout can be judged before issuing anything.
  const SAMPLE = () => ({
    lab: { name: $("dName").value || "Your laboratory name", address: $("dAddr").value, phone: $("dPhone").value, email: $("dEmail").value, website: $("dWeb").value, accreditation: $("dAcc").value, footerNote: $("dFoot").value, logo: ui.logo },
    patient: { name: "SAMPLE PATIENT", labNo: "SAMPLE-001", gender: "Female", age: "30 Y", referredBy: "Dr Sample" },
    order: { sampleNo: "S-0001", date: "2026-01-05", samples: [{ accession: "S-0001", type: "blood" }] },
    tests: [{ name: "Sample test A", remarks: "", approvedOn: "", rows: [{ name: "Item one", value: "12.3", unit: "units", range: "10 – 20", flag: "", flagged: false, critical: false, heading: "" }, { name: "Item two", value: "25.0", unit: "units", range: "10 – 20", flag: "H", flagged: true, critical: false, heading: "" }, { name: "Item three", value: "3.1", unit: "units", range: "5 – 9", flag: "LL", flagged: true, critical: true, heading: "" }] }],
    pending: [], signatory: { name: ($("dSigs").querySelector('[data-f="name"]')?.value) || "Authorised signatory", qualification: "", designation: "", regNo: "" }
  });
  $("dPreviewBtn").addEventListener("click", () => { $("dPreview").innerHTML = renderReportHtml(SAMPLE(), { reportNo: `${normaliseDesign(designValues()).reportPrefix}/2026-27/000001`, revision: 1, issuedOn: "05 Jan 2026", qrSvg: '<svg viewBox="0 0 10 10" width="100" height="100"><rect width="10" height="10" fill="#ddd"/><text x="1" y="6" font-size="2.5">QR</text></svg>', current: true, design: designValues() }); $("dPreview").scrollIntoView({ behavior: "smooth", block: "nearest" }); });
  const preview = () => { $("dLogoPreview").innerHTML = ui.logo ? `<img src="${esc(ui.logo)}" alt="Logo preview">` : ""; };

  async function load() {
    try {
      const { settings } = await api("/settings/report");
      $("dName").value = settings.labName || ""; $("dPhone").value = settings.phone || ""; $("dEmail").value = settings.email || ""; $("dWeb").value = settings.website || "";
      $("dAcc").value = settings.accreditation || ""; $("dAddr").value = settings.address || ""; $("dFoot").value = settings.footerNote || ""; $("dTwo").checked = settings.twoPersonApproval === true;
      const d = normaliseDesign(settings); $("dTpl").value = d.template; $("dPaper").value = d.paper; $("dFs").value = d.fontSize; $("dAccent").value = d.accent; $("dPrefix").value = d.reportPrefix; $("dSpace").value = d.letterheadSpace; $("dQr").checked = d.showQr; $("dHead").checked = d.showLetterhead; note();
      ui.logo = settings.logo || ""; preview();
      $("dSigs").innerHTML = (settings.signatories || []).map(sigHtml).join(""); ui.loaded = true;
    } catch (error) { notify(`Could not load the report design: ${error.message}`); }
  }
  $("dLogo").addEventListener("change", () => {
    const file = $("dLogo").files[0]; if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) { $("dLogo").value = ""; return notify("Choose a PNG or JPEG image."); }
    if (file.size > 100_000) { $("dLogo").value = ""; return notify("That image is too large. Use one under about 100 KB."); }
    const reader = new FileReader();
    reader.onload = () => { if (String(reader.result).length > MAX_LOGO_CHARS) return notify("That image is too large."); ui.logo = String(reader.result); preview(); };
    reader.readAsDataURL(file);
  });
  $("dLogoClear").addEventListener("click", () => { ui.logo = ""; $("dLogo").value = ""; preview(); });
  $("dAddSig").addEventListener("click", () => { if ($("dSigs").children.length >= MAX_SIGNATORIES) return notify(`At most ${MAX_SIGNATORIES} signatories.`); $("dSigs").insertAdjacentHTML("beforeend", sigHtml()); $("dSigs").lastElementChild.querySelector("input").focus(); });
  $("dSigs").addEventListener("click", event => { const b = event.target.closest("[data-del]"); if (b) b.closest(".lab-sig").remove(); });
  $("dForm").addEventListener("submit", event => {
    event.preventDefault();
    const signatories = [...$("dSigs").querySelectorAll(".lab-sig")].map(el => ({ id: el.dataset.id, ...Object.fromEntries([...el.querySelectorAll("[data-f]")].map(i => [i.dataset.f, i.value])) }));
    guarded(event.submitter, async () => {
      await api("/settings/report", { labName: $("dName").value, phone: $("dPhone").value, email: $("dEmail").value, website: $("dWeb").value, accreditation: $("dAcc").value, address: $("dAddr").value, footerNote: $("dFoot").value, logo: ui.logo, ...designValues(), signatories, twoPersonApproval: $("dTwo").checked });
      notify("Report design saved.", true); await load();
    });
  });
  return { load };
}
