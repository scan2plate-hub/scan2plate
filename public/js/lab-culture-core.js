// Culture & Sensitivity pure logic (ported from the owner's KhunTest laboratory system, Phase D): MIC parsing, breakpoint lookup, S/I/R
// interpretation, panel matching and report validation. No Firebase or DOM
// imports on purpose, so it runs unchanged in the browser and in node tests
// (see scripts/test-culture.mjs). core/data/culture.js re-exports these.

export const CULTURE_POSITIVE_RESULTS = Object.freeze([
  "Growth Detected", "Significant Growth", "Insignificant Growth", "Mixed Growth", "Final"
]);

/** Results that need at least one organism before release. Pending/No Growth/Sterile/Contaminated do not. */
export function cultureNeedsOrganism(cultureResult) {
  return CULTURE_POSITIVE_RESULTS.includes(cultureResult);
}

// ---------- result mapping (stored value -> display) ----------
// The stored value never changes (so every historical report stays readable);
// only how it is shown does. "" = not yet entered: the row is left out of the
// printed report rather than being reported as anything.
export const SIR_DISPLAY = Object.freeze({ S: "Sensitive", I: "Intermediate", R: "Resistant", NA: "Not Applicable", NT: "Not Tested", "": "" });
export const SIR_PRINT_MARK = Object.freeze({ S: "S", I: "I", R: "R", NA: "NA", NT: "X" });
// Older reports (and one earlier print layout) used "IMS" for intermediate.
const LEGACY_SIR = Object.freeze({ IMS: "I", SENSITIVE: "S", RESISTANT: "R", INTERMEDIATE: "I" });
export function normalizeSir(value) {
  const v = String(value ?? "").trim();
  if (LEGACY_SIR[v.toUpperCase()]) return LEGACY_SIR[v.toUpperCase()];
  return v;
}

/** A row is printed if it has a result or a recorded MIC/zone. Blank rows are simply not reported. */
export function isReportableRow(row) {
  return normalizeSir(row?.sir) !== "" || String(row?.micValue ?? "").trim() !== "" || String(row?.zoneDiameter ?? "").trim() !== "";
}

/** "S", "R(++)", "X" or "—" (MIC recorded but no result chosen). */
export function formatSirMark(row) {
  const sir = normalizeSir(row?.sir);
  if (!sir) return "—";
  const mark = SIR_PRINT_MARK[sir] || "X";
  return row.grade ? `${mark}(${row.grade})` : mark;
}

/** Legend under the table: R/S/I always, X / NA only if some printed row uses them. */
export function sirLegend(rows) {
  const used = new Set((rows || []).map((r) => normalizeSir(r.sir)));
  return ["R - RESISTANT", "S - SENSITIVE", "I - INTERMEDIATE"]
    .concat(used.has("NT") ? ["X - NOT TESTED"] : [], used.has("NA") ? ["NA - NOT APPLICABLE"] : []).join(", ");
}

// ---------- MIC ----------

/**
 * Parse a MIC as typed: "0.25", "2", ">16", "≤0.25", "<=0.5", ">=8".
 * Returns { ok, op, value } or { ok:false }. op is "", "<", "<=", ">", ">=".
 * An empty string is valid (MIC is optional) and returns { ok:true, empty:true }.
 */
export function parseMic(raw) {
  const text = String(raw ?? "").trim().replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/\s+/g, "");
  if (text === "") return { ok: true, empty: true, op: "", value: null };
  const m = /^(<=|>=|<|>)?(\d+(?:\.\d+)?|\.\d+)$/.exec(text);
  if (!m) return { ok: false };
  const value = Number(m[2]);
  if (!Number.isFinite(value)) return { ok: false };
  return { ok: true, empty: false, op: m[1] || "", value };
}

export const isValidMic = (raw) => parseMic(raw).ok;

// ---------- breakpoints ----------

