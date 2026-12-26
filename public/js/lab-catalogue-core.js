/* =========================================================
   LAB CATALOGUE CORE (Phase 1): the test definition model. No I/O.
   Shared by the backend (enforces) and the dashboard (forms, import preview).

   WHAT THIS IS: a test has parameters; a numeric parameter has a unit and
   reference-range BANDS by sex and age. This file validates that structure and
   picks the band that applies to a patient.

   WHAT THIS IS NOT: it contains NO medical content. No reference value, unit
   or formula is built in or suggested. Every number comes from the laboratory
   that enters or imports it, and the laboratory is responsible for its
   clinical correctness. Ages are stored in whole days (1 month = 30 days and
   1 year = 365 days when entered in those units: an approximation the lab
   chooses its bands around).
========================================================= */
import { validateTest } from "./lab-core.js?v=s2p-4e5e8e9d27b6";
import { GST_RATES } from "./billing-core.js?v=s2p-4e5e8e9d27b6";
import { refOf, checkFormulas, MAX_FORMULA_LENGTH } from "./lab-formula.js?v=s2p-4e5e8e9d27b6";

export const PARAM_KINDS = ["number", "text", "choice"];
export const SEXES = ["any", "male", "female"];
export const MAX_PARAMETERS = 60;
export const MAX_RANGES = 12;
export const MAX_CHOICES = 20;
export const MAX_IMPORT_ROWS = 1000;
export const MAX_PROFILE_TESTS = 60;
export const DAYS = { day: 1, month: 30, year: 365 };
export const MAX_AGE_DAYS = 150 * 365;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const blank = value => value === undefined || value === null || value === "";
const num = value => (blank(value) ? null : Number(value));
const codeOf = (value, max = 16) => text(value, max).toUpperCase().replace(/\s+/g, "-").replace(/[^A-Z0-9_-]/g, "").replace(/^-+|-+$/g, "");

/** An age typed as a number and a unit, as whole days. */
export function ageToDays(value, unit = "year") {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || !DAYS[unit]) return NaN;
  return Math.round(n * DAYS[unit]);
}
/** A patient's age in days: from the date of birth when known, otherwise from the age in years. null when neither is usable. */
export function patientAgeDays({ dob, age } = {}, onDate = new Date()) {
  if (dob && /^\d{4}-\d{2}-\d{2}$/.test(String(dob))) {
    const days = Math.floor((Date.UTC(onDate.getUTCFullYear(), onDate.getUTCMonth(), onDate.getUTCDate()) - Date.parse(`${dob}T00:00:00Z`)) / 86_400_000);
    if (Number.isFinite(days) && days >= 0 && days <= MAX_AGE_DAYS) return days;
  }
  const years = Number(age);
  return blank(age) || !Number.isFinite(years) || years < 0 || years > 150 ? null : Math.round(years * 365);
}

/** One reference band. Returns { ok, error, value }. A numeric band needs at least one limit. */
export function validateRange(input = {}, kind = "number") {
  const sex = String(input.sex || "any").toLowerCase();
  if (!SEXES.includes(sex)) return { ok: false, error: "Choose a valid sex for the range." };
  const ageMinDays = blank(input.ageMinDays) ? 0 : Number(input.ageMinDays);
  const ageMaxDays = blank(input.ageMaxDays) ? MAX_AGE_DAYS : Number(input.ageMaxDays);
  if (![ageMinDays, ageMaxDays].every(Number.isInteger) || ageMinDays < 0 || ageMaxDays > MAX_AGE_DAYS) return { ok: false, error: "Age limits must be whole days within 0 to 150 years." };
  if (ageMinDays >= ageMaxDays) return { ok: false, error: "A range's starting age must be lower than its ending age." };
  const base = { sex, ageMinDays, ageMaxDays, note: text(input.note, 120) };
  if (kind !== "number") {
    const expected = text(input.expected, 80);
    if (!expected) return { ok: false, error: "Enter the expected (normal) value for this range." };
    return { ok: true, value: { ...base, expected } };
  }
  const [low, high, criticalLow, criticalHigh] = [num(input.low), num(input.high), num(input.criticalLow), num(input.criticalHigh)];
  const given = { low, high, criticalLow, criticalHigh };
  for (const [key, value] of Object.entries(given)) if (value !== null && !Number.isFinite(value)) return { ok: false, error: `${key} must be a number.` };
  if (low === null && high === null) return { ok: false, error: "Enter at least a low or a high limit." };
  if (low !== null && high !== null && low > high) return { ok: false, error: "The low limit cannot be above the high limit." };
  if (criticalLow !== null && low !== null && criticalLow > low) return { ok: false, error: "The critical low must not be above the low limit." };
  if (criticalHigh !== null && high !== null && criticalHigh < high) return { ok: false, error: "The critical high must not be below the high limit." };
  return { ok: true, value: { ...base, low, high, criticalLow, criticalHigh } };
}

