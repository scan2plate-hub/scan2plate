// All numbers below are synthetic test fixtures ("Analyte A", unit "u"). They are NOT clinical values.
import test from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  ageToDays, patientAgeDays, validateRange, findRangeOverlap, pickRange, classify, validateParameter,
  validateTestDefinition, listFields, validateProfile, parseCsv, prepareImport, MAX_PARAMETERS, MAX_RANGES, MAX_IMPORT_ROWS, MAX_AGE_DAYS
} from "../public/js/lab-catalogue-core.js";

const band = over => validateRange({ low: 10, high: 20, ...over }).value;

test("ages convert to whole days and patient age prefers the date of birth", () => {
  assert.equal(ageToDays(2, "year"), 730);
  assert.equal(ageToDays(3, "month"), 90);
  assert.equal(ageToDays(10, "day"), 10);
  assert.ok(Number.isNaN(ageToDays(-1, "year")));
  assert.ok(Number.isNaN(ageToDays(1, "decade")));
  assert.equal(patientAgeDays({ dob: "2026-01-01" }, new Date("2026-01-11T05:00:00Z")), 10);
  assert.equal(patientAgeDays({ dob: "2026-01-01", age: 50 }, new Date("2026-01-11T05:00:00Z")), 10, "date of birth wins over a typed age");
  assert.equal(patientAgeDays({ age: 30 }), 30 * 365);
  assert.equal(patientAgeDays({ dob: "2999-01-01" }), null, "a future date of birth is not used");
  assert.equal(patientAgeDays({}), null);
  assert.equal(patientAgeDays({ age: "" }), null);
  assert.equal(patientAgeDays({ age: 200 }), null);
});

test("a numeric band needs a limit, in a sensible order; nothing is filled in for the lab", () => {
  assert.equal(validateRange({}).ok, false, "no limits");
  assert.equal(validateRange({ low: 5 }).ok, true);
  assert.equal(validateRange({ high: 5 }).ok, true);
  assert.equal(validateRange({ low: 9, high: 5 }).ok, false);
  assert.equal(validateRange({ low: 10, high: 20, criticalLow: 12 }).ok, false, "critical low above low");
  assert.equal(validateRange({ low: 10, high: 20, criticalHigh: 18 }).ok, false, "critical high below high");
  assert.equal(validateRange({ low: "abc", high: 5 }).ok, false);
  assert.equal(validateRange({ low: 1, high: 2, sex: "robot" }).ok, false);
  assert.equal(validateRange({ low: 1, high: 2, ageMinDays: 100, ageMaxDays: 100 }).ok, false, "empty age span");
  assert.equal(validateRange({ low: 1, high: 2, ageMinDays: -1 }).ok, false);
  assert.equal(validateRange({ low: 1, high: 2, ageMaxDays: MAX_AGE_DAYS + 1 }).ok, false);
  const ok = validateRange({ low: 1, high: 2 }).value;
  assert.deepEqual([ok.sex, ok.ageMinDays, ok.ageMaxDays, ok.criticalLow, ok.criticalHigh], ["any", 0, MAX_AGE_DAYS, null, null]);
  assert.equal(validateRange({ expected: "" }, "text").ok, false);
  assert.equal(validateRange({ expected: "Negative" }, "text").value.expected, "Negative");
});

test("overlapping bands for the same sex are refused; different sexes may share ages", () => {
  const a = band({ sex: "male", ageMinDays: 0, ageMaxDays: 100 }), b = band({ sex: "male", ageMinDays: 50, ageMaxDays: 200 });
  assert.deepEqual(findRangeOverlap([a, b]), [0, 1]);
  assert.equal(findRangeOverlap([a, band({ sex: "male", ageMinDays: 100, ageMaxDays: 200 })]), null, "touching bands do not overlap");
  assert.equal(findRangeOverlap([a, band({ sex: "female", ageMinDays: 0, ageMaxDays: 100 })]), null);
  assert.equal(findRangeOverlap([band({ sex: "any" }), band({ sex: "male" })]), null, "a specific band may sit on top of an any band");
});

