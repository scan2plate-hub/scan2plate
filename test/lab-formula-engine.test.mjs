// Worked by hand. Synthetic numbers only: nothing here is a clinical formula or value.
import test from "node:test";
import assert from "node:assert/strict";
import { parseFormula, evaluate, refsIn, usesContext, checkFormulas, MAX_FORMULA_LENGTH } from "../public/js/lab-formula.js";
import { buildSheet } from "../public/js/lab-results-core.js";
import { validateFormulaDef, runExamples, canValidate, mapExpression } from "../public/js/lab-formula-registry-core.js";

const ev = (f, values = {}, ctx = {}) => evaluate(parseFormula(f), values, ctx);
const val = (f, values, ctx) => { const r = ev(f, values, ctx); assert.equal(r.ok, true, `${f}: ${r.reason}`); return r.value; };

test("power, unary minus and precedence", () => {
  assert.equal(val("2^3^2"), 512, "right associative: 2^(3^2)");
  assert.equal(val("-2^2"), -4, "the power binds tighter than the minus");
  assert.equal(val("2^-1"), 0.5);
  assert.equal(val("2*3^2"), 18); assert.equal(val("(1+2)^2"), 9); assert.equal(val("4^0.5"), 2);
  assert.equal(val("10-4-3"), 3); assert.equal(val("100/10/5"), 2);
});

test("comparisons give 1 or 0; AND, OR, NOT; one comparison at a time", () => {
  for (const [f, want] of [["1<2", 1], ["2<1", 0], ["2<=2", 1], ["3>=4", 0], ["2==2", 1], ["2!=2", 0], ["NOT(1>2)", 1], ["AND(1<2, 2<3)", 1], ["AND(1<2, 3<2)", 0], ["OR(1>2, 2<3)", 1], ["OR(1>2, 3<2)", 0]]) assert.equal(val(f), want, f);
  assert.throws(() => parseFormula("1<2<3"), /one at a time|two values at a time/i);
  assert.equal(val("AND(0, 1/0)"), 0, "AND stops at the first false");
  assert.equal(val("OR(1, 1/0)"), 1, "OR stops at the first true");
});

test("IF takes only the branch it needs, so a condition can guard a division; NA gives a reason, never a number", () => {
  assert.equal(val("IF(B > 0, A / B, 0)", { A: 6, B: 3 }), 2);
  assert.equal(val("IF(B > 0, A / B, 0)", { A: 6, B: 0 }), 0, "the division by zero in the unused branch is never evaluated");
  const na = ev('IF(B > 0, A / B, NA("B must be above zero."))', { A: 6, B: 0 });
  assert.deepEqual(na, { ok: false, reason: "B must be above zero" });
  assert.equal(ev("NA()").ok, false);
  assert.equal(ev("A / B", { A: 6, B: 0 }).ok, false, "division by zero is not a number");
  assert.equal(ev("A + 1", {}).ok, false, "a missing input is not calculable");
});

test("functions: SQRT, LN, LOG10, EXP, ROUND, MIN, MAX, ABS and their limits", () => {
  assert.equal(val("SQRT(16)"), 4); assert.equal(val("LN(1)"), 0); assert.equal(val("LOG10(1000)"), 3); assert.equal(val("EXP(0)"), 1);
  assert.equal(val("ROUND(2.345, 2)"), 2.35); assert.equal(val("MIN(3, 1, 2)"), 1); assert.equal(val("MAX(3, 1, 2)"), 3); assert.equal(val("ABS(-5)"), 5);
  for (const f of ["SQRT(-1)", "LN(0)", "LN(-1)", "LOG10(0)", "EXP(1000)", "0^-1", "(-8)^0.5", "ROUND(1, 9)"]) assert.equal(ev(f).ok, false, f);
  assert.equal(val("-8^(1/3)") > -2.0001 && val("-8^(1/3)") < -1.9999, true);
});