export function findBreakpoint(breakpoints, { organismId, antibioticId, testingMethod, standard }) {
  return breakpoints.find((b) => b.isActive
    && b.organismId === organismId
    && b.antibioticId === antibioticId
    && b.testingMethod === testingMethod
    && (!standard || b.standard === standard)) || null;
}

const NOT_CONFIGURED = "Interpretation not configured — no verified breakpoint for this organism/antibiotic.";

/**
 * Interpret a MIC or zone-diameter value against one breakpoint. Returns
 * { sir, breakpointId, standard, standardVersion } or { sir: null, reason }.
 * Never falls back to a guessed threshold, and never resolves an open-ended
 * MIC ("≤4", ">2") unless the bound alone decides the category.
 */
export function interpretSIR(breakpoint, { micValue, zoneDiameter } = {}) {
  if (!breakpoint) return { sir: null, reason: NOT_CONFIGURED };
  const done = (sir) => ({ sir, breakpointId: breakpoint.id, standard: breakpoint.standard, standardVersion: breakpoint.standardVersion });

  const mic = parseMic(micValue);
  if (mic.ok && !mic.empty && breakpoint.micSMax != null && breakpoint.micRMin != null) {
    const { op, value } = mic;
    if (op === "") return done(value <= breakpoint.micSMax ? "S" : value >= breakpoint.micRMin ? "R" : "I");
    if (op === "<=" || op === "<") {
      // True MIC is at or below `value`; only decisive when that already lies inside S.
      if (value <= breakpoint.micSMax) return done("S");
      return { sir: null, reason: "Open-ended MIC cannot be interpreted against this breakpoint — choose S/I/R manually." };
    }
    // ">" / ">=": true MIC is at or above `value` (strictly above for ">").
    if (value >= breakpoint.micRMin) return done("R");
    return { sir: null, reason: "Open-ended MIC cannot be interpreted against this breakpoint — choose S/I/R manually." };
  }

  const zone = zoneDiameter === "" || zoneDiameter == null ? null : Number(zoneDiameter);
  if (zone != null && Number.isFinite(zone) && breakpoint.zoneSMin != null && breakpoint.zoneRMax != null) {
    return done(zone >= breakpoint.zoneSMin ? "S" : zone <= breakpoint.zoneRMax ? "R" : "I");
  }
  return { sir: null, reason: NOT_CONFIGURED };
}

// ---------- panels ----------

/** Configured panels for this specimen + organism + gram reaction. A blank panel field means "any". */
export function matchPanels(panels, { specimenId, organismId, gramReaction }) {
  return panels.filter((p) => p.isActive
    && (!p.specimenId || p.specimenId === specimenId)
    && (!p.organismId || p.organismId === organismId)
    && (!p.gramReaction || p.gramReaction === gramReaction));
}

// ---------- validation ----------

const norm = (s) => String(s || "").trim().toLowerCase();

/** Problems that make even a draft unsafe to save (bad MIC text). Returns "" or a message. */
export function cultureDraftError(cultureResults) {
  for (const cr of cultureResults || []) {
    for (const o of cr.organisms || []) {
      for (const s of o.sensitivities || []) {
        if (!isValidMic(s.micValue)) {
          return `${cr.testName}: "${s.micValue}" is not a valid MIC for ${s.antibioticName || "an antibiotic"} (use e.g. 0.5, 16, >16 or ≤0.25).`;
        }
      }
    }
  }
  return "";
}

