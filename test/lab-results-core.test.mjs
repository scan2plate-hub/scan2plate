// Every number here is a synthetic fixture ("Part A", unit "u"). None is a clinical value.
import test from "node:test";
import assert from "node:assert/strict";
import { parseFormula, refsIn, evaluate, roundTo, checkFormulas, refOf, validateValue, buildSheet, planSamples, canMoveSample, nextSampleStatus, recollectAccession, code39Widths, code39Svg, code39Valid, CODE39_PATTERNS } from "../public/js/lab-results-core.js";
import { validateTestDefinition } from "../public/js/lab-catalogue-core.js";

const calc = (formula, values = {}) => { const r = evaluate(parseFormula(formula), values); return r.ok ? r.value : null; };

test("formulas: precedence, parentheses, unary minus, functions, case-insensitive names", () => {
  assert.equal(calc("1 + 2 * 3"), 7);
  assert.equal(calc("(1 + 2) * 3"), 9);
  assert.equal(calc("10 - 4 - 3"), 3, "left to right");
  assert.equal(calc("2 * -3"), -6);
  assert.equal(calc("-(2 + 3)"), -5);
  assert.equal(calc("8 / 4 / 2"), 1);
  assert.equal(calc("a / b * 100", { A: 30, B: 60 }), 50);
  assert.equal(calc("round(10 / 3, 2)"), 3.33);
  assert.equal(calc("MIN(3, 1, 2)"), 1);
  assert.equal(calc("max(3, 1, 2)"), 3);
  assert.equal(calc("ABS(-4.5)"), 4.5);
  assert.equal(calc(".5 + .25"), 0.75);
});

test("formulas never guess: missing input, division by zero and non-finite results are 'not calculable'", () => {
  assert.equal(calc("a / b", { A: 1 }), null, "B missing");
  assert.equal(calc("a / b", { A: 1, B: null }), null);
  assert.equal(calc("a / b", { A: 1, B: "" }), null);
  assert.equal(calc("a / b", { A: 1, B: 0 }), null, "divide by zero is not 0 and not Infinity");
  assert.equal(evaluate(parseFormula("a / b"), { A: 1, B: 0 }).reason, "division by zero");
  assert.equal(calc("1 / (2 - 2)"), null);
  assert.equal(calc("round(1, 9)"), null, "ROUND limited to 0-6 decimals");
  assert.equal(calc("round(1, 1.5)"), null);
  assert.equal(calc("a * b", { A: 1e200, B: 1e200 }), null, "overflow to Infinity");
  assert.equal(calc("a", { A: "abc" }), null);
});

test("formulas are parsed, never executed: code-like input is a syntax error", () => {
  for (const bad of ["constructor", "process.exit()", "1; alert(1)", "a.b", "a[0]", "`x`", "a ? b : c", "alert(1)", "(1 + 2", "1 +", "* 3", "1 2", "round(1)", "abs()", "min()", "", "   ", "x".repeat(201), "1 ** 2", "1 && 2", "'a'", "__proto__"]) {
    let error = ""; try { evaluate(parseFormula(bad), {}); } catch (e) { error = e.message; }
    assert.ok(error || calc(bad) === null, `must not evaluate: ${bad.slice(0, 30)}`);
  }
  assert.throws(() => parseFormula("alert(1)"), /Unknown function/);
  assert.throws(() => parseFormula("a ? b : c"), /Unexpected character/);
  assert.equal(calc("__proto__", {}), null, "an unknown name is just a missing value");
  assert.equal(calc("constructor", {}), null);
  globalThis.__pwned = 0; try { parseFormula("globalThis.__pwned = 1"); } catch {} assert.equal(globalThis.__pwned, 0);
});

test("rounding is half away from zero without binary drift", () => {
  assert.equal(roundTo(1.005, 2), 1.01);
  assert.equal(roundTo(2.5, 0), 3);
  assert.equal(roundTo(-2.5, 0), -3);
  assert.equal(roundTo(0.1 + 0.2, 2), 0.3);
  assert.equal(roundTo(1234.5678, 1), 1234.6);
  assert.equal(roundTo(-0.004, 2), -0);
});

test("checkFormulas: unknown names, self use, wrong types and circles are refused", () => {
  const P = (name, extra = {}) => ({ name, code: name.toUpperCase().replace(/ /g, "-"), kind: "number", ...extra });
  assert.equal(checkFormulas([P("A"), P("B", { formula: "a * 2" })]), "");
  assert.match(checkFormulas([P("A"), P("B", { formula: "a * zz" })]), /not a parameter/);
  assert.match(checkFormulas([P("A", { formula: "a + 1" })]), /own value/);
  assert.match(checkFormulas([P("A", { formula: "b" }), P("B", { formula: "a" })]), /circle/);
  assert.match(checkFormulas([P("A"), P("B", { kind: "text" }), P("C", { formula: "b" })]), /not a number/);
  assert.match(checkFormulas([P("A"), P("T", { kind: "text", formula: "a" })]), /only a number/);
  assert.match(checkFormulas([P("A"), P("B", { formula: "a +" })]), /B:/);
  assert.equal(refOf("PART-A"), "PART_A");
  assert.equal(refOf("1ST"), "P_1ST");
  assert.deepEqual([...refsIn(parseFormula("a + b * round(c, 1)"))].sort(), ["A", "B", "C"]);
});

