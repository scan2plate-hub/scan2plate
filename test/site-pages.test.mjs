import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { COMPANY, INDUSTRIES, PRODUCTS, STATUS } from "../scripts/site-data.mjs";

const read = file => readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");

test("a product that is not finished is never offered for sale", () => {
  for (const p of PRODUCTS) {
    const html = read(`products/${p.slug}.html`);
    assert.ok(html.includes(STATUS[p.status].label), `${p.slug} shows its status`);
    if (p.status === "available") { assert.match(html, /data-open-checkout/); continue; }
    assert.doesNotMatch(html, /data-open-checkout|InStock/, `${p.slug} must not open a payment`);
    if (p.status === "development") assert.match(html, /None of this is on sale yet/);
  }
});

test("every industry points at a real product", () => {
  const slugs = new Set(PRODUCTS.map(p => p.slug));
  for (const [, items] of INDUSTRIES) for (const [label, slug] of items) assert.ok(slugs.has(slug), label);
});

test("company details are the same on every page that shows them", () => {
  for (const file of ["index.html", "about.html", "contact.html", "products.html"]) {
    const html = read(file);
    for (const key of ["name", "gstin", "cin", "email"]) assert.ok(html.includes(COMPANY[key]), `${file} ${key}`);
  }
});

test("the homepage still contains the customer menu that printed QR codes open", () => {
  const html = read("index.html");
  for (const id of ["customerPage", "menuGrid", "placeOrderBtn", "openBillPanel", "landingPage"]) assert.ok(html.includes(id), id);
  assert.match(html, /params\.get\("restaurantId"\)/);
});

test("the enquiry form does not claim to have sent anything", () => {
  const js = read("js/enquiry.js");
  assert.match(js, /wa\.me\/919142579601/);
  assert.match(js, /Press send there/);
});

test("tax numbers customers do not need are not published", () => {
  for (const file of ["index.html", "about.html", "contact.html", "products.html"]) assert.doesNotMatch(read(file), /<dt>(PAN|TAN)<\/dt>/, file);
});
