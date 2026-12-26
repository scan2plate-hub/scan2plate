/* =========================================================
   LAB FORMULA REGISTRY CORE: what a registered calculation is, and the rules for changing its status. Pure: no I/O.

   A registered formula is a named, VERSIONED calculation: its inputs, the expression the engine runs (lab-formula.js), the
   conditions it needs, who it applies to, how it rounds, and worked examples. A version is never edited in place: a change is
   a new version. Each version has a status:
     draft            new or revised, not yet checked by anyone
     source_verified  brought in from a stated source, awaiting validation by a qualified person
     validated        approved by a named person; ONLY a validated version can be applied to a catalogue test
     retired          no longer to be applied
   Nothing here is clinical content: every expression, unit and example comes from whoever registers it.
========================================================= */
import { parseFormula, refsIn, usesContext, evaluate, roundTo, CONTEXT_NAMES, MAX_FORMULA_LENGTH } from "./lab-formula.js?v=s2p-5a967d4b9680";

export const FORMULA_STATUSES = ["draft", "source_verified", "validated", "retired"];
export const MAX_INPUTS = 12, MAX_EXAMPLES = 20;
const RESERVED = new Set(["ROUND", "MIN", "MAX", "ABS", "IF", "AND", "OR", "NOT", "SQRT", "LN", "LOG10", "EXP", "NA", ...CONTEXT_NAMES]);
const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const blank = v => v === undefined || v === null || String(v).trim() === "";
export const idOk = id => /^[A-Z0-9][A-Z0-9_.-]{2,59}$/.test(String(id || ""));
export const codeOk = c => /^[A-Z][A-Z0-9_]{0,39}$/.test(String(c || ""));
export const ageDaysOf = years => Math.round(Number(years) * 365.25);

