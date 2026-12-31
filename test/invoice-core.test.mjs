import test from "node:test";
import assert from "node:assert/strict";
import { computeInvoice, placeOfSupply, stateCode, stateOfGstin, rupeesInWords, validateBillingDetails, validateInvoiceSettings, STATE_CODES } from "../public/js/invoice-core.js";

test("GST is carved out of the inclusive 499.00: 18% gives 422.88 + 76.12, split 38.06 + 38.06", () => {
  const i = computeInvoice({ totalPaise: 49900, rate: 18, intraState: true });
  assert.deepEqual(i, { taxable: 42288, cgst: 3806, sgst: 3806, igst: 0, tax: 7612, total: 49900 });
  const j = computeInvoice({ totalPaise: 49900, rate: 18, intraState: false });
  assert.deepEqual(j, { taxable: 42288, cgst: 0, sgst: 0, igst: 7612, tax: 7612, total: 49900 });
});

test("taxable + tax is always exactly the total, for any amount and rate; CGST and SGST differ by at most 1 paisa", () => {
  for (const rate of [0, 5, 12, 18, 28]) for (let total = 1; total <= 3000; total += 7) {
    const i = computeInvoice({ totalPaise: total, rate, intraState: true });
    assert.equal(i.taxable + i.cgst + i.sgst, total); assert.ok(Math.abs(i.cgst - i.sgst) <= 1); assert.ok(i.taxable >= 0);
    const j = computeInvoice({ totalPaise: total, rate, intraState: false });
    assert.equal(j.taxable + j.igst, total);
  }
  assert.equal(computeInvoice({ totalPaise: 1234500, rate: 0, intraState: true }).tax, 0);
});

test("bad amounts and rates are refused", () => {
  for (const bad of [0, -1, 1.5, NaN, "x"]) assert.throws(() => computeInvoice({ totalPaise: bad, rate: 18, intraState: true }), /positive/);
  assert.throws(() => computeInvoice({ totalPaise: 100, rate: 7, intraState: true }), /rate/);
});

test("place of supply: recipient GSTIN, then recipient state, then the supplier's own state", () => {
  const sup = "10ABVCS4198Q1ZC";
  assert.deepEqual(placeOfSupply({ recipientGstin: "27AAPFU0939F1ZV", recipientState: "Bihar", supplierGstin: sup }), { code: "27", name: "Maharashtra", basis: "recipient GSTIN" });
  assert.equal(placeOfSupply({ recipientState: "bihar", supplierGstin: sup }).code, "10");
  assert.equal(placeOfSupply({ recipientState: "Karnataka", supplierGstin: sup }).basis, "recipient billing address");
  const b2c = placeOfSupply({ supplierGstin: sup });
  assert.equal(b2c.code, "10"); assert.match(b2c.basis, /supplier/);
  assert.equal(placeOfSupply({ recipientGstin: "not-a-gstin", supplierGstin: sup }).code, "10", "an invalid GSTIN is ignored, not trusted");
});

test("state lookups", () => {
  assert.equal(stateCode("Bihar"), "10"); assert.equal(stateCode(" BIHAR "), "10"); assert.equal(stateCode("10"), "10"); assert.equal(stateCode("25"), ""); assert.equal(stateCode("Atlantis"), "");
  assert.equal(stateOfGstin("10ABVCS4198Q1ZC"), "10"); assert.equal(stateOfGstin("bad"), "");
  assert.equal(Object.keys(STATE_CODES).length, 38);
});

test("amount in words uses Indian grouping and handles paise", () => {
  assert.equal(rupeesInWords(49900), "Four Hundred Ninety-Nine Rupees Only");
  assert.equal(rupeesInWords(100), "One Rupee Only");
  assert.equal(rupeesInWords(0), "Zero Rupees Only");
  assert.equal(rupeesInWords(12345), "One Hundred Twenty-Three Rupees and Forty-Five Paise Only");
  assert.equal(rupeesInWords(2_000_000), "Twenty Thousand Rupees Only");
  assert.equal(rupeesInWords(15_000_000), "One Lakh Fifty Thousand Rupees Only");
  assert.equal(rupeesInWords(1_234_567_800), "One Crore Twenty-Three Lakh Forty-Five Thousand Six Hundred Seventy-Eight Rupees Only");
  assert.equal(rupeesInWords(5), "Zero Rupees and Five Paise Only");
});

test("customer billing details: optional, but coherent when given", () => {
  assert.equal(validateBillingDetails({}).ok, true);
  assert.equal(validateBillingDetails({ legalName: "City Cafe LLP", gstin: "10aabcu9603r1z2", state: "bihar", address: "1 MG Road" }).value.gstin, "10AABCU9603R1Z2");
  assert.equal(validateBillingDetails({ gstin: "12345" }).ok, false);
  assert.equal(validateBillingDetails({ state: "Atlantis" }).ok, false);
  assert.equal(validateBillingDetails({ legalName: "X Ltd", gstin: "10AABCU9603R1Z2", state: "Karnataka" }).ok, false, "GSTIN state must match the chosen state");
  assert.equal(validateBillingDetails({ gstin: "10AABCU9603R1Z2" }).ok, false, "a GSTIN needs the registered name");
  assert.equal(validateBillingDetails({ legalName: "<b>X</b> Ltd" }).value.legalName, "b X /b Ltd");
});

test("invoice settings: SAC, rate and prefix must all be given", () => {
  assert.deepEqual(validateInvoiceSettings({ sac: "998314", rate: 18, prefix: "s2p" }).value, { sac: "998314", rate: 18, prefix: "S2P" });
  for (const bad of [{ sac: "12", rate: 18, prefix: "S2P" }, { sac: "998314", rate: 7, prefix: "S2P" }, { sac: "998314", rate: 18, prefix: "" }, { rate: 18, prefix: "S2P" }]) assert.equal(validateInvoiceSettings(bad).ok, false);
});

test("a customer's GSTIN with a wrong check character is refused, with a message they can act on", () => {
  const bad = validateBillingDetails({ legalName: "City Cafe LLP", gstin: "10AABCU9603R1Z3", state: "Bihar" });
  assert.equal(bad.ok, false); assert.match(bad.errors[0], /wrong last character/);
  assert.equal(validateBillingDetails({ legalName: "City Cafe LLP", gstin: "10AABCU9603R1Z2", state: "Bihar" }).ok, true);
  assert.match(validateBillingDetails({ legalName: "X Ltd", gstin: "12345" }).errors[0], /must be 15 characters/);
  assert.equal(validateBillingDetails({}).ok, true, "billing details stay optional");
});
