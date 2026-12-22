import test from "node:test";
import assert from "node:assert/strict";
import { validateProduct, validatePurchaseLine, variantLabel, lowStockVariants, refundForLine, returnableQty, withinReturnWindow, totalStock, findVariant, computeBill } from "../public/js/retail-core.js";

const shirt = { name: "Slim Shirt", gstPercent: 5, variants: [{ sku: "ss-m-bl", size: "M", color: "Blue", price: 799, cost: 400 }, { sku: "SS-L-BL", size: "L", color: "Blue", price: 799, barcode: "890100" }] };

test("product validation normalises SKUs and requires variants, prices and unique codes", () => {
  const ok = validateProduct(shirt);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.variants[0].sku, "SS-M-BL");
  assert.equal(ok.value.variants[1].reorderLevel, 2);
  const bad = [
    { ...shirt, name: "" }, { ...shirt, variants: [] }, { ...shirt, gstPercent: 7 },
    { ...shirt, variants: [{ sku: "A", price: 10 }] }, { ...shirt, variants: [{ sku: "AB", price: 0 }] },
    { ...shirt, variants: [{ sku: "AB", price: 5 }, { sku: "ab", price: 5 }] },
    { ...shirt, variants: [{ sku: "AB", price: 5, barcode: "x" }, { sku: "AC", price: 5, barcode: "x" }] },
    { ...shirt, variants: [{ sku: "AB", price: 5, barcode: "has space" }] },
    { ...shirt, variants: Array.from({ length: 61 }, (_, i) => ({ sku: `S${i}0`, price: 5 })) }
  ];
  for (const b of bad) assert.equal(validateProduct(b).ok, false, JSON.stringify(b).slice(0, 80));
  assert.doesNotMatch(validateProduct({ ...shirt, name: "<b>x</b>y" }).value.name, /[<>]/);
});

test("purchase lines", () => {
  assert.equal(validatePurchaseLine({ productId: "p", sku: "ab", qty: 3, cost: 10 }).value.sku, "AB");
  for (const bad of [{ sku: "A", qty: 0, cost: 1 }, { sku: "A", qty: 1.5, cost: 1 }, { sku: "", qty: 1, cost: 1 }, { sku: "A", qty: 1, cost: -1 }]) assert.equal(validatePurchaseLine(bad).ok, false);
});

test("labels, stock totals and low-stock list", () => {
  const p = { id: "p1", name: "Slim Shirt", variants: [{ sku: "A", size: "M", color: "Blue", stock: 1, reorderLevel: 2 }, { sku: "B", size: "L", stock: 9, reorderLevel: 2 }] };
  assert.equal(variantLabel(p, p.variants[0]), "Slim Shirt - M / Blue");
  assert.equal(variantLabel(p, { sku: "Z" }), "Slim Shirt");
  assert.equal(totalStock(p), 10);
  assert.equal(findVariant(p, "B").size, "L");
  assert.deepEqual(lowStockVariants([p, { ...p, id: "p2", active: false }]).map(x => x.sku), ["A"]);
});

test("refunds are the customer's share of what they actually paid", () => {
  const { lines } = computeBill([{ mrp: 799, qty: 3, gstPercent: 5, discountPercent: 10 }], { billDiscountPercent: 5 });
  const line = lines[0];
  assert.equal(refundForLine(line, 3), line.net, "returning everything refunds everything, to the paisa");
  const one = refundForLine(line, 1);
  assert.ok(Math.abs(one * 3 - line.net) < 0.02);
  assert.equal(returnableQty({ qty: 3, returnedQty: 1 }), 2);
  assert.equal(returnableQty({ qty: 3 }), 3);
});

test("return window", () => {
  assert.equal(withinReturnWindow("2026-09-01", "2026-09-30"), true);
  assert.equal(withinReturnWindow("2026-09-01", "2026-10-01"), true);
  assert.equal(withinReturnWindow("2026-09-01", "2026-10-02"), false);
  assert.equal(withinReturnWindow("2026-09-10", "2026-09-01"), false, "a sale dated in the future is not returnable");
});