/** Validate a formula definition (one version's content). Returns { ok, errors, value }. */
export function validateFormulaDef(input = {}) {
  const errors = [];
  const id = text(input.id, 60).toUpperCase();
  if (!idOk(id)) errors.push("The formula id must be 3 to 60 characters: capitals, digits, dot, dash or underscore (for example CALC.GLOBULIN).");
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the formula name.");
  const outputCode = text(input.outputCode, 40).toUpperCase();
  if (!codeOk(outputCode) || RESERVED.has(outputCode)) errors.push("The output code must be capitals, digits and underscores, starting with a letter, and not a reserved word.");
  const precision = blank(input.precision) ? 2 : Number(input.precision);
  if (!Number.isInteger(precision) || precision < 0 || precision > 6) errors.push("Precision must be 0 to 6 decimals.");
  const inputs = [], seen = new Set();
  const rawInputs = Array.isArray(input.inputs) ? input.inputs : [];
  if (rawInputs.length > MAX_INPUTS) errors.push(`At most ${MAX_INPUTS} inputs.`);
  for (const raw of rawInputs.slice(0, MAX_INPUTS)) {
    const code = text(raw?.code, 40).toUpperCase();
    if (!codeOk(code) || RESERVED.has(code)) { errors.push(`Input "${code || "?"}" needs a code of capitals, digits and underscores that is not a reserved word.`); continue; }
    if (seen.has(code)) { errors.push(`Input ${code} is listed twice.`); continue; }
    seen.add(code);
    const aliases = [...new Set((Array.isArray(raw.aliases) ? raw.aliases : []).map(a => text(a, 40).toUpperCase()).filter(codeOk))].slice(0, 8);
    inputs.push({ code, unit: text(raw.unit, 20), label: text(raw.label, 60), aliases });
  }
  if (seen.has(outputCode)) errors.push("The output cannot also be an input.");
  const outputAliases = [...new Set((Array.isArray(input.outputAliases) ? input.outputAliases : []).map(x => text(x, 40).toUpperCase()).filter(codeOk))].slice(0, 8);
  const expression = String(input.expression ?? "").trim();
  let executable = false;
  if (expression) {
    if (expression.length > MAX_FORMULA_LENGTH) errors.push(`The expression can be at most ${MAX_FORMULA_LENGTH} characters.`);
    else try {
      const tree = parseFormula(expression);
      const used = [...refsIn(tree)];
      for (const r of used) if (!seen.has(r)) errors.push(`The expression uses "${r}", which is not a listed input.`);
      executable = !errors.length;
      void usesContext(tree);
    } catch (e) { errors.push(`Expression: ${e.message}`); }
  }
  const formulaText = text(input.formulaText, 300);
  if (!formulaText) errors.push("Write the formula in words or symbols for people to read (formula text).");
  const source = input.sourceRef && typeof input.sourceRef === "object" ? input.sourceRef : {};
  const url = text(source.url, 300);
  if (url && !/^https:\/\//i.test(url)) errors.push("A source link must start with https://.");
  const examples = [];
  const rawExamples = Array.isArray(input.examples) ? input.examples : [];
  if (rawExamples.length > MAX_EXAMPLES) errors.push(`At most ${MAX_EXAMPLES} examples.`);
  rawExamples.slice(0, MAX_EXAMPLES).forEach((ex, i) => {
    const vals = {};
    for (const [k, v] of Object.entries(ex?.inputs || {})) { const code = String(k).toUpperCase(); if (!seen.has(code)) errors.push(`Example ${i + 1}: "${k}" is not an input.`); else if (!Number.isFinite(Number(v))) errors.push(`Example ${i + 1}: ${k} must be a number.`); else vals[code] = Number(v); }
    const ctx = {};
    if (ex?.context?.sex) ctx.sex = String(ex.context.sex).toLowerCase() === "female" ? "female" : String(ex.context.sex).toLowerCase() === "male" ? "male" : "";
    if (!blank(ex?.context?.ageYears)) { const a = Number(ex.context.ageYears); if (!Number.isFinite(a) || a < 0 || a > 150) errors.push(`Example ${i + 1}: age must be 0 to 150 years.`); else ctx.ageYears = a; }
    const expected = ex?.expected === null || ex?.expected === undefined || ex.expected === "" ? null : Number(ex.expected);
    if (expected !== null && !Number.isFinite(expected)) errors.push(`Example ${i + 1}: the expected result must be a number, or empty when the result should be "not calculable".`);
    examples.push({ inputs: vals, context: ctx, expected, note: text(ex?.note, 160) });
  });
  return {
    ok: !errors.length, errors,
    value: {
      id, name, panel: text(input.panel, 60), outputCode, outputAliases, outputUnit: text(input.outputUnit, 30), precision, inputs, expression, executable,
      formulaText, conditions: text(input.conditions, 400), population: text(input.population, 300), referenceNote: text(input.referenceNote, 300),
      interpretation: text(input.interpretation, 400), validationRules: text(input.validationRules, 400), limitations: text(input.limitations, 400),
      sourceRef: { title: text(source.title, 200), url, type: text(source.type, 30), year: Number.isInteger(Number(source.year)) && Number(source.year) > 1800 ? Number(source.year) : null },
      examples
    }
  };
}

/** Run one example through the engine. Returns { ok, got, reason }. */
export function runExample(def, example) {
  const ctx = { sex: example.context?.sex || "", ageDays: example.context?.ageYears === undefined ? undefined : ageDaysOf(example.context.ageYears) };
  const r = evaluate(parseFormula(def.expression), example.inputs || {}, ctx);
  if (!r.ok) return { ok: example.expected === null, got: null, reason: r.reason };
  const got = roundTo(r.value, def.precision);
  if (example.expected === null) return { ok: false, got, reason: "expected not calculable" };
  return { ok: Math.abs(got - roundTo(example.expected, def.precision)) < 1e-9, got };
}
export function runExamples(def) {
  if (!def.expression) return { total: 0, passed: 0, failed: [] };
  const failed = [];
  def.examples.forEach((ex, i) => { const r = runExample(def, ex); if (!r.ok) failed.push({ example: i + 1, expected: ex.expected, got: r.got, reason: r.reason || "" }); });
  return { total: def.examples.length, passed: def.examples.length - failed.length, failed };
}

/** May this version be marked validated? Needs an expression, at least one example, and every example passing. */
export function canValidate(def, status) {
  if (!["draft", "source_verified"].includes(status)) return { ok: false, error: status === "validated" ? "This version is already validated." : "A retired version cannot be validated." };
  if (!def.expression) return { ok: false, error: "This formula has no executable expression, so it cannot be validated." };
  if (!def.examples.length) return { ok: false, error: "Add at least one worked example before validating." };
  const r = runExamples(def);
  if (r.failed.length) return { ok: false, error: `Example ${r.failed[0].example} does not give the expected result (got ${r.failed[0].got ?? "not calculable"}).` };
  return { ok: true };
}

/** Rewrite an expression's input names to the parameter codes of one test (quoted text is left alone). */
export function mapExpression(expression, mapping) {
  return expression.replace(/"(?:[^"\\\n]|\\.)*"|[A-Za-z_][A-Za-z0-9_]*/g, token => (token[0] === '"' ? token : (mapping[token.toUpperCase()] ?? token)));
}
