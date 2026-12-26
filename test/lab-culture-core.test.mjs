// Synthetic only: made-up thresholds and names. Nothing here is a clinical value.
import test from "node:test";
import assert from "node:assert/strict";
import { parseMic, interpretSIR, findBreakpoint, matchPanels, cultureValidationError, validateBreakpoint, validatePanel, validateReference, sanitiseCultureEntry, applyInterpretation, cultureReportContent, renderCultureHtml, STARTER_ORGANISMS, STARTER_ANTIBIOTICS, STARTER_SPECIMENS } from "../public/js/lab-culture-core.js";

const BP = { id: "b", isActive: true, organismId: "o", antibioticId: "a", testingMethod: "MIC (Broth Microdilution)", standard: "Other (laboratory-defined)", standardVersion: "demo", micSMax: 4, micRMin: 16, zoneSMin: 20, zoneRMax: 12 };

test("MIC text: plain numbers and open-ended bounds parse; anything else is refused", () => {
  assert.deepEqual([parseMic("0.25").value, parseMic(">16").op, parseMic("≤0.5").op, parseMic("").empty], [0.25, ">", "<=", true]);
  for (const bad of ["abc", "1,5", "--2", "1e3"]) assert.equal(parseMic(bad).ok, false, bad);
});

test("S/I/R comes only from a breakpoint, never from a guess; open-ended MICs are only interpreted when the bound decides", () => {
  assert.equal(interpretSIR(null, { micValue: "2" }).sir, null);
  assert.deepEqual(["2", "4", "8", "16", "32"].map(v => interpretSIR(BP, { micValue: v }).sir), ["S", "S", "I", "R", "R"]);
  assert.equal(interpretSIR(BP, { micValue: "<=2" }).sir, "S"); assert.equal(interpretSIR(BP, { micValue: "<=8" }).sir, null); assert.equal(interpretSIR(BP, { micValue: ">8" }).sir, null); assert.equal(interpretSIR(BP, { micValue: ">=16" }).sir, "R");
  assert.deepEqual([25, 15, 10].map(z => interpretSIR(BP, { zoneDiameter: z }).sir), ["S", "I", "R"]);
  assert.equal(interpretSIR({ ...BP, micSMax: null, micRMin: null, zoneSMin: null, zoneRMax: null }, { micValue: "2" }).sir, null, "a blank threshold is never read as 0");
});

test("a breakpoint is found only for the exact organism, antibiotic and method, and only while on", () => {
  const q = { organismId: "o", antibioticId: "a", testingMethod: BP.testingMethod, standard: "" };
  assert.equal(findBreakpoint([BP], q).id, "b");
  for (const change of [{ organismId: "x" }, { antibioticId: "x" }, { testingMethod: "Disk Diffusion (Kirby-Bauer)" }]) assert.equal(findBreakpoint([BP], { ...q, ...change }), null);
  assert.equal(findBreakpoint([{ ...BP, isActive: false }], q), null);
});

test("breakpoint and panel forms: every number and the source edition are required, pairs must be complete and in order", () => {
  const ok = { organismId: "o", antibioticId: "a", testingMethod: BP.testingMethod, standard: "CLSI", standardVersion: "demo", micSMax: 4, micRMin: 16 };
  assert.ok(validateBreakpoint(ok).data);
  for (const bad of [{ ...ok, standardVersion: "" }, { ...ok, standard: "x" }, { ...ok, micRMin: "" }, { ...ok, micSMax: 20 }, { ...ok, micSMax: "", micRMin: "" }, { ...ok, zoneSMin: 10, zoneRMax: 20 }, { ...ok, micSMax: -1 }]) assert.ok(validateBreakpoint(bad).error, JSON.stringify(bad));
  assert.ok(validatePanel({ name: "P", antibioticIds: ["a", "a", "b"] }).data.antibioticIds.length === 2); assert.ok(validatePanel({ name: "P", antibioticIds: [] }).error);
  assert.deepEqual(matchPanels([{ isActive: true, specimenId: "s", gramReaction: "" }, { isActive: true, specimenId: "z" }, { isActive: false }], { specimenId: "s", organismId: "o", gramReaction: "Gram Negative" }).length, 1);
});

