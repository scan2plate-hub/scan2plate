/* Culture & sensitivity screens: the Culture tab (which tests are culture tests, the laboratory's own breakpoints and panels) and the entry form
   used on the bench. The server sanitises, interprets S/I/R from the laboratory's own breakpoints and checks everything again;
   this file only collects what the technician typed. Nothing clinical is pre-filled. */
import { CULTURE_RESULTS, COLONY_COUNT_UNITS, TESTING_METHODS, BREAKPOINT_STANDARDS, GRAM_REACTIONS, MARKER_VALUES, GRADES, matchPanels, SIR_DISPLAY } from "./lab-culture-core.js?v=s2p-47b788e24152";

export function initCulture({ $, esc, notify, api, guarded }) {
  let ref = null, form = null, rc = null;
  const opts = (list, sel, blank = "") => (blank === null ? "" : `<option value="">${esc(blank)}</option>`) + list.map(x => { const v = typeof x === "string" ? x : x.id, l = typeof x === "string" ? x : x.name || x.displayName; return `<option value="${esc(v)}" ${v === sel ? "selected" : ""}>${esc(l)}</option>`; }).join("");
  const loadRef = async force => { if (!ref || force) ref = await api("/culture/reference"); return ref; };
  const blankEntry = () => ({ specimenId: "", specimenName: "", cultureResult: "", colonyCount: "", colonyCountUnit: "", gramStain: "", pusCells: "", rbc: "", epithelialCells: "", otherFindings: "", resistanceMarkers: [], comments: "", organisms: [] });
  const blankDrug = (a, method) => ({ antibioticId: a?.id || "", antibioticName: a?.displayName || a?.name || "", testingMethod: method || "", micValue: "", micUnit: "", zoneDiameter: "", zoneUnit: "", sir: "", grade: "", comment: "" });

  /* ---------- the entry form (bench) ---------- */
  const SIR = ["", "S", "I", "R", "NA", "NT"];
  function draw() {
    const e = form.entry, ro = !form.editable ? "disabled" : "", spec = ref.specimens, orgs = ref.organisms;
    const field = (label, path, value, extra = "") => `<div><label>${esc(label)}</label><input data-p="${path}" value="${esc(value)}" maxlength="120" ${ro} ${extra} /></div>`;
    $("cPanel").innerHTML = `<div class="ph-grid three">
        <div><label>Specimen *</label><select data-p="specimenId" ${ro}>${opts(spec, e.specimenId, "Choose…")}</select></div>
        <div><label>Culture result *</label><select data-p="cultureResult" ${ro}>${opts(CULTURE_RESULTS, e.cultureResult, "Choose…")}</select></div>
        ${field("Colony count", "colonyCount", e.colonyCount)}
        <div><label>Colony count unit</label><select data-p="colonyCountUnit" ${ro}>${opts(COLONY_COUNT_UNITS, e.colonyCountUnit, "")}</select></div>
        ${field("Gram stain", "gramStain", e.gramStain)}${field("Pus cells", "pusCells", e.pusCells)}${field("RBC", "rbc", e.rbc)}${field("Epithelial cells", "epithelialCells", e.epithelialCells)}${field("Other findings", "otherFindings", e.otherFindings)}
      </div>
      ${e.organisms.map((o, i) => `<div class="ph-card" style="margin:10px 0"><div class="ph-inline"><label>Organism</label><select data-p="organisms.${i}.organismId" ${ro}>${opts(orgs, o.organismId, "Choose…")}</select>
        ${o.organismId ? "" : `<input data-p="organisms.${i}.organismName" placeholder="…or type the organism" value="${esc(o.organismName)}" maxlength="100" ${ro} />`}
        ${form.editable ? `<button class="ph-btn ghost small" type="button" data-c-panel="${i}">Load a panel</button><button class="ph-btn ghost small" type="button" data-c-delorg="${i}">Remove organism</button>` : ""}</div>
        <div class="ph-scroll"><table class="ph-table"><thead><tr><th>Antibiotic</th><th>Method</th><th>MIC</th><th>Zone (mm)</th><th>Result</th><th>Grade</th><th></th></tr></thead><tbody>
        ${o.sensitivities.map((s, j) => `<tr><td>${esc(s.antibioticName || s.antibioticId)}${s.auto ? ' <small class="ph-tag ok" title="Worked out from your breakpoint">auto</small>' : ""}${s.overridden ? ' <small class="ph-tag warn" title="Your choice differs from what your breakpoint gives">changed</small>' : ""}</td>
          <td><select data-p="organisms.${i}.sensitivities.${j}.testingMethod" ${ro}>${opts(TESTING_METHODS, s.testingMethod, "")}</select></td>
          <td><input data-p="organisms.${i}.sensitivities.${j}.micValue" value="${esc(s.micValue)}" size="6" maxlength="12" ${ro} aria-label="MIC" /></td>
          <td><input data-p="organisms.${i}.sensitivities.${j}.zoneDiameter" value="${esc(s.zoneDiameter)}" size="4" inputmode="decimal" ${ro} aria-label="Zone diameter" /></td>
          <td><select data-p="organisms.${i}.sensitivities.${j}.sir" ${ro}>${SIR.map(v => `<option value="${v}" ${v === s.sir ? "selected" : ""}>${esc(v ? `${v} ${SIR_DISPLAY[v]}` : "—")}</option>`).join("")}</select></td>
          <td><select data-p="organisms.${i}.sensitivities.${j}.grade" ${ro}>${opts(GRADES.slice(1), s.grade, "")}</select></td>
          <td>${form.editable ? `<button class="ph-btn ghost small" type="button" data-c-deldrug="${i}.${j}" aria-label="Remove antibiotic">×</button>` : ""}</td></tr>`).join("")}</tbody></table></div>
        ${form.editable ? `<div class="ph-inline"><select data-c-adddrug="${i}" aria-label="Add an antibiotic">${opts(ref.antibiotics.filter(a => !o.sensitivities.some(s => s.antibioticId === a.id)), "", "Add an antibiotic…")}</select></div>` : ""}
        <div><label>Comment on this organism</label><input data-p="organisms.${i}.comments" value="${esc(o.comments)}" maxlength="300" ${ro} /></div></div>`).join("")}
      ${form.editable && e.organisms.length < 6 ? '<div class="ph-actions"><button class="ph-btn ghost" type="button" id="cAddOrg">Add an organism</button></div>' : ""}
      <div class="ph-grid three">${(e.resistanceMarkers.length ? e.resistanceMarkers : []).map((m, k) => `<div><label>${esc(m.name)}</label><select data-p="resistanceMarkers.${k}.value" ${ro}>${opts(MARKER_VALUES, m.value, null)}</select></div>`).join("")}</div>
      ${form.editable ? '<div class="ph-inline"><input id="cMarkerName" placeholder="Add a resistance marker (for example ESBL)" maxlength="40" aria-label="Marker name" /><button class="ph-btn ghost small" type="button" id="cAddMarker">Add marker</button></div>' : ""}
      <div><label>Comments for the report</label><textarea data-p="comments" maxlength="500" rows="2" ${ro}>${esc(e.comments)}</textarea></div>
      <p class="ph-muted">S, I and R are filled from <strong>your laboratory's own breakpoints</strong> where you have entered one for that organism, antibiotic and method. Otherwise choose the result yourself. A choice that differs from your breakpoint is kept and marked "changed".</p>`;
  }
  const setPath = (obj, path, value) => { const k = path.split("."); let o = obj; for (let i = 0; i < k.length - 1; i++) o = o[k[i]]; o[k[k.length - 1]] = value; };
  $("cPanel").addEventListener("input", event => { const p = event.target.dataset?.p; if (p && form && event.target.tagName !== "SELECT") setPath(form.entry, p, event.target.value); });
  $("cPanel").addEventListener("change", event => {
    const el = event.target, p = el.dataset?.p; if (!form) return;
    if (el.dataset.cAdddrug !== undefined) { const i = Number(el.dataset.cAdddrug), a = ref.antibiotics.find(x => x.id === el.value); if (a) form.entry.organisms[i].sensitivities.push(blankDrug(a)); return draw(); }
    if (!p) return;
    setPath(form.entry, p, el.value);
    if (p === "specimenId") form.entry.specimenName = ref.specimens.find(s => s.id === el.value)?.name || "";
    if (/organisms\.\d+\.organismId$/.test(p)) { const o = form.entry.organisms[Number(p.split(".")[1])]; o.organismName = ref.organisms.find(x => x.id === el.value)?.name || ""; draw(); }
  });
  $("cPanel").addEventListener("click", event => {
    if (!form) return; const b = event.target.closest("button"); if (!b) return;
    const e = form.entry;
    if (b.id === "cAddOrg") { e.organisms.push({ organismId: "", organismName: "", comments: "", sensitivities: [] }); draw(); }
    else if (b.id === "cAddMarker") { const name = $("cMarkerName").value.trim(); if (name && !e.resistanceMarkers.some(m => m.name.toLowerCase() === name.toLowerCase())) e.resistanceMarkers.push({ name, value: "Not Tested" }); draw(); }
    else if (b.dataset.cDelorg !== undefined) { e.organisms.splice(Number(b.dataset.cDelorg), 1); draw(); }
    else if (b.dataset.cDeldrug !== undefined) { const [i, j] = b.dataset.cDeldrug.split(".").map(Number); e.organisms[i].sensitivities.splice(j, 1); draw(); }
    else if (b.dataset.cPanel !== undefined) {
      const o = e.organisms[Number(b.dataset.cPanel)], gram = ref.organisms.find(x => x.id === o.organismId)?.gramReaction || "";
      const found = matchPanels(ref.panels, { specimenId: e.specimenId, organismId: o.organismId, gramReaction: gram });
      if (!found.length) return notify("No panel of yours matches this specimen and organism. Add one in the Culture tab; nothing is chosen for you.");
      const have = new Set(o.sensitivities.map(s => s.antibioticId)); let added = 0;
      for (const id of new Set(found.flatMap(p => p.antibioticIds))) { const a = ref.antibiotics.find(x => x.id === id); if (a && !have.has(id)) { o.sensitivities.push(blankDrug(a)); added++; } }
      notify(added ? `${added} antibiotic(s) added from your panel${found.length > 1 ? "s" : ""}.` : "Every antibiotic of the matching panel is already listed.", true); draw();
    }
  });

  /* bench hooks */
  const isCulture = async testId => (await loadRef()).cultureTestIds.includes(testId);
  async function show(rcIn, testId) {
    rc = rcIn; await loadRef(true);
    const d = await api(`/orders/${encodeURIComponent(rc.orderId)}/culture/${encodeURIComponent(testId)}`);
    form = { entry: { ...blankEntry(), ...(d.culture || {}) }, editable: d.canEnter };
    form.entry.organisms = (form.entry.organisms || []).map(o => ({ organismId: "", organismName: "", comments: "", ...o, sensitivities: (o.sensitivities || []).map(s => ({ ...blankDrug(), ...s })) }));
    $("cPanel").hidden = false; draw();
    return d;
  }
  const hide = () => { form = null; $("cPanel").hidden = true; $("cPanel").innerHTML = ""; };
  const setEditable = value => { if (form) { form.editable = value; draw(); } };
  const entry = () => form?.entry;

  /* ---------- the Culture tab: culture tests, breakpoints, panels ---------- */
  let setup = { tests: [], breakpoints: [], panels: [] };
  const name = (list, id) => list.find(x => x.id === id)?.name || list.find(x => x.id === id)?.displayName || id;
  async function openSetup() {
    const [r, t, b, p] = await Promise.all([loadRef(true), api("/culture/tests"), api("/culture/breakpoints"), api("/culture/panels")]);
    setup = { tests: t.tests, breakpoints: b.breakpoints, panels: p.panels };
    $("cuTests").innerHTML = setup.tests.map(x => `<label class="ph-check"><input type="checkbox" data-cu-test="${esc(x.id)}" ${x.culture ? "checked" : ""}> ${esc(x.name)}${x.code ? ` <small>${esc(x.code)}</small>` : ""}</label>`).join("") || '<p class="ph-muted">Add tests in the Test catalogue first.</p>';
    $("bpOrg").innerHTML = opts(r.organisms, "", "Organism…"); $("bpAb").innerHTML = opts(r.antibiotics.map(a => ({ id: a.id, name: a.displayName })), "", "Antibiotic…");
    $("bpMethod").innerHTML = opts(TESTING_METHODS, "", "Method…"); $("bpStd").innerHTML = opts(BREAKPOINT_STANDARDS, "", "Standard…");
    $("pnSpec").innerHTML = opts(r.specimens, "", "Any specimen"); $("pnOrg").innerHTML = opts(r.organisms, "", "Any organism"); $("pnGram").innerHTML = opts(GRAM_REACTIONS, "", "Any Gram reaction");
    $("pnAbs").innerHTML = r.antibiotics.map(a => `<label class="ph-check"><input type="checkbox" value="${esc(a.id)}"> ${esc(a.displayName)}</label>`).join("");
    drawTables(r);
  }
  function drawTables(r) {
    $("bpRows").innerHTML = setup.breakpoints.map(b => `<tr${b.isActive ? "" : ' style="opacity:.55"'}><td>${esc(name(r.organisms, b.organismId))}</td><td>${esc(name(r.antibiotics, b.antibioticId))}</td><td>${esc(b.testingMethod)}</td><td>${esc(b.standard)} ${esc(b.standardVersion)}</td><td>${b.micSMax !== null ? `S ≤ ${esc(b.micSMax)}, R ≥ ${esc(b.micRMin)} ${esc(b.micUnit)}` : ""}${b.zoneSMin !== null ? ` Zone S ≥ ${esc(b.zoneSMin)}, R ≤ ${esc(b.zoneRMax)} ${esc(b.zoneUnit)}` : ""}</td><td><button class="ph-btn ghost small" type="button" data-bp-active="${esc(b.id)}" data-on="${b.isActive ? "0" : "1"}">${b.isActive ? "Turn off" : "Turn on"}</button></td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">None yet. Nothing is interpreted automatically until you add your own.</td></tr>';
    $("pnRows").innerHTML = setup.panels.map(p => `<tr${p.isActive ? "" : ' style="opacity:.55"'}><td>${esc(p.name)}</td><td>${esc([p.specimenId && name(r.specimens, p.specimenId), p.organismId && name(r.organisms, p.organismId), p.gramReaction].filter(Boolean).join(" · ") || "Any")}</td><td>${esc(p.antibioticIds.map(id => name(r.antibiotics, id)).join(", "))}</td><td><button class="ph-btn ghost small" type="button" data-pn-active="${esc(p.id)}" data-on="${p.isActive ? "0" : "1"}">${p.isActive ? "Turn off" : "Turn on"}</button></td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">None yet.</td></tr>';
  }
  $("cuTests").addEventListener("change", event => { const c = event.target.closest("[data-cu-test]"); if (c) guarded(c, async () => { await api(`/culture/tests/${encodeURIComponent(c.dataset.cuTest)}`, { culture: c.checked }); ref = null; notify(c.checked ? "Now a culture test." : "No longer a culture test.", true); }); });
  $("bpForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
    await api("/culture/breakpoints", { organismId: $("bpOrg").value, antibioticId: $("bpAb").value, testingMethod: $("bpMethod").value, standard: $("bpStd").value, standardVersion: $("bpVer").value, micSMax: $("bpSMax").value, micRMin: $("bpRMin").value, zoneSMin: $("bpZS").value, zoneRMax: $("bpZR").value });
    notify("Breakpoint saved.", true); await openSetup();
  }); });
  $("pnForm").addEventListener("submit", event => { event.preventDefault(); guarded(event.submitter, async () => {
    await api("/culture/panels", { name: $("pnName").value, specimenId: $("pnSpec").value, organismId: $("pnOrg").value, gramReaction: $("pnGram").value, antibioticIds: [...$("pnAbs").querySelectorAll("input:checked")].map(i => i.value) });
    $("pnForm").reset(); notify("Panel saved.", true); await openSetup();
  }); });
  $("bpRows").addEventListener("click", event => { const b = event.target.closest("[data-bp-active]"); if (b) guarded(b, async () => { await api(`/culture/breakpoints/${encodeURIComponent(b.dataset.bpActive)}/active`, { active: b.dataset.on === "1" }); await openSetup(); }); });
  $("pnRows").addEventListener("click", event => { const b = event.target.closest("[data-pn-active]"); if (b) guarded(b, async () => { await api(`/culture/panels/${encodeURIComponent(b.dataset.pnActive)}/active`, { active: b.dataset.on === "1" }); await openSetup(); }); });

  return { isCulture, show, hide, entry, setEditable, openSetup, refresh: () => { ref = null; } };
}