test("pickRange: own sex beats any; boundaries belong to the older band; unknown age never guesses", () => {
  const child = band({ sex: "any", ageMinDays: 0, ageMaxDays: 365 * 12, low: 1, high: 2 });
  const man = band({ sex: "male", ageMinDays: 365 * 12, low: 3, high: 4 });
  const woman = band({ sex: "female", ageMinDays: 365 * 12, low: 5, high: 6 });
  const adultAny = band({ sex: "any", ageMinDays: 365 * 12, low: 7, high: 8 });
  const ranges = [child, man, woman, adultAny];
  assert.equal(pickRange(ranges, { sex: "male", ageDays: 365 * 30 }).low, 3);
  assert.equal(pickRange(ranges, { sex: "female", ageDays: 365 * 30 }).low, 5);
  assert.equal(pickRange(ranges, { sex: "other", ageDays: 365 * 30 }).low, 7, "other sex falls back to the any band");
  assert.equal(pickRange(ranges, { sex: "male", ageDays: 365 * 5 }).low, 1, "a child uses the any band");
  assert.equal(pickRange(ranges, { sex: "male", ageDays: 365 * 12 - 1 }).low, 1);
  assert.equal(pickRange(ranges, { sex: "male", ageDays: 365 * 12 }).low, 3, "boundary belongs to the older band");
  assert.equal(pickRange(ranges, { sex: "male", ageDays: null }), null, "unknown age with only age-limited bands: no band, no guess");
  assert.equal(pickRange([band({})], { sex: "male", ageDays: null }).low, 10, "an all-ages band still applies");
  assert.equal(pickRange([], { sex: "male", ageDays: 5 }), null);
  assert.equal(pickRange([man], { sex: "female", ageDays: 365 * 30 }), null);
});

test("classify compares a value with the lab's own band", () => {
  const r = band({ criticalLow: 4, criticalHigh: 30 });
  assert.equal(classify(15, r), "normal");
  assert.equal(classify(10, r), "normal", "the limits themselves are normal");
  assert.equal(classify(20, r), "normal");
  assert.equal(classify(9.9, r), "low");
  assert.equal(classify(20.1, r), "high");
  assert.equal(classify(4, r), "critical-low");
  assert.equal(classify(30, r), "critical-high");
  assert.equal(classify(15, band({ high: 20, low: undefined })), "normal", "a high-only band");
  assert.equal(classify("", r), null);
  assert.equal(classify("abc", r), null);
  assert.equal(classify(5, null), null);
  assert.equal(classify(5, validateRange({ expected: "Negative" }, "text").value), null, "text bands are not numeric");
});

test("a parameter: kinds, decimals, choices and its bands", () => {
  const p = validateParameter({ name: "Analyte A", unit: "u", decimals: 2, ranges: [{ low: 1, high: 2 }] });
  assert.equal(p.ok, true);
  assert.deepEqual([p.value.code, p.value.kind, p.value.unit, p.value.decimals], ["ANALYTE-A", "number", "u", 2]);
  assert.equal(validateParameter({ name: "" }).ok, false);
  assert.equal(validateParameter({ name: "X", kind: "weird" }).ok, false);
  assert.equal(validateParameter({ name: "X", decimals: 9 }).ok, false);
  assert.equal(validateParameter({ name: "X", ranges: Array.from({ length: MAX_RANGES + 1 }, () => ({ low: 1 })) }).ok, false);
  assert.equal(validateParameter({ name: "X", ranges: [{ low: 1, high: 2 }, { low: 3, high: 4 }] }).ok, false, "two all-age bands overlap");
  const c = validateParameter({ name: "Colour", kind: "choice", choices: "Pale, Dark ; Pale", ranges: [{ expected: "Pale" }] });
  assert.equal(c.ok, true);
  assert.deepEqual(c.value.choices, ["Pale", "Dark"]);
  assert.equal(c.value.unit, "", "no unit on a choice");
  assert.equal(validateParameter({ name: "Colour", kind: "choice", choices: "Only" }).ok, false);
  assert.equal(validateParameter({ name: "Colour", kind: "choice", choices: "A,B", ranges: [{ expected: "C" }] }).ok, false);
  assert.ok(!/[<>]/.test(validateParameter({ name: "<b>X</b>" }).value.name));
});

test("a test definition: front-office fields kept, parameters numbered, duplicates and limits refused", () => {
  const d = validateTestDefinition({ name: "Panel A", code: "pa", price: 100, category: "Group 1", preparation: "Fast 8h", parameters: [{ name: "P one" }, { name: "P two", unit: "u" }] });
  assert.equal(d.ok, true);
  assert.deepEqual(d.value.parameters.map(p => [p.order, p.code]), [[1, "P-ONE"], [2, "P-TWO"]]);
  assert.equal(d.value.code, "PA");
  assert.equal(d.value.category, "Group 1");
  assert.equal(validateTestDefinition({ name: "Panel", price: 1, parameters: [{ name: "Same" }, { name: "Same" }] }).ok, false, "duplicate parameter codes");
  assert.equal(validateTestDefinition({ name: "Panel", price: 1, parameters: Array.from({ length: MAX_PARAMETERS + 1 }, (_, i) => ({ name: `P${i}` })) }).ok, false);
  assert.equal(validateTestDefinition({ name: "", price: 1 }).ok, false, "front-office rules still apply");
  assert.equal(validateTestDefinition({ name: "No params", price: 1 }).value.parameters.length, 0);
  const list = listFields(d.value);
  assert.equal(list.paramCount, 2);
  assert.equal(list.parameters, undefined, "the list copy carries no parameter detail");
});

