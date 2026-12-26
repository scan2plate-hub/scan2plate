/* Laboratory test catalogue screens: list with search and paging, the test form with its parameter and range editor,
   the import card, and profiles. The rules live in lab-catalogue-core.js (shared with the server, which enforces them). */
import { ageToDays, prepareImport, parseCsv, MAX_AGE_DAYS, MAX_PARAMETERS, MAX_RANGES } from "./lab-catalogue-core.js?v=s2p-47b788e24152";

const PAGE = 50;

export function initCatalogue({ $, esc, inr, notify, api, guarded, getTests, canManage }) {
  const ui = { limit: PAGE, timer: null, profiles: [], importRows: null, checked: false, profPick: new Set() };

  /* ---------- list: debounced search, category filter, paging ---------- */
  const matches = t => {
    const q = $("tFilter").value.trim().toLowerCase(), cat = $("tCatFilter").value;
    return (!cat || (t.category || "") === cat) && (!q || `${t.name} ${t.code || ""}`.toLowerCase().includes(q));
  };
  function renderCategories() {
    const cats = [...new Set(getTests().map(t => t.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const keep = $("tCatFilter").value;
    $("tCatFilter").innerHTML = `<option value="">All categories</option>${cats.map(c => `<option>${esc(c)}</option>`).join("")}`;
    $("tCatFilter").value = cats.includes(keep) ? keep : "";
    $("tCatList").innerHTML = cats.map(c => `<option value="${esc(c)}">`).join("");
  }
  function renderTests() {
    const tests = getTests(), found = tests.filter(matches), shown = found.slice(0, ui.limit);
    $("tCount").textContent = tests.length ? `Showing ${shown.length} of ${found.length} matching tests (${tests.length} in the catalogue).` : "No tests yet. Add one, or import your own list.";
    $("tRows").innerHTML = shown.map(t => `<tr><td><strong>${esc(t.name)}</strong>${t.code ? ` <small>${esc(t.code)}</small>` : ""}${t.active === false ? ' <span class="ph-tag">off</span>' : ""}${t.fasting ? " <small>fasting</small>" : ""}</td><td>${esc(t.category || "—")}</td><td>${esc(t.sampleType)}</td><td>${inr(t.price)}${t.gstPercent ? ` <small>+GST ${esc(t.gstPercent)}%</small>` : ""}</td><td>${t.paramCount ? `${esc(t.paramCount)}` : "—"}</td><td>${canManage() ? `<button class="ph-btn ghost" data-edit="${esc(t.id)}" type="button">Edit</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="6" class="ph-muted">Nothing matches.</td></tr>';
    $("tMore").hidden = found.length <= ui.limit;
  }
  $("tFilter").addEventListener("input", () => { clearTimeout(ui.timer); ui.timer = setTimeout(() => { ui.limit = PAGE; renderTests(); }, 200); });
  $("tCatFilter").addEventListener("change", () => { ui.limit = PAGE; renderTests(); });
  $("tMore").addEventListener("click", () => { ui.limit += PAGE; renderTests(); });

  /* ---------- the parameter and range editor ---------- */
  const fromDays = (days, edge) => {
    if (edge === "min" && !days) return { v: "", u: "year" };
    if (edge === "max" && days >= MAX_AGE_DAYS) return { v: "", u: "year" };
    if (days % 365 === 0) return { v: days / 365, u: "year" };
    if (days % 30 === 0) return { v: days / 30, u: "month" };
    return { v: days, u: "day" };
  };
  const unitSelect = u => `<select data-f="${u.f}" aria-label="${u.label}"><option value="year"${u.u === "year" ? " selected" : ""}>yrs</option><option value="month"${u.u === "month" ? " selected" : ""}>mths</option><option value="day"${u.u === "day" ? " selected" : ""}>days</option></select>`;
  const rangeHtml = (r = {}) => {
    const lo = fromDays(Number(r.ageMinDays) || 0, "min"), hi = fromDays(r.ageMaxDays ?? MAX_AGE_DAYS, "max");
    const n = v => (v === null || v === undefined ? "" : esc(v));
    return `<div class="lab-range">
      <div><label>Sex</label><select data-f="sex"><option value="any"${r.sex === "any" || !r.sex ? " selected" : ""}>Any</option><option value="male"${r.sex === "male" ? " selected" : ""}>Male</option><option value="female"${r.sex === "female" ? " selected" : ""}>Female</option></select></div>
      <div><label>Age from</label><input data-f="ageFrom" type="number" min="0" step="1" value="${esc(lo.v)}" /></div>
      <div><label>Age to</label><input data-f="ageTo" type="number" min="0" step="1" value="${esc(hi.v)}" /></div>
      <div><label>Unit</label>${unitSelect({ f: "ageUnit", u: lo.v === "" ? hi.u : lo.u, label: "Age unit" })}</div>
      <div class="num-only"><label>Low</label><input data-f="low" type="number" step="any" value="${n(r.low)}" /></div>
      <div class="num-only"><label>High</label><input data-f="high" type="number" step="any" value="${n(r.high)}" /></div>
      <div class="num-only"><label>Critical low</label><input data-f="criticalLow" type="number" step="any" value="${n(r.criticalLow)}" /></div>
      <div class="num-only"><label>Critical high</label><input data-f="criticalHigh" type="number" step="any" value="${n(r.criticalHigh)}" /></div>
      <div class="txt-only" style="grid-column:span 4"><label>Expected value</label><input data-f="expected" maxlength="80" value="${esc(r.expected || "")}" /></div>
      <div><label>Note</label><input data-f="note" maxlength="120" value="${esc(r.note || "")}" /></div>
      <button type="button" class="lab-x" data-del-range aria-label="Remove this range">×</button></div>`;
  };
  const paramHtml = (p = {}) => {
    const kind = p.kind || "number";
    return `<fieldset class="lab-param kind-${esc(kind)}" data-kind="${esc(kind)}" data-code="${esc(p.code || "")}"><legend>Parameter</legend>
      <div class="lab-param-head">
        <div><label>Name *</label><input data-f="name" maxlength="80" value="${esc(p.name || "")}" /></div>
        <div><label>Type</label><select data-f="kind"><option value="number"${kind === "number" ? " selected" : ""}>Number</option><option value="text"${kind === "text" ? " selected" : ""}>Text</option><option value="choice"${kind === "choice" ? " selected" : ""}>Choice</option></select></div>
        <div class="num-only"><label>Unit</label><input data-f="unit" maxlength="20" value="${esc(p.unit || "")}" /></div>
        <div class="num-only"><label>Decimals</label><input data-f="decimals" type="number" min="0" max="6" step="1" value="${esc(p.decimals ?? 1)}" /></div>
        <button type="button" class="lab-x" data-del-param aria-label="Remove this parameter">×</button>
      </div>
      <div class="num-only"><label>Formula (optional: this result is then calculated, not typed)</label><input data-f="formula" maxlength="200" value="${esc(p.formula || "")}" placeholder="for example  part_a / part_b * 100" /><small class="ph-muted">Use other parameters by their name with underscores${p.code ? ` (this one is ${esc(p.code.replace(/-/g, "_"))})` : ""}. + - * / ( ) and ROUND, MIN, MAX, ABS.</small></div>
      <div class="choice-only"><label>Choices (separate with commas)</label><input data-f="choices" value="${esc((p.choices || []).join(", "))}" /></div>
      <div data-ranges>${(p.ranges || []).map(rangeHtml).join("")}</div>
      <div class="ph-actions"><button type="button" class="ph-btn ghost" data-add-range>+ Add reference range</button></div></fieldset>`;
  };
  const val = (root, f) => root.querySelector(`[data-f="${f}"]`)?.value ?? "";
  function readParameters() {
    return [...$("tParams").querySelectorAll(".lab-param")].map(el => {
      const kind = val(el, "kind");
      const ranges = [...el.querySelectorAll(".lab-range")].map(r => {
        const unit = val(r, "ageUnit"), from = val(r, "ageFrom"), to = val(r, "ageTo");
        const out = { sex: val(r, "sex"), ageMinDays: from === "" ? 0 : ageToDays(from, unit), ageMaxDays: to === "" ? MAX_AGE_DAYS : ageToDays(to, unit), note: val(r, "note") };
        if (kind === "number") for (const f of ["low", "high", "criticalLow", "criticalHigh"]) out[f] = val(r, f);
        else out.expected = val(r, "expected");
        return out;
      });
      return { name: val(el, "name"), code: el.dataset.code || "", kind, unit: val(el, "unit"), decimals: val(el, "decimals"), choices: val(el, "choices"), formula: val(el, "formula"), ranges };
    });
  }
  $("tParams").addEventListener("click", event => {
    const t = event.target;
    if (t.closest("[data-del-param]")) t.closest(".lab-param").remove();
    else if (t.closest("[data-del-range]")) t.closest(".lab-range").remove();
    else if (t.closest("[data-add-range]")) {
      const box = t.closest(".lab-param"), list = box.querySelector("[data-ranges]");
      if (list.children.length >= MAX_RANGES) return notify(`At most ${MAX_RANGES} ranges for one parameter.`);
      list.insertAdjacentHTML("beforeend", rangeHtml({ sex: "any" }));
    }
  });
  $("tParams").addEventListener("change", event => {
    if (event.target.matches('[data-f="kind"]')) { const box = event.target.closest(".lab-param"); box.className = `lab-param kind-${event.target.value}`; box.dataset.kind = event.target.value; }
  });
  $("tAddParam").addEventListener("click", () => {
    if ($("tParams").children.length >= MAX_PARAMETERS) return notify(`At most ${MAX_PARAMETERS} parameters in one test.`);
    $("tParams").insertAdjacentHTML("beforeend", paramHtml({}));
    $("tParams").lastElementChild.querySelector('[data-f="name"]').focus();
  });

  /* ---------- test form ---------- */
  async function openTest(t) {
    $("tForm").hidden = false; $("tId").value = t?.id || ""; $("tFormTitle").textContent = t ? `Edit ${t.name}` : "Add test";
    $("tName").value = t?.name || ""; $("tCode").value = t?.code || ""; $("tPrice").value = t?.price ?? ""; $("tSample").value = t?.sampleType || "blood"; $("tHours").value = t?.turnaroundHours ?? 24;
    $("tFasting").value = t?.fasting ? "1" : "0"; $("tGst").value = String(t?.gstPercent ?? 0); $("tActive").value = t?.active === false ? "0" : "1";
    $("tCategory").value = t?.category || ""; $("tMethod").value = t?.method || ""; $("tPrep").value = t?.preparation || "";
    $("tParams").innerHTML = "";
    $("tForm").scrollIntoView({ behavior: "smooth", block: "start" });
    if (!t) return;
    $("tParams").innerHTML = '<p class="ph-muted" role="status">Loading parameters…</p>';
    try { const full = (await api(`/tests/${encodeURIComponent(t.id)}`)).test; $("tParams").innerHTML = (full.parameters || []).map(paramHtml).join(""); $("tForm").dataset.loaded = "1"; }
    catch (error) { $("tParams").innerHTML = ""; notify(`Could not load this test's parameters: ${error.message}`); $("tForm").dataset.loaded = ""; }
  }
  $("tNew").addEventListener("click", () => { $("tForm").dataset.loaded = "1"; openTest(null); });
  $("tCancel").addEventListener("click", () => { $("tForm").hidden = true; });
  $("tRows").addEventListener("click", event => { const b = event.target.closest("[data-edit]"); if (b) { $("tForm").dataset.loaded = ""; openTest(getTests().find(t => t.id === b.dataset.edit)); } });
  $("tForm").addEventListener("submit", event => {
    event.preventDefault();
    const body = { id: $("tId").value, name: $("tName").value, code: $("tCode").value, price: $("tPrice").value, sampleType: $("tSample").value, turnaroundHours: Number($("tHours").value), fasting: $("tFasting").value === "1", gstPercent: Number($("tGst").value), active: $("tActive").value === "1", category: $("tCategory").value, method: $("tMethod").value, preparation: $("tPrep").value };
    // Only send parameters when the form really has them loaded: a failed load must never clear what is stored.
    if (!body.id || $("tForm").dataset.loaded === "1") body.parameters = readParameters();
    guarded(event.submitter, async () => { await api("/tests", body); $("tForm").hidden = true; notify("Test saved.", true); });
  });

  /* ---------- import ---------- */
  const show = (html, kind = "") => { $("iResult").className = `lab-result ${kind}`; $("iResult").innerHTML = html; };
  $("iOpen").addEventListener("click", () => { $("iCard").hidden = false; $("iCard").scrollIntoView({ behavior: "smooth", block: "start" }); });
  $("iClose").addEventListener("click", () => { $("iCard").hidden = true; });
  $("iFile").addEventListener("change", async () => {
    ui.importRows = null; ui.checked = false; $("iRun").disabled = true; $("iCheck").disabled = true; show("");
    const file = $("iFile").files[0]; if (!file) return;
    if (file.size > 1_500_000) return show("That file is too large. Split it into smaller files.", "bad");
    try {
      const raw = await file.text();
      let rows;
      if (/\.json$/i.test(file.name) || raw.trimStart().startsWith("[") || raw.trimStart().startsWith("{")) { const data = JSON.parse(raw); rows = Array.isArray(data) ? data : data.rows; }
      else rows = parseCsv(raw);
      const local = prepareImport(rows);
      if (!local.ok) return show(esc(local.error), "bad");
      ui.importRows = rows; $("iCheck").disabled = false;
      show(`Read ${local.items.length} rows. Now press <strong>Check file</strong>.`);
    } catch { show("Could not read that file. Use a CSV with a header row, or a JSON list.", "bad"); }
  });
  $("iCheck").addEventListener("click", event => guardedImport(event.target, async () => {
    const r = await api("/tests/import", { rows: ui.importRows, dryRun: true });
    ui.checked = r.valid > 0; $("iRun").disabled = !ui.checked;
    const problems = r.problems.length ? `<ul>${r.problems.slice(0, 10).map(p => `<li>Row ${esc(p.row)}: ${esc(p.errors[0])}</li>`).join("")}</ul>${r.invalid > 10 ? `<p>…and ${esc(r.invalid - 10)} more.</p>` : ""}` : "";
    show(`<strong>Check complete. Nothing has been changed yet.</strong><br>${esc(r.total)} rows: ${esc(r.valid)} valid (${esc(r.wouldCreate)} new, ${esc(r.wouldUpdate)} would update existing tests), ${esc(r.invalid)} with problems.${problems}`, r.invalid ? "bad" : "good");
  }));
  $("iRun").addEventListener("click", event => guardedImport(event.target, async () => {
    const r = await api("/tests/import", { rows: ui.importRows, skipInvalid: $("iSkip").checked });
    ui.checked = false; $("iRun").disabled = true;
    show(`<strong>Imported.</strong> ${esc(r.created)} added, ${esc(r.updated)} updated, ${esc(r.skipped)} skipped.`, "good");
  }));
  async function guardedImport(button, work) { try { await guarded(button, work); } catch (error) { show(esc(error.message), "bad"); } }

  /* ---------- profiles ---------- */
  function renderProfiles() {
    const names = new Map(getTests().map(t => [t.id, t.name]));
    $("prRows").innerHTML = ui.profiles.map(p => `<tr><td><strong>${esc(p.name)}</strong>${p.code ? ` <small>${esc(p.code)}</small>` : ""}${p.active === false ? ' <span class="ph-tag">off</span>' : ""}</td><td><small>${esc((p.testIds || []).map(id => names.get(id) || "removed test").slice(0, 6).join(", "))}${(p.testIds || []).length > 6 ? ` +${(p.testIds || []).length - 6} more` : ""}</small></td><td>${inr(p.price)}</td><td>${canManage() ? `<button class="ph-btn ghost" data-pedit="${esc(p.id)}" type="button">Edit</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="4" class="ph-muted">No profiles yet.</td></tr>';
  }
  function renderProfileTests() {
    const q = $("prTestFilter").value.trim().toLowerCase(), tests = getTests();
    $("prTests").innerHTML = tests.filter(t => ui.profPick.has(t.id) || (t.active !== false && (!q || `${t.name} ${t.code || ""}`.toLowerCase().includes(q)))).slice(0, 60).map(t => `<label class="lab-pick"><input type="checkbox" data-ptest="${esc(t.id)}" ${ui.profPick.has(t.id) ? "checked" : ""}> ${esc(t.name)} <small>${inr(t.price)}</small></label>`).join("") || '<p class="ph-muted">No tests match.</p>';
    $("prChosen").textContent = `${ui.profPick.size} test(s) in this profile. The total of their separate prices is ${inr(tests.filter(t => ui.profPick.has(t.id)).reduce((s, t) => s + Number(t.price || 0), 0))}.`;
  }
  const openProfile = p => {
    $("prForm").hidden = false; $("prId").value = p?.id || ""; $("prTitle").textContent = p ? `Edit ${p.name}` : "Add profile";
    $("prName").value = p?.name || ""; $("prCode").value = p?.code || ""; $("prPrice").value = p?.price ?? ""; $("prGst").value = String(p?.gstPercent ?? 0); $("prActive").value = p?.active === false ? "0" : "1"; $("prDesc").value = p?.description || "";
    ui.profPick = new Set(p?.testIds || []); $("prTestFilter").value = ""; renderProfileTests();
    $("prForm").scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("prNew").addEventListener("click", () => openProfile(null));
  $("prCancel").addEventListener("click", () => { $("prForm").hidden = true; });
  $("prRows").addEventListener("click", event => { const b = event.target.closest("[data-pedit]"); if (b) openProfile(ui.profiles.find(p => p.id === b.dataset.pedit)); });
  $("prTestFilter").addEventListener("input", renderProfileTests);
  $("prTests").addEventListener("change", event => { const c = event.target.closest("[data-ptest]"); if (!c) return; c.checked ? ui.profPick.add(c.dataset.ptest) : ui.profPick.delete(c.dataset.ptest); renderProfileTests(); });
  $("prForm").addEventListener("submit", event => {
    event.preventDefault();
    guarded(event.submitter, async () => {
      await api("/profiles", { id: $("prId").value, name: $("prName").value, code: $("prCode").value, price: $("prPrice").value, gstPercent: Number($("prGst").value), active: $("prActive").value === "1", description: $("prDesc").value, testIds: [...ui.profPick] });
      $("prForm").hidden = true; notify("Profile saved.", true);
    });
  });

  return {
    testsChanged() { renderCategories(); renderTests(); renderProfiles(); },
    setProfiles(list) { ui.profiles = list; renderProfiles(); }
  };
}