/** Everything that must be true before release. Returns "" or the first problem. */
export function cultureValidationError(cultureResults) {
  const draft = cultureDraftError(cultureResults);
  if (draft) return draft;
  for (const cr of cultureResults || []) {
    const name = cr.testName || "Culture & Sensitivity";
    if (!String(cr.specimenName || cr.specimenId || "").trim()) return `${name}: select or enter the specimen.`;
    if (!cr.cultureResult) return `${name}: choose the culture result.`;
    if (!cultureNeedsOrganism(cr.cultureResult)) continue;
    if (!cr.organisms?.length) return `${name}: "${cr.cultureResult}" needs at least one organism before this report can be released.`;
    const seenOrganisms = new Set();
    for (const o of cr.organisms) {
      const oname = String(o.organismName || "").trim();
      if (!oname) return `${name}: every organism row needs an organism selected or typed.`;
      if (seenOrganisms.has(norm(oname))) return `${name}: ${oname} is listed twice — merge them into one organism block.`;
      seenOrganisms.add(norm(oname));
      const seenDrugs = new Set();
      for (const s of o.sensitivities || []) {
        const dname = String(s.antibioticName || "").trim();
        if (!dname) return `${name}: ${oname} has an antibiotic row with no drug selected.`;
        const key = s.antibioticId || norm(dname);
        if (seenDrugs.has(key)) return `${name}: ${dname} appears twice under ${oname}.`;
        seenDrugs.add(key);
      }
    }
  }
  return "";
}

// ---------- constants ----------
export const GRAM_REACTIONS = Object.freeze(["Gram Positive", "Gram Negative", "Gram Variable", "Not Applicable"]);
export const AEROBICITY = Object.freeze(["Aerobic", "Anaerobic", "Facultative Anaerobic", "Microaerophilic"]);
export const TESTING_METHODS = Object.freeze(["Disk Diffusion (Kirby-Bauer)", "MIC (Broth Microdilution)", "E-test (Gradient MIC)", "Automated (VITEK/Phoenix)"]);
export const BREAKPOINT_STANDARDS = Object.freeze(["CLSI", "EUCAST", "Other (laboratory-defined)"]);
export const CULTURE_RESULTS = Object.freeze(["Pending", "No Growth", "Sterile", "Growth Detected", "Significant Growth", "Insignificant Growth", "Mixed Growth", "Contaminated", "Final", "Other"]);
export const COLONY_COUNT_UNITS = Object.freeze(["CFU/mL", "CFU/g", "CFU/specimen", "Semi-quantitative"]);
export const MARKER_VALUES = Object.freeze(["Not Tested", "Not Applicable", "Detected", "Not Detected"]);
export const GRADES = Object.freeze(["", "+", "++", "+++", "++++"]);
export const REFERENCE_KINDS = Object.freeze(["specimens", "organisms", "antibiotics"]);
const SIR_SET = new Set(["", "S", "I", "R", "NA", "NT"]);
const MAX_ORGANISMS = 6, MAX_DRUGS = 40;

