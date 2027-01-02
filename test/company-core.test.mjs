import test from "node:test";
import assert from "node:assert/strict";
import { validateCompany, companyChanges, gstinCheckChar, hasValidGstinChecksum } from "../public/js/company-core.js";
import { readFileSync } from "node:fs";

const current = JSON.parse(readFileSync(new URL("../content/company.json", import.meta.url), "utf8"));

test("the company details on file pass the validator unchanged", () => {
  const r = validateCompany(current);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.deepEqual(companyChanges(current, r.value), []);
});

test("each register number is checked against its own format, and the GSTIN must contain the PAN", () => {
  const bad = patch => validateCompany({ ...current, ...patch });
  assert.match(bad({ gstin: "10ABVCS4198Q1Z" }).errors[0], /GSTIN/);
  assert.match(bad({ pan: "ABVCS4198" }).errors[0], /PAN/);
  assert.match(bad({ cin: "X62091BR2026PTC088933" }).errors[0], /CIN/);
  assert.match(bad({ tan: "PTNS2323A" }).errors[0], /TAN/);
  assert.match(bad({ gstin: "10ZZZZZ9999Z1ZC" }).errors[0], /contain the PAN/);
  assert.equal(bad({ gstin: "10abvcs4198q1zc", pan: "abvcs4198q" }).ok, true, "lower case is normalised");
  assert.equal(bad({ gstin: "10abvcs4198q1zc" }).value.gstin, "10ABVCS4198Q1ZC");
});

test("contact fields: website must be https, emails valid, support email and phone optional", () => {
  const bad = patch => validateCompany({ ...current, ...patch });
  assert.equal(bad({ website: "http://scan2plate.com" }).ok, false);
  assert.equal(bad({ website: "javascript:alert(1)" }).ok, false);
  assert.equal(bad({ email: "nope" }).ok, false);
  assert.equal(bad({ supportEmail: "" }).ok, true);
  assert.equal(bad({ supportEmail: "x" }).ok, false);
  assert.equal(bad({ phone: "" }).ok, true);
  assert.equal(bad({ phone: "abc" }).ok, false);
  assert.equal(bad({ address: "short" }).ok, false);
  assert.equal(bad({ legalName: "" }).ok, false);
});

test("markup characters are stripped so details can never inject HTML", () => {
  const r = validateCompany({ ...current, address: "<script>alert(1)</script> Ward 6, Darbhanga, Bihar 846004", tagline: "<b>Hi</b>" });
  assert.doesNotMatch(r.value.address + r.value.tagline, /[<>]/);
});

test("companyChanges names only the fields that differ", () => {
  assert.deepEqual(companyChanges(current, { ...current, phone: "+91 9000000000", email: "a@b.co" }).sort(), ["email", "phone"]);
});

test("a GSTIN's last character is checked: right ones pass, a mistyped or swapped character does not", () => {
  for (const good of ["10ABVCS4198Q1ZC", "27AAPFU0939F1ZV", "10ABCDE1234F1ZF", "10abvcs4198q1zc"]) assert.equal(hasValidGstinChecksum(good), true, good);
  for (const bad of ["10ABVCS4198Q1ZD", "10ABVCS4198Q1Z0", "10ABVCS4189Q1ZC", "10ABVCS4198Q1Z", "", "not a gstin"]) assert.equal(hasValidGstinChecksum(bad), false, bad);
  assert.equal(gstinCheckChar("10ABVCS4198Q1Z"), "C");
  const wrong = validateCompany({ ...current, gstin: "10ABVCS4198Q1ZD" });
  assert.equal(wrong.ok, false); assert.match(wrong.errors.join(" "), /wrong last character/);
  assert.equal(validateCompany({ ...current }).ok, true, "the real company details still pass");
});
