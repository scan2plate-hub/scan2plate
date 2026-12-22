import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PRODUCTS } from "../public/js/products-catalog.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const block = html.slice(html.indexOf("<!-- businesses:start"), html.indexOf("<!-- businesses:end -->"));

test("home page lists every product in the catalogue, once, linking to its page", () => {
  for (const p of PRODUCTS) assert.equal(block.split(`href="/products/${p.id}"`).length - 1, 1, p.id);
  assert.equal((block.match(/class="solution-card business-card"/g) || []).length, PRODUCTS.length);
});

test("home page never calls a product available unless the catalogue says launched", () => {
  for (const p of PRODUCTS) {
    const card = block.match(new RegExp(`<a class="solution-card business-card" href="/products/${p.id}">.*?</a>`))[0];
    assert.equal(card.includes("Available now"), p.launched === true, `${p.id} status`);
    assert.equal(card.includes("Coming soon"), p.launched !== true, `${p.id} status`);
  }
});

test("home page states the per-business price and no invented numbers", () => {
  assert.match(block, /&#8377;499 per month, GST included/);
  assert.doesNotMatch(block, /\d+\+?\s*(customers|restaurants|businesses)|\brated\b|testimonial/i);
});