/** Two bands for the same sex group may not cover the same ages, or a result could match two of them. */
export function findRangeOverlap(ranges) {
  for (let i = 0; i < ranges.length; i++) for (let j = i + 1; j < ranges.length; j++) {
    const a = ranges[i], b = ranges[j];
    if (a.sex === b.sex && a.ageMinDays < b.ageMaxDays && b.ageMinDays < a.ageMaxDays) return [i, j];
  }
  return null;
}

/**
 * The band that applies to a patient. A band for the patient's own sex beats an "any" band; a patient of unknown or other
 * sex only matches "any". Age is [min, max): a patient exactly at a boundary belongs to the older band. Returns null when
 * nothing matches (including an unknown age when every band is age-limited), never a guess.
 */
export function pickRange(ranges = [], { sex, ageDays } = {}) {
  const s = String(sex || "").toLowerCase();
  const fits = r => (ageDays === null || ageDays === undefined ? r.ageMinDays === 0 && r.ageMaxDays >= MAX_AGE_DAYS : ageDays >= r.ageMinDays && ageDays < r.ageMaxDays);
  const own = ranges.find(r => r.sex !== "any" && r.sex === s && fits(r));
  return own || ranges.find(r => r.sex === "any" && fits(r)) || null;
}

/** Where a numeric value sits against a band: low, high, critical-low, critical-high or normal. Null when it cannot be judged. */
export function classify(value, range) {
  const v = Number(value);
  if (!range || blank(value) || !Number.isFinite(v) || range.expected !== undefined) return null;
  if (range.criticalLow !== null && range.criticalLow !== undefined && v <= range.criticalLow) return "critical-low";
  if (range.criticalHigh !== null && range.criticalHigh !== undefined && v >= range.criticalHigh) return "critical-high";
  if (range.low !== null && range.low !== undefined && v < range.low) return "low";
  if (range.high !== null && range.high !== undefined && v > range.high) return "high";
  return "normal";
}

export function validateParameter(input = {}) {
  const name = text(input.name, 80);
  if (name.length < 1) return { ok: false, error: "Every parameter needs a name." };
  const kind = String(input.kind || "number").toLowerCase();
  if (!PARAM_KINDS.includes(kind)) return { ok: false, error: `${name}: choose number, text or choice.` };
  const decimals = blank(input.decimals) ? 1 : Number(input.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) return { ok: false, error: `${name}: decimals must be 0 to 6.` };
  let choices = [];
  if (kind === "choice") {
    choices = [...new Set((Array.isArray(input.choices) ? input.choices : String(input.choices || "").split(/[,;\n|]/)).map(c => text(c, 40)).filter(Boolean))];
    if (choices.length < 2 || choices.length > MAX_CHOICES) return { ok: false, error: `${name}: give 2 to ${MAX_CHOICES} choices.` };
  }
  const rawRanges = Array.isArray(input.ranges) ? input.ranges : [];
  if (rawRanges.length > MAX_RANGES) return { ok: false, error: `${name}: at most ${MAX_RANGES} ranges.` };
  const ranges = [];
  for (const raw of rawRanges) {
    const r = validateRange(raw, kind === "number" ? "number" : "text");
    if (!r.ok) return { ok: false, error: `${name}: ${r.error}` };
    if (kind === "choice" && !choices.includes(r.value.expected)) return { ok: false, error: `${name}: the expected value must be one of the choices.` };
    ranges.push(r.value);
  }
  if (findRangeOverlap(ranges)) return { ok: false, error: `${name}: two ranges for the same sex cover the same ages.` };
  return { ok: true, value: { name, code: codeOf(input.code || name), kind, unit: kind === "number" ? text(input.unit, 20) : "", decimals: kind === "number" ? decimals : 0, choices, ranges, heading: text(input.heading, 80), formula: kind === "number" ? String(input.formula ?? "").trim().slice(0, MAX_FORMULA_LENGTH + 1) : "", ...(kind === "number" && input.formula && input.formulaId ? { formulaId: text(input.formulaId, 60), formulaVersion: Number.isInteger(Number(input.formulaVersion)) && Number(input.formulaVersion) > 0 ? Number(input.formulaVersion) : 1 } : {}) } };
}