// ---------- reference data (objective taxonomy only; no clinical thresholds) ----------
export const STARTER_SPECIMENS = Object.freeze(["Urine", "Blood", "Pus", "Wound Swab", "Sputum", "Throat Swab", "Nasal Swab", "Vaginal Swab", "Cervical Swab", "Semen", "Stool", "CSF", "Body Fluid", "Ascitic Fluid", "Pleural Fluid", "Synovial Fluid", "BAL", "ET Aspirate", "Tissue", "Catheter Tip", "Suction Tip", "Ear Swab", "Eye Swab", "Skin Swab", "Other"]);
const O = (name, gramReaction, morphology, aerobicity, organismType = "Bacteria") => ({ name, organismType, gramReaction, morphology, aerobicity });
const FA = "Facultative Anaerobic";
export const STARTER_ORGANISMS = Object.freeze([
  O("Escherichia coli", "Gram Negative", "Bacilli", FA), O("Klebsiella pneumoniae", "Gram Negative", "Bacilli", FA), O("Pseudomonas aeruginosa", "Gram Negative", "Bacilli", "Aerobic"),
  O("Proteus mirabilis", "Gram Negative", "Bacilli", FA), O("Enterococcus faecalis", "Gram Positive", "Cocci", FA), O("Enterococcus faecium", "Gram Positive", "Cocci", FA),
  O("Staphylococcus aureus", "Gram Positive", "Cocci", FA), O("Staphylococcus epidermidis", "Gram Positive", "Cocci", FA), O("Streptococcus pyogenes", "Gram Positive", "Cocci", FA),
  O("Streptococcus pneumoniae", "Gram Positive", "Cocci", FA), O("Acinetobacter baumannii", "Gram Negative", "Coccobacilli", "Aerobic"), O("Candida albicans", "Not Applicable", "Yeast", "Aerobic", "Yeast"),
  O("Proteus vulgaris", "Gram Negative", "Bacilli", FA), O("Enterobacter spp.", "Gram Negative", "Bacilli", FA), O("Citrobacter spp.", "Gram Negative", "Bacilli", FA),
  O("Serratia spp.", "Gram Negative", "Bacilli", FA), O("Morganella spp.", "Gram Negative", "Bacilli", FA), O("Streptococcus spp.", "Gram Positive", "Cocci", FA),
  O("Candida spp.", "Not Applicable", "Yeast", "Aerobic", "Yeast"), O("Bacteroides fragilis", "Gram Negative", "Bacilli", "Anaerobic")
]);
const A = (displayName, antibioticClass, abbreviation = "") => ({ displayName, antibioticClass, abbreviation });
export const STARTER_ANTIBIOTICS = Object.freeze([
  A("Ampicillin", "Penicillin"), A("Amoxicillin/Clavulanate", "Penicillin + Beta-lactamase Inhibitor", "AMC"), A("Cefuroxime", "Cephalosporin (2nd gen)"), A("Ceftriaxone", "Cephalosporin (3rd gen)"),
  A("Cefixime", "Cephalosporin (3rd gen)"), A("Ceftazidime", "Cephalosporin (3rd gen)", "CAZ"), A("Cefepime", "Cephalosporin (4th gen)", "CPM"), A("Gentamicin", "Aminoglycoside", "GEN"),
  A("Amikacin", "Aminoglycoside", "AK"), A("Ciprofloxacin", "Fluoroquinolone"), A("Levofloxacin", "Fluoroquinolone", "LE"), A("Nitrofurantoin", "Nitrofuran"),
  A("Trimethoprim/Sulfamethoxazole", "Folate Pathway Inhibitor"), A("Piperacillin/Tazobactam", "Penicillin + Beta-lactamase Inhibitor", "PIT"), A("Meropenem", "Carbapenem", "MEM"),
  A("Imipenem", "Carbapenem", "IPM"), A("Vancomycin", "Glycopeptide", "VA"), A("Linezolid", "Oxazolidinone"), A("Clindamycin", "Lincosamide"), A("Erythromycin", "Macrolide", "E"),
  A("Tetracycline", "Tetracycline"), A("Cefoxitin", "Cephamycin"), A("Penicillin", "Penicillin"), A("Ampicillin/Sulbactam", "Penicillin + Beta-lactamase Inhibitor"), A("Cefazolin", "Cephalosporin (1st gen)", "CZ"),
  A("Cefotaxime", "Cephalosporin (3rd gen)", "CTX"), A("Ceftizoxime", "Cephalosporin (3rd gen)"), A("Ofloxacin", "Fluoroquinolone", "OF"), A("Tobramycin", "Aminoglycoside", "TOB"),
  A("Chloramphenicol", "Amphenicol", "C"), A("Metronidazole", "Nitroimidazole (Anaerobic Cover)"), A("Polymyxin B", "Polymyxin", "PB")
]);

// ---------- sanitising ----------
const txt = (v, max = 120) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const idOf = (kind, name) => `${kind}-${txt(name, 80).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`.slice(0, 80);
export const refId = idOf;
const num = v => { if (v === "" || v == null) return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 100000 ? n : undefined; };