test("the starter lists are names and classifications only", () => {
  assert.ok(STARTER_SPECIMENS.length >= 20 && STARTER_ORGANISMS.length === 20 && STARTER_ANTIBIOTICS.length === 32);
  for (const x of [...STARTER_ORGANISMS, ...STARTER_ANTIBIOTICS]) assert.equal(Object.keys(x).some(k => /breakpoint|mic|zone|sir/i.test(k)), false);
  assert.ok(validateReference("organisms", STARTER_ORGANISMS[0]).data.gramReaction); assert.ok(validateReference("antibiotics", STARTER_ANTIBIOTICS[1]).data.abbreviation);
  assert.ok(validateReference("organisms", { name: "" }).error);
});

test("the entry is cleaned: unknown keys and markup dropped, sizes capped, bad values refused", () => {
  const dirty = { cultureResult: "Growth Detected", comments: "<script>x</script>", evil: 1, organisms: [{ organismName: "E", sensitivities: [{ antibioticName: "A", sir: "r", zoneDiameter: "18", micValue: "2" }] }] };
  const { entry } = sanitiseCultureEntry(dirty);
  assert.equal(entry.evil, undefined); assert.equal(entry.comments.includes("<"), false); assert.equal(entry.organisms[0].sensitivities[0].sir, "R");
  assert.ok(sanitiseCultureEntry({ organisms: [{ sensitivities: [{ sir: "maybe" }] }] }).error); assert.ok(sanitiseCultureEntry({ organisms: [{ sensitivities: [{ zoneDiameter: "x" }] }] }).error);
  assert.ok(sanitiseCultureEntry({ organisms: Array(7).fill({}) }).error);
});

test("release rules: a growth result needs an organism, no duplicates; interpretation marks a hand-chosen difference", () => {
  const e = sanitiseCultureEntry({ specimenName: "Urine", cultureResult: "Growth Detected" }).entry;
  assert.match(cultureValidationError([{ ...e, testName: "T" }]), /needs at least one organism/);
  const full = sanitiseCultureEntry({ specimenName: "Urine", cultureResult: "Growth Detected", organisms: [{ organismId: "o", organismName: "E", sensitivities: [{ antibioticId: "a", antibioticName: "A", testingMethod: BP.testingMethod, micValue: "2", sir: "R" }] }] }).entry;
  assert.equal(cultureValidationError([{ ...full, testName: "T" }]), "");
  const dup = structuredClone(full); dup.organisms[0].sensitivities.push({ ...dup.organisms[0].sensitivities[0] });
  assert.match(cultureValidationError([{ ...dup, testName: "T" }]), /appears twice/);
  const notes = applyInterpretation(full, [BP], ""); assert.equal(notes.length, 1); assert.equal(full.organisms[0].sensitivities[0].overridden, true); assert.equal(full.organisms[0].sensitivities[0].sir, "R", "the chosen result is kept");
  assert.equal(cultureValidationError([{ ...sanitiseCultureEntry({ specimenName: "Urine", cultureResult: "No Growth" }).entry, testName: "T" }]), "");
});

test("the printed block is escaped and shows only reported rows with a legend", () => {
  const e = sanitiseCultureEntry({ specimenName: "Urine <b>", cultureResult: "Growth Detected", organisms: [{ organismName: "E <i>", sensitivities: [{ antibioticName: "A", sir: "S" }, { antibioticName: "Blank" }] }] }).entry;
  const html = renderCultureHtml(cultureReportContent(e, "demo 2000"));
  assert.ok(html.includes("S - SENSITIVE") && html.includes("demo 2000") && !html.includes("Blank") && !html.includes("<i>") && !html.includes("<b>"));
});