/** A test: the existing front-office fields plus category, preparation, method and parameters. */
export function validateTestDefinition(input = {}) {
  const base = validateTest(input);
  const errors = [...base.errors];
  const rawParams = Array.isArray(input.parameters) ? input.parameters : [];
  if (rawParams.length > MAX_PARAMETERS) errors.push(`A test can have at most ${MAX_PARAMETERS} parameters.`);
  const parameters = [], seen = new Set();
  for (const raw of rawParams.slice(0, MAX_PARAMETERS)) {
    const p = validateParameter(raw);
    if (!p.ok) { errors.push(p.error); continue; }
    let code = p.value.code || `P${parameters.length + 1}`;
    if (seen.has(code)) { errors.push(`Two parameters share the code ${code}.`); continue; }
    seen.add(code);
    parameters.push({ ...p.value, code, order: parameters.length + 1 });
  }
  const refs = new Set();
  for (const p of parameters) { const ref = refOf(p.code); if (refs.has(ref)) errors.push(`Parameters ${p.code} and another one share the formula name ${ref}.`); refs.add(ref); }
  if (!errors.length) { const formulaError = checkFormulas(parameters); if (formulaError) errors.push(formulaError); }
  return {
    ok: !errors.length, errors,
    value: { ...base.value, category: text(input.category, 60), subcategory: text(input.subcategory, 60), description: text(input.description, 400), collectionNote: text(input.collectionNote, 300), preparation: text(input.preparation, 400), method: text(input.method, 80), parameters }
  };
}

/** What the live list needs: the test without its parameter detail (which stays API-only and is read on demand). */
export function listFields(def) {
  const { parameters, ...rest } = def;
  return { ...rest, paramCount: parameters.length };
}

/** A profile or package: a named bundle of catalogue tests with its own price. */
export function validateProfile(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the profile name.");
  const price = Number(input.price);
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000) errors.push("Enter a valid price (0 or more).");
  const gstPercent = blank(input.gstPercent) ? 0 : Number(input.gstPercent);
  if (!GST_RATES.includes(gstPercent)) errors.push("Choose a valid GST rate.");
  const ids = Array.isArray(input.testIds) ? [...new Set(input.testIds.map(id => String(id || "").trim()).filter(Boolean))] : [];
  if (!ids.length) errors.push("Choose at least one test for the profile.");
  if (ids.length > MAX_PROFILE_TESTS) errors.push(`A profile can have at most ${MAX_PROFILE_TESTS} tests.`);
  return { ok: !errors.length, errors, value: { name, code: codeOf(input.code, 12), price: Math.round(price * 100) / 100, gstPercent, testIds: ids, description: text(input.description, 300), active: input.active !== false } };
}

/* ---------- import ---------- */
/** A small RFC-4180 style CSV reader: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(textInput) {
  const rows = []; let row = [], field = "", quoted = false;
  const input = String(textInput ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"') { if (input[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && input[i + 1] === "\n") i++; row.push(field); field = ""; if (row.some(v => v.trim() !== "")) rows.push(row); row = []; }
    else field += c;
  }
  row.push(field); if (row.some(v => v.trim() !== "")) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim().toLowerCase().replace(/[^a-z]/g, ""));
  return rows.slice(1).map(cells => Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()])));
}
const HEADER_ALIASES = { testname: "name", test: "name", rate: "price", amount: "price", sample: "sampletype", specimen: "sampletype", hours: "turnaroundhours", reporthours: "turnaroundhours", gst: "gstpercent", prep: "preparation", group: "category" };

/**
 * Turn rows (from a CSV or a JSON array) into validated test definitions. Pure, so the browser shows the same preview the server
 * enforces. Each result: { row, ok, errors, value }. Rows are matched to the catalogue by CODE on the server (same code = update).
 * A row with no code gets none (it is created as new).
 */
export function prepareImport(rows) {
  if (!Array.isArray(rows)) return { ok: false, error: "Nothing to import.", items: [] };
  if (!rows.length) return { ok: false, error: "The file has no rows.", items: [] };
  if (rows.length > MAX_IMPORT_ROWS) return { ok: false, error: `Import at most ${MAX_IMPORT_ROWS} tests at a time.`, items: [] };
  const seenCodes = new Map();
  const items = rows.map((raw, index) => {
    const source = {};
    for (const [key, value] of Object.entries(raw || {})) {
      const k = String(key).toLowerCase().replace(/[^a-z]/g, "");
      source[HEADER_ALIASES[k] || k] = value;
    }
    const input = {
      name: source.name, code: source.code, price: source.price, category: source.category, subcategory: source.subcategory, description: source.description, collectionNote: source.collectionnote || source.collection, preparation: source.preparation, method: source.method,
      sampleType: String(source.sampletype || "blood").toLowerCase(), turnaroundHours: blank(source.turnaroundhours) ? undefined : Number(source.turnaroundhours),
      gstPercent: blank(source.gstpercent) ? undefined : Number(source.gstpercent), fasting: /^(1|y|yes|true)$/i.test(String(source.fasting ?? "")), parameters: source.parameters
    };
    const checked = validateTestDefinition(input);
    const errors = [...checked.errors];
    const code = checked.value.code;
    if (code) { if (seenCodes.has(code)) errors.push(`Code ${code} is used by row ${seenCodes.get(code)} as well.`); else seenCodes.set(code, index + 1); }
    return { row: index + 1, ok: !errors.length, errors, value: checked.value };
  });
  return { ok: true, items, valid: items.filter(i => i.ok).length, invalid: items.filter(i => !i.ok).length };
}