/** One reference item (specimen / organism / antibiotic) from loose input, or { error }. */
export function validateReference(kind, input = {}) {
  if (!REFERENCE_KINDS.includes(kind)) return { error: "Unknown list." };
  const name = txt(kind === "antibiotics" ? input.displayName || input.name : input.name, 80);
  if (!name) return { error: "Enter a name." };
  const id = idOf(kind.slice(0, 3), name);
  if (kind === "specimens") return { id, data: { name, active: input.active !== false } };
  if (kind === "organisms") {
    const gram = GRAM_REACTIONS.includes(input.gramReaction) ? input.gramReaction : "", aer = AEROBICITY.includes(input.aerobicity) ? input.aerobicity : "";
    return { id, data: { name, organismType: txt(input.organismType, 30), gramReaction: gram, morphology: txt(input.morphology, 30), aerobicity: aer, active: input.active !== false } };
  }
  return { id, data: { name, displayName: name, abbreviation: txt(input.abbreviation, 12), antibioticClass: txt(input.antibioticClass, 60), active: input.active !== false } };
}

/** A laboratory breakpoint: explicit numbers typed from the laboratory's own chosen standard. Nothing is assumed. */
export function validateBreakpoint(input = {}) {
  const organismId = txt(input.organismId, 80), antibioticId = txt(input.antibioticId, 80);
  if (!organismId || !antibioticId) return { error: "Choose the organism and the antibiotic." };
  const testingMethod = TESTING_METHODS.includes(input.testingMethod) ? input.testingMethod : "";
  if (!testingMethod) return { error: "Choose the testing method." };
  const standard = BREAKPOINT_STANDARDS.includes(input.standard) ? input.standard : "";
  if (!standard) return { error: "Choose the standard the numbers come from." };
  const standardVersion = txt(input.standardVersion, 40);
  if (!standardVersion) return { error: "Enter the edition or year of the standard (for example the year of the document you copied from)." };
  const micSMax = num(input.micSMax), micRMin = num(input.micRMin), zoneSMin = num(input.zoneSMin), zoneRMax = num(input.zoneRMax);
  if ([micSMax, micRMin, zoneSMin, zoneRMax].includes(undefined)) return { error: "Thresholds must be plain numbers." };
  const hasMic = micSMax !== null && micRMin !== null, hasZone = zoneSMin !== null && zoneRMax !== null;
  if ((micSMax === null) !== (micRMin === null) || (zoneSMin === null) !== (zoneRMax === null)) return { error: "Enter both numbers of a pair, or leave both blank." };
  if (!hasMic && !hasZone) return { error: "Enter the MIC numbers, the zone numbers, or both." };
  if (hasMic && micSMax > micRMin) return { error: "For MIC, the sensitive limit cannot be above the resistant limit." };
  if (hasZone && zoneRMax > zoneSMin) return { error: "For zone diameter, the resistant limit cannot be above the sensitive limit." };
  return { id: `${organismId}__${antibioticId}__${testingMethod.replace(/[^A-Za-z]+/g, "").slice(0, 12)}__${standard.replace(/[^A-Za-z]+/g, "").slice(0, 8)}`.slice(0, 200), data: {
    organismId, antibioticId, testingMethod, standard, standardVersion, micUnit: txt(input.micUnit, 12) || "µg/mL", micSMax, micRMin, zoneUnit: txt(input.zoneUnit, 8) || "mm", zoneSMin, zoneRMax,
    effectiveDate: /^\d{4}-\d{2}-\d{2}$/.test(String(input.effectiveDate || "")) ? input.effectiveDate : "", active: input.active !== false } };
}

/** A laboratory panel: which antibiotics to list for a specimen / organism / Gram reaction. It never decides a result. */
export function validatePanel(input = {}) {
  const name = txt(input.name, 80);
  if (!name) return { error: "Enter a panel name." };
  const antibioticIds = [...new Set((Array.isArray(input.antibioticIds) ? input.antibioticIds : []).map(a => txt(a, 80)).filter(Boolean))].slice(0, MAX_DRUGS);
  if (!antibioticIds.length) return { error: "Choose at least one antibiotic." };
  const gramReaction = GRAM_REACTIONS.includes(input.gramReaction) ? input.gramReaction : "";
  return { id: txt(input.id, 60) || idOf("pan", name), data: { name, specimenId: txt(input.specimenId, 80), organismId: txt(input.organismId, 80), gramReaction, antibioticIds, active: input.active !== false } };
}