test("definitions: formulas are checked when a test is saved, and formula names must be unique", () => {
  const ok = validateTestDefinition({ name: "Panel", price: 1, parameters: [{ name: "Part A" }, { name: "Part B" }, { name: "Ratio", formula: "part_a / part_b" }] });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.parameters[2].formula, "part_a / part_b");
  assert.equal(validateTestDefinition({ name: "Panel", price: 1, parameters: [{ name: "Part A" }, { name: "Ratio", formula: "part_a / nope" }] }).ok, false);
  assert.equal(validateTestDefinition({ name: "Panel", price: 1, parameters: [{ name: "A B" }, { name: "A_B" }] }).ok, false, "A-B and A_B would both be called A_B");
  assert.equal(validateTestDefinition({ name: "Panel", price: 1, parameters: [{ name: "T", kind: "text", formula: "1" }] }).value.parameters.length, 1, "a text parameter's formula is dropped, not applied");
  assert.equal(validateTestDefinition({ name: "Panel", price: 1, parameters: [{ name: "T", kind: "text", formula: "1" }] }).value.parameters[0].formula, "");
});

test("an entered value is checked per parameter type; blank means not entered", () => {
  const num = { name: "N", kind: "number" }, txt = { name: "T", kind: "text" }, ch = { name: "C", kind: "choice", choices: ["Pale", "Dark"] };
  assert.deepEqual(validateValue(num, " 12.5 "), { ok: true, value: 12.5 });
  assert.deepEqual(validateValue(num, ""), { ok: true, value: null });
  assert.deepEqual(validateValue(num, null), { ok: true, value: null });
  for (const bad of ["abc", "1e5", "1,5", "NaN", "Infinity", "12 3", "--1", "1e400", "9999999999"]) assert.equal(validateValue(num, bad).ok, false, bad);
  assert.equal(validateValue(num, "-3").value, -3);
  assert.equal(validateValue(num, ".5").value, 0.5);
  assert.ok(!/[<>]/.test(validateValue(txt, "<b>x</b>").value), "markup characters stripped");
  assert.equal(validateValue(ch, "Pale").value, "Pale");
  assert.equal(validateValue(ch, "Other").ok, false);
});

const PARAMS = () => validateTestDefinition({ name: "Panel", price: 1, parameters: [
  { name: "Part A", unit: "u", decimals: 1, ranges: [{ sex: "male", ageMinDays: 6570, low: 10, high: 20, criticalLow: 5, criticalHigh: 40 }, { sex: "female", ageMinDays: 6570, low: 8, high: 18 }, { sex: "any", ageMinDays: 0, ageMaxDays: 6570, low: 1, high: 2 }] },
  { name: "Part B", unit: "u", decimals: 1 },
  { name: "Ratio", decimals: 2, formula: "part_a / part_b * 100", ranges: [{ low: 20, high: 80 }] },
  { name: "Colour", kind: "choice", choices: "Pale,Dark", ranges: [{ expected: "Pale" }] }
] }).value.parameters;

test("buildSheet: flags use the patient's own band, formulas fill derived values, nothing is judged without a band", () => {
  const ps = PARAMS();
  const man = buildSheet(ps, { "PART-A": "25", "PART-B": "50", COLOUR: "Dark" }, { gender: "male", age: 30 });
  const row = code => man.rows.find(r => r.code === code);
  assert.equal(row("PART-A").flag, "high");
  assert.equal(row("PART-B").flag, null, "no range configured: not judged");
  assert.equal(row("RATIO").value, 50);
  assert.equal(row("RATIO").calculated, true);
  assert.equal(row("RATIO").flag, "normal");
  assert.equal(row("COLOUR").flag, "abnormal");
  const woman = buildSheet(ps, { "PART-A": "25" }, { gender: "female", age: 30 });
  assert.equal(woman.rows[0].flag, "high");
  assert.equal(buildSheet(ps, { "PART-A": "19" }, { gender: "female", age: 30 }).rows[0].flag, "high", "19 is above the female band");
  assert.equal(buildSheet(ps, { "PART-A": "19" }, { gender: "male", age: 30 }).rows[0].flag, "normal");
  assert.equal(buildSheet(ps, { "PART-A": "1.5" }, { gender: "male", age: 5 }).rows[0].flag, "normal", "a child uses the any band");
  assert.equal(buildSheet(ps, { "PART-A": "3" }, { gender: "male", age: 5 }).rows[0].flag, "high");
  assert.equal(buildSheet(ps, { "PART-A": "45" }, { gender: "male", age: 30 }).rows[0].flag, "critical-high");
  assert.equal(buildSheet(ps, { "PART-A": "5" }, { gender: "male", age: 30 }).rows[0].flag, "critical-low");
  assert.equal(buildSheet(ps, { "PART-A": "15" }, { gender: "male" }).rows[0].flag, null, "unknown age and only age-limited bands for men: not judged");
  assert.equal(buildSheet(ps, { "PART-A": "15" }, {}).rows[0].flag, null, "unknown sex and age: not judged");
  const missing = buildSheet(ps, { "PART-A": "30" }, { gender: "male", age: 30 });
  assert.equal(missing.rows[2].value, null);
  assert.match(missing.rows[2].note, /Not calculable/);
  const zero = buildSheet(ps, { "PART-A": "30", "PART-B": "0" }, { gender: "male", age: 30 });
  assert.equal(zero.rows[2].value, null, "division by zero is not 0");
  assert.match(zero.rows[2].note, /division by zero/);
  assert.equal(buildSheet(ps, { RATIO: "99", "PART-A": "30", "PART-B": "60" }, { gender: "male", age: 30 }).rows[2].value, 50, "a value typed for a calculated parameter is ignored");
  assert.equal(buildSheet(ps, { "PART-A": "x" }, { gender: "male", age: 30 }).problems.length, 1);
});

