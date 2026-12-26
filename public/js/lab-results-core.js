/* =========================================================
   LAB RESULTS CORE (Phase 2): formulas, result sheets, sample states, barcodes. No I/O.
   Shared by the backend (computes and stores) and the dashboard (live preview of the same numbers).

   NO CLINICAL CONTENT: every formula, range and unit is the laboratory's own. The formula engine
   only does arithmetic on the numbers it is given, and it refuses to answer rather than guess:
   a missing input, a division by zero or a non-finite result is "not calculable" (null), never 0.
   The formula engine itself is in lab-formula.js.
========================================================= */
import { pickRange, classify, patientAgeDays } from "./lab-catalogue-core.js?v=s2p-8eea3849a4f8";
import { refOf, parseFormula, refsIn, evaluate, roundTo } from "./lab-formula.js?v=s2p-8eea3849a4f8";

export { MAX_FORMULA_LENGTH, CONTEXT_NAMES, refOf, parseFormula, refsIn, usesContext, evaluate, roundTo, checkFormulas } from "./lab-formula.js?v=s2p-8eea3849a4f8";

/* ---------- result values and the sheet ---------- */
export const MAX_TEXT_RESULT = 200;
/** One entered value for a parameter. Blank is allowed (not entered yet). Returns { ok, value } with value null when blank. */
export function validateValue(parameter, raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return { ok: true, value: null };
  if (parameter.kind === "number") {
    const s = String(raw).trim(); const n = /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? Number(s) : NaN;
    if (!Number.isFinite(n) || Math.abs(n) > 1e9) return { ok: false, error: `${parameter.name}: enter a number.` };
    return { ok: true, value: n };
  }
  const v = String(raw).replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_RESULT);
  if (parameter.kind === "choice" && !parameter.choices.includes(v)) return { ok: false, error: `${parameter.name}: choose one of the listed values.` };
  return { ok: true, value: v };
}

/** Parameters in the order their formulas can be worked out (inputs first). Assumes checkFormulas passed. */
function calcOrder(parameters) {
  const byRef = new Map(parameters.map(p => [refOf(p.code), p])), done = new Set(), order = [];
  const visit = p => {
    if (done.has(p)) return; done.add(p);
    if (p.formula) for (const d of refsIn(parseFormula(p.formula))) { const t = byRef.get(d); if (t) visit(t); }
    order.push(p);
  };
  parameters.forEach(visit);
  return order;
}

/** What a patient context needs: sex and age in days. */
export const contextFor = (patient = {}, onDate) => ({ sex: String(patient.gender || patient.sex || "").toLowerCase(), ageDays: Number.isInteger(patient.ageDays) && patient.ageDays >= 0 ? patient.ageDays : patientAgeDays({ dob: patient.dob, age: patient.age }, onDate) });

/**
 * Build the result sheet for a test: every parameter with its value, whether it was calculated, the band that applies to this
 * patient and the flag. `entered` is { [code]: rawValue }. Calculated parameters ignore anything entered for them.
 * flag: "normal" | "low" | "high" | "critical-low" | "critical-high" | "abnormal" | null (not judged: no value or no band).
 */
export function buildSheet(parameters, entered = {}, patient = {}, onDate) {
  const ctx = contextFor(patient, onDate), nums = {}, byCode = new Map(), problems = [];
  for (const p of calcOrder(parameters)) {
    let value = null, calculated = false, note = "";
    if (p.formula) {
      calculated = true;
      const r = evaluate(parseFormula(p.formula), nums, ctx);
      if (r.ok) value = roundTo(r.value, p.decimals); else note = `Not calculable: ${r.reason}.`;
    } else {
      const checked = validateValue(p, entered[p.code]);
      if (!checked.ok) problems.push(checked.error); else value = checked.value;
    }
    if (p.kind === "number" && value !== null) nums[refOf(p.code)] = value;
    const range = p.ranges?.length ? pickRange(p.ranges, ctx) : null;
    let flag = null;
    if (value !== null && range) {
      if (p.kind === "number") flag = classify(value, range);
      else if (range.expected !== undefined) flag = String(value).toLowerCase() === String(range.expected).toLowerCase() ? "normal" : "abnormal";
    }
    byCode.set(p.code, { code: p.code, name: p.name, kind: p.kind, formula: p.formula || "", formulaId: p.formulaId || "", formulaVersion: p.formulaVersion || 0, unit: p.unit || "", decimals: p.decimals, choices: p.choices || [], heading: p.heading || "", value, calculated, flag, range: range || null, note });
  }
  return { rows: parameters.map(p => byCode.get(p.code)), problems, context: ctx };
}