test("the patient: AGE, AGE_DAYS, IS_MALE, IS_FEMALE; unknown age or sex is not calculable, never a guess", () => {
  assert.equal(val("AGE_DAYS", {}, { ageDays: 4000 }), 4000);
  assert.equal(Math.round(val("AGE", {}, { ageDays: 3652.5 }) * 1000) / 1000, 10);
  assert.equal(val("IS_FEMALE", {}, { sex: "female" }), 1); assert.equal(val("IS_MALE", {}, { sex: "female" }), 0); assert.equal(val("IS_MALE", {}, { sex: "male" }), 1);
  assert.equal(val("IF(IS_FEMALE, 10, 20)", {}, { sex: "male" }), 20);
  for (const ctx of [{}, { sex: "other" }, { sex: "" }]) assert.equal(ev("IS_FEMALE", {}, ctx).ok, false, JSON.stringify(ctx));
  for (const ctx of [{}, { ageDays: null }, { ageDays: -1 }, { ageDays: "x" }]) assert.equal(ev("AGE", {}, ctx).ok, false, JSON.stringify(ctx));
  assert.deepEqual([...usesContext(parseFormula("IF(IS_FEMALE, AGE, X)"))].sort(), ["AGE", "IS_FEMALE"]);
  assert.deepEqual([...refsIn(parseFormula("IF(IS_FEMALE, AGE, X)"))], ["X"], "patient names are not parameters");
});

test("syntax limits: text only inside NA, length, unknown functions, stray characters", () => {
  for (const bad of ['"text"', 'NA(5)', 'IF(1, 2)', 'FOO(1)', "1 +", "1 $ 2", "a = 1", "(1", `1${"+1".repeat(MAX_FORMULA_LENGTH)}`]) assert.throws(() => parseFormula(bad), Error, bad);
  assert.equal(MAX_FORMULA_LENGTH, 600);
});

test("a formula in a test sheet uses the patient; a parameter coded like a patient name is refused", () => {
  const params = [
    { name: "In", code: "IN", kind: "number", decimals: 1, ranges: [] },
    { name: "Out", code: "OUT", kind: "number", decimals: 1, formula: "IF(AGE >= 18, IN * IF(IS_FEMALE, 2, 1), NA(\"adults only.\"))", ranges: [] }
  ];
  assert.equal(checkFormulas(params), "");
  const adultFemale = buildSheet(params, { IN: "5" }, { gender: "female", ageDays: 365 * 30 });
  assert.equal(adultFemale.rows[1].value, 10); assert.equal(adultFemale.rows[1].calculated, true); assert.equal(adultFemale.rows[1].formula.startsWith("IF(AGE"), true);
  assert.equal(buildSheet(params, { IN: "5" }, { gender: "male", ageDays: 365 * 30 }).rows[1].value, 5);
  const child = buildSheet(params, { IN: "5" }, { gender: "male", ageDays: 365 * 5 }).rows[1];
  assert.equal(child.value, null); assert.match(child.note, /adults only/);
  assert.match(buildSheet(params, { IN: "5" }, { gender: "male" }).rows[1].note, /age is not recorded/);
  assert.match(checkFormulas([{ name: "Age", code: "AGE", kind: "number" }, { name: "X", code: "X", kind: "number", formula: "AGE*2" }]), /means the patient/);
});

test("registry core: definition rules, worked examples, validation gate, input renaming", () => {
  const def = { id: "demo.half", name: "Half", outputCode: "HALF", precision: 1, inputs: [{ code: "x" }], expression: "IF(X >= 0, X / 2, NA(\"negative.\"))", formulaText: "X over two", examples: [{ inputs: { X: 5 }, expected: 2.5 }, { inputs: { X: -1 }, expected: null }] };
  const c = validateFormulaDef(def); assert.equal(c.ok, true, c.errors.join()); assert.equal(c.value.id, "DEMO.HALF"); assert.equal(c.value.executable, true);
  assert.deepEqual(runExamples(c.value), { total: 2, passed: 2, failed: [] });
  assert.equal(canValidate(c.value, "draft").ok, true); assert.equal(canValidate(c.value, "validated").ok, false); assert.equal(canValidate(c.value, "retired").ok, false);
  const wrong = validateFormulaDef({ ...def, examples: [{ inputs: { X: 5 }, expected: 3 }] }).value;
  assert.equal(runExamples(wrong).failed.length, 1); assert.equal(canValidate(wrong, "draft").ok, false);
  assert.equal(canValidate(validateFormulaDef({ ...def, examples: [] }).value, "draft").ok, false, "no examples, no validation");
  assert.equal(validateFormulaDef({ ...def, inputs: [{ code: "x" }, { code: "X" }] }).ok, false, "duplicate input");
  assert.equal(mapExpression('IF(X >= 0, X / 2, NA("X is negative."))', { X: "MY_X" }), 'IF(MY_X >= 0, MY_X / 2, NA("X is negative."))', "quoted text is not renamed");
  const ageDef = validateFormulaDef({ ...def, expression: "AGE * X", examples: [{ inputs: { X: 2 }, context: { ageYears: 10 }, expected: 20 }] });
  assert.equal(runExamples(ageDef.value).passed, 1);
});
