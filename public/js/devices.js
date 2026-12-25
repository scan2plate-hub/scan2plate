import { auth } from "./firebase.js?v=s2p-91f10b48200f";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-91f10b48200f";
import { can } from "./rbac.js?v=s2p-91f10b48200f";
import { isOnline } from "./bridge-core.js?v=s2p-91f10b48200f";
import { $, esc, notify, sessionBusinessId } from "./counter-ui.js?v=s2p-91f10b48200f";

const state = { businessId: sessionBusinessId(), role: "", busy: false, timer: null };
const STATUS = { queued: "Waiting", sent: "Sent to computer", done: "Printed", failed: "Failed", expired: "Expired (not collected)", unconfirmed: "Not confirmed: check the printer before reprinting" };

async function api(method, path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/bridge/${encodeURIComponent(state.businessId)}${path}`, {
    method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined
  });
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

async function load() {
  const { devices, jobs, now } = await api("GET", "/devices");
  const live = devices.filter(d => !d.revoked);
  $("devEmpty").hidden = live.length > 0;
  $("devRows").innerHTML = live.map(d => {
    const online = isOnline(d, now);
    const printers = d.printers.length ? d.printers.map(p => `<span class="ph-pill" style="background:#334155">${esc(p.name)}</span> ${can(state.role, "bridge.print") && online ? `<button class="ph-btn small ghost" data-test="${esc(d.id)}|${esc(p.id)}" type="button">Print test slip</button>` : ""}`).join("<br>") : '<span class="ph-muted">None reported yet</span>';
    return `<tr><td>${esc(d.name)}<br><span class="ph-muted">v${esc(d.version || "?")}</span></td><td>${online ? "<strong style=\"color:#15803d\">Online</strong>" : "<span class=\"ph-muted\">Offline</span>"}</td><td>${printers}</td><td>${can(state.role, "bridge.manage") ? `<button class="ph-btn small danger" data-revoke="${esc(d.id)}" type="button">Disconnect</button>` : ""}</td></tr>`;
  }).join("");
  const nameOf = id => (devices.find(d => d.id === id)?.name) || "Computer";
  $("jobEmpty").hidden = jobs.length > 0;
  $("jobRows").innerHTML = jobs.map(j => `<tr><td>${esc(new Date(j.queuedAtMs).toLocaleString("en-IN"))}</td><td>${esc(j.kind === "test" ? "Test slip" : "Receipt")}</td><td>${esc(nameOf(j.deviceId))} / ${esc(j.printerId)}</td><td>${esc(STATUS[j.status] || j.status)}${j.error ? `<br><span class="ph-muted">${esc(j.error)}</span>` : ""}</td></tr>`).join("");
}

$("pairBtn").addEventListener("click", event => guarded(event.currentTarget, async () => {
  const { code, expiresInSeconds } = await api("POST", "/pairing", {});
  const box = $("pairBox"); box.hidden = false;
  box.innerHTML = `<p>On the shop computer, run this within ${Math.round(expiresInSeconds / 60)} minutes (one use only):</p><pre style="background:#111;color:#fff;padding:12px;border-radius:10px;overflow:auto">node bridge/agent.mjs pair ${esc(code)} --name "Counter PC"</pre><p class="ph-muted">Then add your printer and start it: see <code>docs/BRIDGE.md</code>.</p>`;
}));

document.addEventListener("click", event => {
  const t = event.target.closest("[data-test]"), r = event.target.closest("[data-revoke]");
  if (t) { const [deviceId, printerId] = t.dataset.test.split("|"); guarded(t, async () => { await api("POST", "/jobs", { kind: "test", deviceId, printerId }); notify("Test slip queued. Look at the printer: it only counts as working if paper comes out.", true); await load(); }); }
  if (r && confirm("Disconnect this computer? It will stop printing until it is paired again.")) guarded(r, async () => { await api("POST", `/devices/${encodeURIComponent(r.dataset.revoke)}/revoke`, {}); notify("Computer disconnected.", true); await load(); });
});

onAuthStateChanged(auth, async user => {
  if (!user) return window.location.assign("./login.html");
  if (!state.businessId) return window.location.replace("./my-businesses.html");
  try {
    const token = await user.getIdToken();
    const me = await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => ({}));
    const mine = (me.businesses || []).find(b => b.id === state.businessId);
    state.role = mine?.role || "";
    $("phRole").textContent = state.role ? ` · ${state.role}` : "";
    if (!can(state.role, "bridge.print")) return notify("You do not have access to devices and printers.");
    $("pairBtn").hidden = !can(state.role, "bridge.manage");
    await load();
    state.timer = setInterval(() => load().catch(() => {}), 10000);
  } catch (error) { notify(error.message); }
});