export const FLAG_LABEL = { low: "Low", high: "High", "critical-low": "Critical low", "critical-high": "Critical high", abnormal: "Abnormal", normal: "Normal" };

/* ---------- samples ---------- */
export const SAMPLE_STATUSES = ["pending", "collected", "received", "processing", "completed", "rejected"];
const SAMPLE_NEXT = { pending: ["collected"], collected: ["received", "rejected"], received: ["processing", "rejected"], processing: ["completed", "rejected"], completed: [], rejected: [] };
export const canMoveSample = (from, to) => (SAMPLE_NEXT[from] || []).includes(to);
export const nextSampleStatus = from => (SAMPLE_NEXT[from] || []).find(s => s !== "rejected") || "";
export const SAMPLE_REASON_MIN = 3;

/** Group an order's tests into samples, one per sample type ("none" needs no sample). Accession = the order's sample number + a running suffix. */
export function planSamples(orderSampleNo, tests = []) {
  const types = [...new Set(tests.map(t => t.sampleType || "blood").filter(type => type !== "none"))].sort();
  return types.map((sampleType, i) => ({ sampleType, accession: `${orderSampleNo}-${i + 1}`, testIds: tests.filter(t => (t.sampleType || "blood") === sampleType).map(t => t.id) }));
}
export const recollectAccession = (accession, attempt) => `${String(accession).replace(/-R\d+$/, "")}-R${attempt}`;

/* ---------- barcode (Code 39) ---------- */
// Code 39 encodes digits, capital letters and - . space. Each character is 9 elements (5 bars, 4 spaces) of which 3 are wide.
const C39 = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
  A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn", G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn",
  K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww", O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn", S: "nnwnnnwwn", T: "nnnnwnwwn",
  U: "wwnnnnnnw", V: "nwwnnnnnw", W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn", "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn"
};
export const CODE39_PATTERNS = C39;
export const code39Valid = text => /^[0-9A-Z. -]{1,30}$/.test(String(text));
/** The bar/space widths (in modules, narrow = 1, wide = 3) for a text, start and stop included. Throws if the text cannot be encoded. */
export function code39Widths(text) {
  if (!code39Valid(text)) throw new Error("This text cannot be a Code 39 barcode.");
  const widths = [];
  [...`*${text}*`].forEach((ch, index, all) => { for (const e of C39[ch]) widths.push(e === "w" ? 3 : 1); if (index < all.length - 1) widths.push(1); });
  return widths;
}
/** An SVG string for a barcode. Bars are black on white with a quiet zone; the text is printed below. */
export function code39Svg(text, { height = 40, module = 1.6 } = {}) {
  const widths = code39Widths(text), quiet = 10 * module; let x = quiet, bars = "";
  widths.forEach((w, i) => { if (i % 2 === 0) bars += `<rect x="${(x).toFixed(2)}" y="0" width="${(w * module).toFixed(2)}" height="${height}"/>`; x += w * module; });
  const total = x + quiet, label = String(text).replace(/[&<>"]/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total.toFixed(2)} ${height + 14}" width="${total.toFixed(0)}" height="${height + 14}" role="img" aria-label="Barcode ${label}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${bars}</g><text x="${(total / 2).toFixed(2)}" y="${height + 11}" font-family="monospace" font-size="10" text-anchor="middle">${label}</text></svg>`;
}
