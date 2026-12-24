/* Report design screen: the laboratory's own name, contact lines, logo, signatories and footer. The server validates it all again. */
import { MAX_SIGNATORIES, MAX_LOGO_CHARS } from "./lab-report-core.js?v=s2p-93757c271fbd";

export function initDesign({ $, esc, notify, api, guarded }) {
  const ui = { logo: "", loaded: false };
  const sigHtml = (s = {}) => `<div class="lab-sig" data-id="${esc(s.id || "")}">
    <div><label>Name *</label><input data-f="name" maxlength="80" value="${esc(s.name || "")}" /></div>
    <div><label>Qualification</label><input data-f="qualification" maxlength="100" value="${esc(s.qualification || "")}" /></div>
    <div><label>Designation</label><input data-f="designation" maxlength="60" value="${esc(s.designation || "")}" /></div>
    <div><label>Registration no.</label><input data-f="regNo" maxlength="40" value="${esc(s.regNo || "")}" /></div>
    <button type="button" class="lab-x" data-del aria-label="Remove this signatory">×</button></div>`;
  const preview = () => { $("dLogoPreview").innerHTML = ui.logo ? `<img src="${esc(ui.logo)}" alt="Logo preview">` : ""; };

  async function load() {
    try {
      const { settings } = await api("/settings/report");
      $("dName").value = settings.labName || ""; $("dPhone").value = settings.phone || ""; $("dEmail").value = settings.email || ""; $("dWeb").value = settings.website || "";
      $("dAcc").value = settings.accreditation || ""; $("dAddr").value = settings.address || ""; $("dFoot").value = settings.footerNote || ""; $("dTwo").checked = settings.twoPersonApproval === true;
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
      await api("/settings/report", { labName: $("dName").value, phone: $("dPhone").value, email: $("dEmail").value, website: $("dWeb").value, accreditation: $("dAcc").value, address: $("dAddr").value, footerNote: $("dFoot").value, logo: ui.logo, signatories, twoPersonApproval: $("dTwo").checked });
      notify("Report design saved.", true); await load();
    });
  });
  return { load };
}
