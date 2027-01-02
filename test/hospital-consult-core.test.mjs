import test from "node:test";
import assert from "node:assert/strict";
import { validateConsultation, validatePrescriptionItems, VITAL_LIMITS, MAX_RX_ITEMS } from "../public/js/hospital-core.js";
import { renderPrescriptionHtml } from "../public/js/hospital-print.js";

test("a consultation needs something written; vitals are typing-error guarded, not interpreted", () => {
  assert.equal(validateConsultation({}).ok, false);
  assert.equal(validateConsultation({ vitals: { pulse: 72 } }).ok, true, "a vital sign alone is a valid entry");
  for (const [k, [lo, hi]] of Object.entries(VITAL_LIMITS)) {
    assert.equal(validateConsultation({ complaints: "x", vitals: { [k]: lo - 1 } }).ok, false, `${k} below`);
    assert.equal(validateConsultation({ complaints: "x", vitals: { [k]: hi + 1 } }).ok, false, `${k} above`);
    assert.equal(validateConsultation({ complaints: "x", vitals: { [k]: lo } }).ok, true, `${k} at its lower edge`);
  }
  const ok = validateConsultation({ complaints: "  fever  <script>x</script> ", vitals: { pulse: "", tempC: "37.44" }, followUpDate: "2027-02-30" });
  assert.equal(ok.ok, false, "an impossible follow-up date is refused");
  const good = validateConsultation({ complaints: "  fever  <b>", diagnosis: "d", followUpDate: "2027-02-10", vitals: { pulse: "", tempC: "37.44" } });
  assert.ok(!good.value.complaints.includes("<"), "angle brackets are removed");
  assert.deepEqual(good.value.vitals, { tempC: 37.4 }, "blank vitals are dropped and values rounded to one decimal");
  assert.equal(validateConsultation({ complaints: "a\nb" }).value.complaints, "a\nb", "line breaks in a note are kept");
  assert.equal(validateConsultation({ complaints: "x".repeat(5000) }).value.complaints.length, 2000);
});

test("prescription lines: blanks dropped, whole-number limits, at most twenty", () => {
  const r = validatePrescriptionItems([{ name: " Tab A ", durationDays: "5", quantity: 10, isSos: true }, { name: "" }, { strength: "no name" }]);
  assert.equal(r.ok, true); assert.equal(r.items.length, 1); assert.equal(r.items[0].name, "Tab A"); assert.equal(r.items[0].durationDays, 5); assert.equal(r.items[0].isSos, true);
  assert.equal(validatePrescriptionItems([]).ok, false);
  assert.equal(validatePrescriptionItems("nope").ok, false);
  assert.equal(validatePrescriptionItems([{ name: "A", durationDays: -1 }]).ok, false);
  assert.equal(validatePrescriptionItems([{ name: "A", quantity: 10000 }]).ok, false);
  assert.equal(validatePrescriptionItems(Array.from({ length: MAX_RX_ITEMS }, () => ({ name: "A" }))).ok, true);
  assert.equal(validatePrescriptionItems(Array.from({ length: MAX_RX_ITEMS + 1 }, () => ({ name: "A" }))).ok, false);
});

test("the printed prescription escapes everything a person typed and shows only what was written", () => {
  const html = renderPrescriptionHtml({ hospital: { name: "<img src=x onerror=alert(1)>" }, patient: { name: "A&B <b>" }, consultation: { diagnosis: "<script>1</script>", advice: "rest", followUpDate: "2027-02-10" },
    prescription: { number: "RX/2026-27/00001", date: "2027-01-02", doctorName: "Rao", doctorRegistration: "BMC 1", uhid: "P000001", status: "issued", items: [{ name: "Para<cetamol", strength: "500 mg", frequency: "1-0-1", durationDays: 5 }] } });
  assert.ok(!html.includes("<script>1") && !html.includes("<img src=x") && html.includes("A&amp;B &lt;b&gt;"), "no raw markup from user text");
  assert.ok(html.includes("Para&lt;cetamol") && html.includes("A&amp;B"));
  assert.ok(html.includes("Reg. No. BMC 1") && html.includes("Review on 10-02-2027") && html.includes("RX/2026-27/00001"));
  assert.ok(!/interaction|warning|allerg/i.test(html), "nothing is added that the doctor did not write");
  assert.ok(!html.includes("CANCELLED"));
  assert.ok(renderPrescriptionHtml({ prescription: { status: "cancelled", items: [] } }).includes("CANCELLED"));
  assert.ok(renderPrescriptionHtml({ prescription: { items: [] } }).includes("Registration number not on record"));
});
