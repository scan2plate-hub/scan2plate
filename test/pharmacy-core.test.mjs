import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeExpiry, expiryStatus, financialYear, invoiceNumber, allocateFEFO, gstSplit, computeBill,
  validateMedicine, validatePurchaseLine, stockAlerts, daysUntil
} from "../public/js/pharmacy-core.js";

test("expiry accepts MM/YYYY, YYYY-MM and YYYY-MM-DD and means the last day of the month", () => {
  assert.equal(normalizeExpiry("03/2027"), "2027-03-31");
  assert.equal(normalizeExpiry("2028-02"), "2028-02-29");     // leap year
  assert.equal(normalizeExpiry("2027-02"), "2027-02-28");
  assert.equal(normalizeExpiry("2027-03-15"), "2027-03-15");
  for (const bad of ["", "13/2027", "2027-13", "2027-02-30", "abc", "1999-01", "2027-3"]) assert.equal(normalizeExpiry(bad), null, bad);
});

test("a batch is sellable through its last day, then expired", () => {
  assert.equal(expiryStatus("2026-09-30", "2026-09-30"), "expiring");
  assert.equal(expiryStatus("2026-09-30", "2026-10-01"), "expired");
  assert.equal(expiryStatus("2026-12-31", "2026-09-30"), "ok");
  assert.equal(expiryStatus("2026-11-29", "2026-09-30"), "expiring");     // 60 days
  assert.equal(daysUntil("2026-10-01", "2026-09-30"), 1);
});

test("financial year runs April to March and invoice numbers are zero-padded", () => {
  assert.equal(financialYear("2026-03-31"), "2025-26");
  assert.equal(financialYear("2026-04-01"), "2026-27");
  assert.equal(invoiceNumber("PH", "2026-27", 7), "PH/2026-27/00007");
});

test("FEFO takes the earliest expiry first, skips expired and empty batches, and reports a shortfall", () => {
  const batches = [
    { id: "late", batchNo: "L", expiry: "2027-12-31", qty: 10, purchasePrice: 5 },
    { id: "early", batchNo: "E", expiry: "2026-11-30", qty: 4, purchasePrice: 4 },
    { id: "dead", batchNo: "D", expiry: "2026-01-31", qty: 99, purchasePrice: 1 },
    { id: "empty", batchNo: "Z", expiry: "2026-10-31", qty: 0, purchasePrice: 1 }
  ];
  const r = allocateFEFO(batches, 6, "2026-09-30");
  assert.deepEqual(r.allocations.map(a => [a.batchId, a.qty]), [["early", 4], ["late", 2]]);
  assert.equal(r.shortfall, 0);
  assert.equal(allocateFEFO(batches, 20, "2026-09-30").shortfall, 6, "14 unexpired units exist");
});

test("GST is extracted from the inclusive MRP and CGST + SGST always add back to the tax", () => {
  const s = gstSplit(11200, 12);                  // ₹112 at 12%
  assert.deepEqual(s, { taxable: 10000, tax: 1200, cgst: 600, sgst: 600 });
  const odd = gstSplit(10001, 5);
  assert.equal(odd.taxable + odd.cgst + odd.sgst, 10001);
  assert.deepEqual(gstSplit(5000, 0), { taxable: 5000, tax: 0, cgst: 0, sgst: 0 });
});

test("a bill is priced from MRP, discounts, GST and rounded to the rupee", () => {
  const { lines, totals } = computeBill([
    { mrp: 112, qty: 2, gstPercent: 12, discountPercent: 0 },
    { mrp: 33.33, qty: 3, gstPercent: 5, discountPercent: 10 }
  ], { billDiscountPercent: 0 });
  assert.equal(lines.length, 2);
  assert.equal(totals.subtotal, 323.99);
  assert.equal(totals.total, Math.round(totals.taxable + totals.cgst + totals.sgst + totals.roundOff));
  assert.equal(Number.isInteger(totals.total), true);
  assert.ok(Math.abs(totals.roundOff) <= 0.5);
  assert.equal(Math.round((totals.taxable + totals.cgst + totals.sgst + totals.roundOff) * 100), Math.round(totals.total * 100));
});

test("bill discount applies after line discount and never goes below zero", () => {
  const { totals } = computeBill([{ mrp: 100, qty: 1, gstPercent: 0, discountPercent: 10 }], { billDiscountPercent: 10 });
  assert.equal(totals.total, 81);
  assert.equal(computeBill([{ mrp: 100, qty: 1, gstPercent: 0 }], { billDiscountPercent: 100 }).totals.total, 0);
});

test("medicine validation", () => {
  const ok = validateMedicine({ name: " Paracetamol 500 ", mrp: "30.5", gstPercent: 12, schedule: "otc" });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.name, "Paracetamol 500");
  assert.equal(ok.value.rxRequired, false);
  assert.equal(validateMedicine({ name: "Amoxicillin", mrp: 90, schedule: "H" }).value.rxRequired, true);
  for (const bad of [{ name: "", mrp: 5 }, { name: "Abc", mrp: 0 }, { name: "Abc", mrp: -1 }, { name: "Abc", mrp: 5, gstPercent: 7 },
    { name: "Abc", mrp: 5, schedule: "Q" }, { name: "Abc", mrp: 5, barcode: "a b" }, { name: "Abc", mrp: 5, reorderLevel: -2 }]) {
    assert.equal(validateMedicine(bad).ok, false, JSON.stringify(bad));
  }
  assert.doesNotMatch(validateMedicine({ name: "<b>Crocin</b>", mrp: 5 }).value.name, /[<>]/);
});

test("purchase lines reject expired, malformed and non-integer input", () => {
  const good = { medicineId: "m1", batchNo: "B1", expiry: "12/2027", qty: 10, purchasePrice: 20, mrp: 30 };
  assert.equal(validatePurchaseLine(good, "2026-09-30").ok, true);
  assert.equal(validatePurchaseLine(good, "2026-09-30").value.expiry, "2027-12-31");
  for (const patch of [{ expiry: "01/2026" }, { expiry: "x" }, { qty: 0 }, { qty: 1.5 }, { batchNo: "" }, { mrp: 0 }, { purchasePrice: -1 }]) {
    assert.equal(validatePurchaseLine({ ...good, ...patch }, "2026-09-30").ok, false, JSON.stringify(patch));
  }
});

test("alerts list low stock, expiring and expired batches", () => {
  const meds = [{ id: "a", name: "A", totalStock: 3, reorderLevel: 10 }, { id: "b", name: "B", totalStock: 50, reorderLevel: 10 }, { id: "c", name: "C", totalStock: 0, reorderLevel: 0, active: false }];
  const batches = [
    { id: "1", medicineId: "a", qty: 3, expiry: "2026-10-15" },
    { id: "2", medicineId: "b", qty: 5, expiry: "2026-08-01" },
    { id: "3", medicineId: "b", qty: 45, expiry: "2028-01-31" },
    { id: "4", medicineId: "b", qty: 0, expiry: "2026-01-31" }
  ];
  const a = stockAlerts(meds, batches, "2026-09-30");
  assert.deepEqual(a.lowStock.map(m => m.id), ["a"]);
  assert.deepEqual(a.expiring.map(b => b.id), ["1"]);
  assert.deepEqual(a.expired.map(b => b.id), ["2"], "empty expired batches are not alerts");
});