test("a profile is a bundle of distinct tests with a price", () => {
  const ok = validateProfile({ name: "Wellness pack", price: "499.5", testIds: ["a", "b", "a"] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.testIds, ["a", "b"]);
  assert.equal(ok.value.price, 499.5);
  assert.equal(validateProfile({ name: "x", price: 1, testIds: ["a"] }).ok, false);
  assert.equal(validateProfile({ name: "Pack", price: -1, testIds: ["a"] }).ok, false);
  assert.equal(validateProfile({ name: "Pack", price: 1, testIds: [] }).ok, false);
  assert.equal(validateProfile({ name: "Pack", price: 1, gstPercent: 7, testIds: ["a"] }).ok, false);
  assert.equal(validateProfile({ name: "Pack", price: 1, testIds: Array.from({ length: 61 }, (_, i) => `t${i}`) }).ok, false);
});

test("CSV reading handles quotes, commas, newlines, BOM and blank lines", () => {
  const rows = parseCsv('\uFEFFName,Code,Price\r\n"Test, with comma",T1,10\n"He said ""hi""",T2,20\n\n"Multi\nline",T3,30\n');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => r.name), ["Test, with comma", 'He said "hi"', "Multi\nline"]);
  assert.deepEqual(rows.map(r => r.price), ["10", "20", "30"]);
  assert.deepEqual(parseCsv(""), []);
  assert.deepEqual(parseCsv("Name,Price\n"), []);
});

test("import preview: valid, invalid, duplicate codes, aliases, limits", () => {
  const p = prepareImport(parseCsv("Test Name,Code,Rate,Sample,Hours,GST,Fasting,Group\nAlpha,A1,100,blood,6,0,yes,Group 1\n,B1,5,blood,,,,\nGamma,A1,50,urine,,,,\nDelta,D1,abc,blood,,,,\nEps,E1,10,mystery,,,,"));
  assert.equal(p.ok, true);
  assert.deepEqual(p.items.map(i => i.ok), [true, false, false, false, false]);
  assert.equal(p.valid, 1); assert.equal(p.invalid, 4);
  assert.equal(p.items[0].value.fasting, true);
  assert.equal(p.items[0].value.category, "Group 1");
  assert.equal(p.items[0].value.turnaroundHours, 6);
  assert.match(p.items[2].errors.join(" "), /Code A1 is used by row 1/);
  assert.equal(prepareImport([]).ok, false);
  assert.equal(prepareImport("x").ok, false);
  assert.equal(prepareImport(Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => ({ name: "x", price: 1 }))).ok, false);
  const json = prepareImport([{ name: "With params", price: 5, parameters: [{ name: "Analyte A", unit: "u", ranges: [{ low: 1, high: 2 }] }] }]);
  assert.equal(json.items[0].ok, true);
  assert.equal(json.items[0].value.parameters[0].ranges[0].high, 2);
});

test("the shipped fictional samples import cleanly and carry no clinical content", () => {
  const csv = prepareImport(parseCsv(readFileSync(new URL("../docs/samples/lab-catalogue-sample.csv", import.meta.url), "utf8")));
  assert.deepEqual([csv.valid, csv.invalid], [12, 0]);
  const json = prepareImport(JSON.parse(readFileSync(new URL("../docs/samples/lab-catalogue-with-parameters.sample.json", import.meta.url), "utf8")));
  assert.deepEqual([json.valid, json.invalid], [1, 0]);
  const big = prepareImport(parseCsv(execFileSync("node", [new URL("../scripts/make-lab-sample-catalogue.mjs", import.meta.url).pathname, "700"]).toString()));
  assert.deepEqual([big.valid, big.invalid], [700, 0]);
  assert.ok(big.items.every(i => /fictional/.test(i.value.name) && i.value.parameters.length === 0), "generated rows are labelled fictional and have no ranges");
});
