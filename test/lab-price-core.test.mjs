// Synthetic numbers only.
import test from "node:test";
import assert from "node:assert/strict";
import { validatePricing, sellPrice, adjustPrice, pricesToCsv, preparePriceRows, PRICE_COLUMNS } from "../public/js/lab-price-core.js";
import { parseCsv } from "../public/js/lab-catalogue-core.js";

test("sellPrice: standard, discount, offer window (inclusive), emergency, scheduled price", () => {
  assert.deepEqual(sellPrice({ price: 200 }), { amount: 200, kind: "standard", base: 200 });
  assert.equal(sellPrice({ price: 200, discountPercent: 12.5 }).amount, 175);
  const t = { price: 200, offerPrice: 150, offerFrom: "2026-03-01", offerTo: "2026-03-31" };
  for (const [day, kind] of [["2026-02-28", "standard"], ["2026-03-01", "offer"], ["2026-03-31", "offer"], ["2026-04-01", "standard"]]) assert.equal(sellPrice(t, { today: day }).kind, kind, day);
  assert.equal(sellPrice({ price: 200, offerPrice: 150 }, { today: "2030-01-01" }).kind, "offer", "an offer with no dates is always on");
  assert.equal(sellPrice({ price: 200, emergencyPrice: 300 }, { emergency: true }).amount, 300);
  assert.equal(sellPrice({ price: 200, emergencyPrice: 300 }).amount, 200, "emergency price only when asked");
  assert.equal(sellPrice({ price: 200 }, { emergency: true }).amount, 200, "no emergency price set: standard");
  const s = { price: 200, pendingPrice: 260, pendingFrom: "2026-05-01" };
  assert.equal(sellPrice(s, { today: "2026-04-30" }).amount, 200); assert.equal(sellPrice(s, { today: "2026-05-01" }).amount, 260);
  assert.equal(sellPrice({ price: 0.1 + 0.2 }).amount, 0.3, "no float noise");
});

test("validatePricing: ranges, decimals, dates, pairs", () => {
  assert.equal(validatePricing({ price: 100 }).ok, true);
  for (const bad of [{ price: -1 }, { price: "x" }, { price: 1.234 }, { price: 2e6 }, { price: "" }, { price: 10, discountPercent: 101 }, { price: 10, offerFrom: "2026-02-30" }, { offerFrom: "2026-03-05", offerTo: "2026-03-01" }, { pendingPrice: 5 }, { pendingFrom: "2026-01-01" }, { gstPercent: 7 }]) assert.equal(validatePricing(bad).ok, false, JSON.stringify(bad));
  assert.deepEqual(validatePricing({ price: "12.50", offerPrice: "", active: "no" }).value, { price: 12.5, offerPrice: null, active: false });
  assert.deepEqual(validatePricing({ gstPercent: 5 }).value, { gstPercent: 5 }, "a partial change names only what it changes");
});

test("adjustPrice: percent, add, set, rounding, floor at zero, bad input", () => {
  assert.equal(adjustPrice(250, { mode: "percent", value: -10, round: "rupee" }).price, 225);
  assert.equal(adjustPrice(250, { mode: "percent", value: 10 }).price, 275);
  assert.equal(adjustPrice(255, { mode: "percent", value: 0, round: "ten" }).price, 260);
  assert.equal(adjustPrice(100, { mode: "add", value: -150 }).price, 0);
  assert.equal(adjustPrice(100, { mode: "set", value: 99.99 }).price, 99.99);
  assert.equal(adjustPrice(100, { mode: "percent", value: "x" }).ok, false);
  assert.equal(adjustPrice(100, { mode: "nope", value: 1 }).ok, false);
  assert.equal(adjustPrice(100, { mode: "set", value: 1e9 }).ok, false);
});

test("price file: export then import round-trips; bad rows are reported by row", () => {
  const rows = [{ code: "A1", name: "Test, with comma", masterPrice: 100, price: 90, discountPercent: 0, offerPrice: null, active: true }, { code: "A2", name: 'Quote "x"', masterPrice: 5, price: 5, active: false }];
  const csv = pricesToCsv(rows);
  assert.ok(csv.startsWith("\ufeff" + PRICE_COLUMNS.join(",")));
  const parsed = parseCsv(csv.replace(/^\ufeff/, ""));
  const out = preparePriceRows(parsed);
  assert.equal(out.valid, 2, JSON.stringify(out.items.map(i => i.errors)));
  assert.equal(out.items[1].value.active, false); assert.equal(out.items[0].value.price, 90);
  const bad = preparePriceRows([{ code: "A1", price: 5 }, { code: "A1", price: 6 }, { price: 3 }, { code: "A3", price: "x" }, { code: "A4" }]);
  assert.deepEqual(bad.items.map(i => i.ok), [true, false, false, false, false]);
  assert.match(bad.items[1].errors[0], /row 1/); assert.equal(preparePriceRows([]).ok, false);
});