test("calculated values chain in dependency order whatever order they are listed in", () => {
  const ps = validateTestDefinition({ name: "Chain", price: 1, parameters: [{ name: "Third", formula: "second * 2", decimals: 1 }, { name: "Second", formula: "first + 1", decimals: 1 }, { name: "First", decimals: 1 }] }).value.parameters;
  const sheet = buildSheet(ps, { FIRST: "4" }, {});
  assert.deepEqual(sheet.rows.map(r => [r.code, r.value]), [["THIRD", 10], ["SECOND", 5], ["FIRST", 4]]);
  assert.deepEqual(buildSheet(ps, {}, {}).rows.map(r => r.value), [null, null, null]);
});

test("sample states: forward only, rejection from the lab side, completed and rejected are final", () => {
  assert.equal(canMoveSample("pending", "collected"), true);
  assert.equal(canMoveSample("pending", "received"), false);
  assert.equal(canMoveSample("pending", "rejected"), false, "nothing to reject before it is collected");
  assert.equal(canMoveSample("collected", "received"), true);
  assert.equal(canMoveSample("received", "processing"), true);
  assert.equal(canMoveSample("processing", "completed"), true);
  for (const s of ["collected", "received", "processing"]) assert.equal(canMoveSample(s, "rejected"), true, s);
  for (const to of ["pending", "collected", "received", "processing", "completed", "rejected"]) { assert.equal(canMoveSample("completed", to), false); assert.equal(canMoveSample("rejected", to), false); }
  assert.equal(nextSampleStatus("pending"), "collected");
  assert.equal(nextSampleStatus("processing"), "completed");
  assert.equal(nextSampleStatus("completed"), "");
});

test("one sample per sample type, accession from the order's sample number; 'none' needs no sample", () => {
  const plan = planSamples("260105-014", [{ id: "a", sampleType: "urine" }, { id: "b", sampleType: "blood" }, { id: "c", sampleType: "blood" }, { id: "d", sampleType: "none" }]);
  assert.deepEqual(plan.map(p => [p.sampleType, p.accession, p.testIds]), [["blood", "260105-014-1", ["b", "c"]], ["urine", "260105-014-2", ["a"]]]);
  assert.deepEqual(planSamples("x", []), []);
  assert.equal(recollectAccession("260105-014-1", 1), "260105-014-1-R1");
  assert.equal(recollectAccession("260105-014-1-R1", 2), "260105-014-1-R2");
});

test("barcode: Code 39 table matches a reference implementation, and bad text is refused", () => {
  // Golden strings produced by the independent JsBarcode library (bars 1, spaces 0; start/stop included).
  const bin = text => { let out = ""; code39Widths(text).forEach((w, i) => { out += (i % 2 === 0 ? "1" : "0").repeat(w); }); return out; };
  assert.equal(bin("0"), "10001011101110101010001110111010100010111011101");
  assert.equal(bin("A"), "10001011101110101110101000101110100010111011101");
  assert.equal(Object.keys(CODE39_PATTERNS).length, 40);
  const seen = new Set();
  for (const [ch, pattern] of Object.entries(CODE39_PATTERNS)) {
    assert.equal(pattern.length, 9, ch); assert.equal([...pattern].filter(c => c === "w").length, 3, `${ch} has exactly 3 wide elements`);
    assert.ok(!seen.has(pattern), `${ch} is unique`); seen.add(pattern);
  }
  assert.equal(code39Widths("A1").length, 4 * 9 + 3, "four characters plus three gaps");
  assert.equal(code39Valid("260105-014-1"), true);
  for (const bad of ["abc", "A*B", "", "A_B", "é", "A".repeat(31), "<svg>"]) { assert.equal(code39Valid(bad), false, bad); assert.throws(() => code39Widths(bad)); }
  const svg = code39Svg("260105-014-1");
  assert.match(svg, /^<svg /); assert.ok(!/<script|onload/i.test(svg)); assert.match(svg, /aria-label="Barcode 260105-014-1"/);
});