/** The culture entry as the server will keep it. Unknown keys are dropped, text is cleaned, sizes are capped. Returns { entry } or { error }. */
export function sanitiseCultureEntry(input = {}) {
  const e = {
    specimenId: txt(input.specimenId, 80), specimenName: txt(input.specimenName, 80), cultureResult: CULTURE_RESULTS.includes(input.cultureResult) ? input.cultureResult : "",
    colonyCount: txt(input.colonyCount, 40), colonyCountUnit: COLONY_COUNT_UNITS.includes(input.colonyCountUnit) ? input.colonyCountUnit : "",
    gramStain: txt(input.gramStain, 120), pusCells: txt(input.pusCells, 60), rbc: txt(input.rbc, 60), epithelialCells: txt(input.epithelialCells, 60), otherFindings: txt(input.otherFindings, 300),
    resistanceMarkers: (Array.isArray(input.resistanceMarkers) ? input.resistanceMarkers : []).slice(0, 12).map(m => ({ name: txt(m?.name, 40), value: MARKER_VALUES.includes(m?.value) ? m.value : "Not Tested" })).filter(m => m.name),
    comments: txt(input.comments, 500), organisms: []
  };
  if (!Array.isArray(input.organisms ?? [])) return { error: "Organisms must be a list." };
  if ((input.organisms || []).length > MAX_ORGANISMS) return { error: `At most ${MAX_ORGANISMS} organisms.` };
  for (const o of input.organisms || []) {
    const org = { organismId: txt(o?.organismId, 80), organismName: txt(o?.organismName, 100), comments: txt(o?.comments, 300), sensitivities: [] };
    if ((o?.sensitivities || []).length > MAX_DRUGS) return { error: `At most ${MAX_DRUGS} antibiotics per organism.` };
    for (const s of o?.sensitivities || []) {
      const sir = normalizeSir(String(s?.sir ?? "").trim().toUpperCase());
      if (!SIR_SET.has(sir)) return { error: `"${txt(s?.sir, 10)}" is not a valid result (use S, I, R, NA or NT).` };
      const grade = GRADES.includes(s?.grade) ? s.grade : "";
      const zone = s?.zoneDiameter === "" || s?.zoneDiameter == null ? "" : Number(s.zoneDiameter);
      if (zone !== "" && !(Number.isFinite(zone) && zone >= 0 && zone < 1000)) return { error: `"${txt(s.zoneDiameter, 10)}" is not a valid zone diameter.` };
      org.sensitivities.push({ antibioticId: txt(s?.antibioticId, 80), antibioticName: txt(s?.antibioticName, 100), testingMethod: TESTING_METHODS.includes(s?.testingMethod) ? s.testingMethod : "", micValue: txt(s?.micValue, 12),
        micUnit: txt(s?.micUnit, 12), zoneDiameter: zone === "" ? "" : String(zone), zoneUnit: txt(s?.zoneUnit, 8), sir, grade, comment: txt(s?.comment, 200) });
    }
    e.organisms.push(org);
  }
  return { entry: e };
}

/** Fill S/I/R from the laboratory's own breakpoints where there is one; mark a hand-chosen result that disagrees. Never invents a threshold. */
export function applyInterpretation(entry, breakpoints, standard) {
  const notes = [];
  for (const o of entry.organisms) for (const s of o.sensitivities) {
    s.auto = false; delete s.breakpointId; delete s.standard; delete s.standardVersion; delete s.overridden;
    const bp = findBreakpoint(breakpoints, { organismId: o.organismId, antibioticId: s.antibioticId, testingMethod: s.testingMethod, standard });
    if (!bp || (s.micValue === "" && s.zoneDiameter === "")) continue;
    const r = interpretSIR(bp, { micValue: s.micValue, zoneDiameter: s.zoneDiameter });
    if (!r.sir) continue;
    if (!s.sir) { s.sir = r.sir; s.auto = true; }
    else if (s.sir === r.sir) s.auto = true;
    else { s.overridden = true; notes.push(`${o.organismName} / ${s.antibioticName}: chosen ${s.sir}, breakpoint gives ${r.sir}`); }
    Object.assign(s, { breakpointId: r.breakpointId, standard: r.standard, standardVersion: r.standardVersion });
  }
  return notes;
}

