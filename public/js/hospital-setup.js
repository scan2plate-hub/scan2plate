/* First-run checklist and the hospital's own details. The details are printed on documents as typed; nothing here verifies them. */
export function initSetup({ $, esc, notify, api, guarded, getState }) {
  const box = { "suType": "establishmentType", "suReg": "registrationNumber", "suAuth": "registrationAuthority", "suGstin": "gstin", "suBeds": "declaredBeds", "suContact": "contactName", "suPhone": "contactPhone", "suEmerg": "emergencyPhone", "suFoot": "printFooter" };
  async function loadProfile() { try { getState().profile = (await api("/profile")).profile; } catch { getState().profile = null; } return getState().profile; }
  async function load() {
    try {
      const r = await api("/setup"); getState().profile = r.profile;
      $("suSteps").innerHTML = r.steps.map(s => `<li style="padding:6px 0;border-bottom:1px solid #eee"><b style="color:${s.done ? "#37b24d" : "#d87f12"}">${s.done ? "✓ Done" : s.required ? "● To do" : "○ Optional"}</b> &nbsp; <b>${esc(s.label)}</b><br><small>${esc(s.hint)}</small></li>`).join("");
      $("suCount").textContent = `${r.done} of ${r.total} steps done`;
      $("suReady").textContent = r.ready ? "The essentials are in place: you can register patients and book OPD visits." : "Finish the steps marked To do before patients are registered.";
      const p = r.profile || {}; for (const [id, key] of Object.entries(box)) $(id).value = p[key] ?? (key === "declaredBeds" ? "" : key === "establishmentType" ? "hospital" : "");
      if (!p.declaredBeds) $("suBeds").value = "";
    } catch (error) { notify(`Could not load setup: ${error.message}`); }
  }
  $("suForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => { await api("/setup/profile", Object.fromEntries(Object.entries(box).map(([id, key]) => [key, $(id).value]))); notify("Details saved."); await load(); });
  });
  return { load, loadProfile };
}
