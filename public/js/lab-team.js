/* Team tab (owner and administrators): who works in this laboratory and what each laboratory role may do.
   The role table is generated from the same permission definitions the server enforces, so it cannot drift from them. */
import { LAB_ROLES, LAB_ROLE_LABEL, LAB_PERMISSIONS, LAB_PERMISSION_LABEL, labCan } from "./rbac.js?v=s2p-4e5e8e9d27b6";

export function initTeam({ $, esc, notify, api, guarded, getBusiness, labRoleName }) {
  const ui = { members: [] };
  const ROLE_CHOICES = [...LAB_ROLES, "admin"];
  $("tmRole").innerHTML = ROLE_CHOICES.map(r => `<option value="${r}">${esc(LAB_ROLE_LABEL[r])}</option>`).join("");
  $("tmMatrix").innerHTML = `<table class="ph-table"><thead><tr><th>Can…</th>${[...LAB_ROLES, "admin"].map(r => `<th>${esc(LAB_ROLE_LABEL[r])}</th>`).join("")}</tr></thead><tbody>${LAB_PERMISSIONS.map(p => `<tr><td>${esc(LAB_PERMISSION_LABEL[p])}</td>${LAB_ROLES.map(r => `<td>${labCan("staff", r, p) ? "✓" : "—"}</td>`).join("")}<td>✓</td></tr>`).join("")}</tbody></table><p class="ph-muted">The owner has every permission. Only the owner can add or remove an administrator.</p>`;

  function draw() {
    const owner = getBusiness()?.role === "owner";
    $("tmRows").innerHTML = ui.members.filter(m => m.status !== "removed").map(m => `<tr><td>${esc(m.email || m.uid)}</td><td>${esc(labRoleName(m.role, m.labRole))}${m.labRole ? "" : ' <small class="ph-muted">(platform role)</small>'}</td><td>${m.role === "admin" && !owner ? "" : `<button class="ph-btn ghost small" type="button" data-remove="${esc(m.uid)}">Remove</button>`}</td></tr>`).join("") || '<tr><td colspan="3" class="ph-muted">Only the owner so far.</td></tr>';
  }
  async function load() {
    try { ui.members = (await api("/members")).members; draw(); } catch (error) { notify(`Could not load the team: ${error.message}`); }
  }
  $("tmForm").addEventListener("submit", event => {
    event.preventDefault();
    const role = $("tmRole").value, body = { email: $("tmEmail").value, name: $("tmName").value, ...(role === "admin" ? { role: "admin" } : { labRole: role }) };
    guarded(event.submitter, async () => { await api("/members", body); $("tmEmail").value = ""; $("tmName").value = ""; notify("Saved. They can open the laboratory from My businesses.", true); await load(); });
  });
  $("tmRows").addEventListener("click", event => {
    const b = event.target.closest("[data-remove]"); if (!b) return;
    if (!confirm("Remove this person? They lose access to this laboratory straight away.")) return;
    guarded(b, async () => { await api(`/members/${encodeURIComponent(b.dataset.remove)}`, undefined, "DELETE"); notify("Removed.", true); await load(); });
  });
  return { load };
}