/** What goes onto an issued report: only reportable rows, plain strings. */
export function cultureReportContent(entry, standard) {
  const microscopy = [["Gram stain", entry.gramStain], ["Pus cells", entry.pusCells], ["RBC", entry.rbc], ["Epithelial cells", entry.epithelialCells], ["Other findings", entry.otherFindings]].filter(([, v]) => v).map(([label, value]) => ({ label, value }));
  return {
    specimen: entry.specimenName, result: entry.cultureResult, colonyCount: [entry.colonyCount, entry.colonyCountUnit].filter(Boolean).join(" "), microscopy,
    organisms: entry.organisms.map(o => ({ name: o.organismName, comments: o.comments, drugs: o.sensitivities.filter(isReportableRow).map(s => ({ name: s.antibioticName, mic: s.micValue ? `${s.micValue} ${s.micUnit || ""}`.trim() : "", zone: s.zoneDiameter ? `${s.zoneDiameter} ${s.zoneUnit || "mm"}`.trim() : "", mark: formatSirMark(s), sir: normalizeSir(s.sir), comment: s.comment || "" })) })),
    markers: entry.resistanceMarkers.filter(m => m.value !== "Not Tested"), comments: entry.comments, standard: standard || "",
    legend: sirLegend(entry.organisms.flatMap(o => o.sensitivities).filter(isReportableRow))
  };
}

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** The printed culture & sensitivity block (every value escaped). */
export function renderCultureHtml(c) {
  const head = [["Specimen", c.specimen], ["Culture result", c.result], ["Colony count", c.colonyCount]].filter(([, v]) => v).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  const micro = c.microscopy.length ? `<dl class="rp-cs-micro">${c.microscopy.map(m => `<div><dt>${esc(m.label)}</dt><dd>${esc(m.value)}</dd></div>`).join("")}</dl>` : "";
  const orgs = c.organisms.map(o => {
    const values = o.drugs.some(d => d.mic || d.zone);
    return `<p class="rp-cs-org">Organism isolated: <strong>${esc(o.name)}</strong></p>${o.drugs.length ? `<table class="rp-cs"><thead><tr><th>#</th><th>Antibiotic</th>${values ? "<th>MIC / zone</th>" : ""}<th>Result</th></tr></thead><tbody>${o.drugs.map((d, i) => `<tr class="rp-cs-${esc(d.sir || "x")}"><td>${i + 1}</td><td>${esc(d.name)}${d.comment ? `<br><small>${esc(d.comment)}</small>` : ""}</td>${values ? `<td>${esc([d.mic, d.zone].filter(Boolean).join(" · ") || "—")}</td>` : ""}<td><strong>${esc(d.mark)}</strong></td></tr>`).join("")}</tbody></table>` : '<p class="rp-cs-none">No antibiotic susceptibility results recorded for this organism.</p>'}${o.comments ? `<p class="rp-remarks">${esc(o.comments)}</p>` : ""}`;
  }).join("");
  const markers = c.markers.length ? `<p class="rp-remarks"><strong>Resistance markers:</strong> ${c.markers.map(m => `${esc(m.name)}: ${esc(m.value)}`).join(", ")}</p>` : "";
  return `<dl class="rp-cs-head">${head}</dl>${micro}${orgs}${c.organisms.some(o => o.drugs.length) ? `<p class="rp-cs-legend">${esc(c.legend)}${c.standard ? ` · Interpretation: ${esc(c.standard)}` : ""}</p>` : ""}${markers}${c.comments ? `<p class="rp-remarks"><strong>Comments:</strong> ${esc(c.comments)}</p>` : ""}`;
}
