import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PRODUCTS } from "../public/js/products-catalog.js";
import { validateLead, LEAD_CATEGORIES } from "../public/js/lead-core.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const part = (a, b) => html.slice(html.indexOf(a), html.indexOf(b));
const landing = part("<!-- home:header:start", "<!-- home:main:end -->");
const cards = part('id="industries"', 'id="solutions"');
const text = landing.replace(/<[^>]+>/g, " ").replace(/&#8377;/g, "₹").replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("every catalogue product has exactly one card linking to its page, with the catalogue's status", () => {
  for (const p of PRODUCTS) {
    const card = cards.match(new RegExp(`<article class="h-card rv" id="app-${p.id}"[^>]*>[\\s\\S]*?</article>`))[0];
    assert.equal(card.split(`href="/products/${p.id}"`).length - 1, 1, `${p.id} link`);
    assert.equal(card.includes("Available now"), p.launched === true, `${p.id} available`);
    assert.equal(card.includes("Coming soon"), p.launched !== true, `${p.id} soon`);
  }
  assert.equal((cards.match(/class="h-card rv"/g) || []).length, PRODUCTS.length);
});

test("only Restaurant, Hotel and Laboratory are offered for sign-up; the rest have no buy button", () => {
  assert.deepEqual(PRODUCTS.filter(p => p.launched).map(p => p.id).sort(), ["hotel", "laboratory", "restaurant"]);
  const pricing = part('id="pricing"', 'id="demo"');
  assert.equal((pricing.match(/data-open-checkout/g) || []).length, 1);
});

test("price is stated per business, GST-inclusive, and never as one price for everything", () => {
  assert.match(text, /Starting at ₹499\/month per business application/);
  assert.match(text, /₹1,497\/month/);
  assert.match(text, /separate subscription/i);
  assert.match(text, /inclusive of GST/);
  assert.doesNotMatch(text, /exclusive of GST|plus GST|\+ ?GST|18% extra/i);
});

test("the pricing illustration is computed from the data-price attribute", () => {
  assert.match(landing, /class="h-eq rv" data-price="499"/);
  assert.equal((landing.match(/name="calc"/g) || []).length, PRODUCTS.length);
});

test("no invented proof: customer counts, ratings, testimonials, awards, partner logos", () => {
  assert.doesNotMatch(text, /\b\d[\d,]*\+?\s*(customers|restaurants|clients|hospitals|users)\b|\brated\b|testimonial|award|trusted by|ISO ?\d|certified/i);
});

test("unbuilt hardware is never presented as available", () => {
  const hw = part('id="hardware"', 'id="pricing"');
  for (const name of ["Barcode label printers", "Biometric attendance", "RFID devices"]) {
    const block = hw.match(new RegExp(`<h3>${name}</h3>[\\s\\S]*?</article>`))[0];
    assert.match(block, /Planned/, name);
    assert.doesNotMatch(block, /Available/, name);
  }
  assert.match(hw, /Bridge<\/strong> is in development/);
});

test("hospital is described as a front-office tool and the laboratory states its limits", () => {
  const sol = part('id="solutions"', 'id="one-account"');
  assert.match(sol, /stores no medical records/);
  assert.match(sol, /no analyzer import or patient portal/);
  assert.match(sol, /enter and approve your own reference ranges/);
});

test("the demo form posts to the backend, offers every category and keeps nothing in localStorage", () => {
  const form = part('id="demoForm"', 'id="faq"');
  for (const id of LEAD_CATEGORIES) assert.match(form, new RegExp(`name="category"[\\s\\S]*value="${id}"`), id);
  for (const field of ["name", "business", "category", "phone", "email", "city", "software", "message", "website"]) assert.match(form, new RegExp(`name="${field}"`), field);
  const js = readFileSync(new URL("../public/js/home.js", import.meta.url), "utf8");
  assert.match(js, /\/api\/leads/);
  assert.doesNotMatch(js, /localStorage|sessionStorage/);
});

test("lead rules accept a good enquiry and reject bad ones", () => {
  const good = { name: "Asha", business: "Clinic", category: "hospital", phone: "9876543210", email: "a@b.co", city: "Patna" };
  assert.equal(validateLead(good).ok, true);
  assert.equal(validateLead({ ...good, phone: "1234567890" }).ok, false);
  assert.equal(validateLead({ ...good, category: "x" }).ok, false);
});

test("FAQ has the ten questions and the page keeps the customer ordering screen and its scripts", () => {
  assert.equal((landing.match(/<details>/g) || []).length, 10);
  assert.match(html, /<main id="customerPage"/);
  assert.match(html, /<main id="landingPage"/);
  for (const hook of ["data-open-checkout", "data-open-download-modal", "/js/landing-pricing.js", "/js/company-live.js", "/js/checkout.js"]) assert.ok(html.includes(hook), hook);
});

test("header has Products and Solutions menus, Login and Get Started, and a skip link", () => {
  const head = part("<!-- home:header:start", "<!-- home:header:end -->");
  assert.equal((head.match(/class="h-dd-item"/g) || []).length, PRODUCTS.length);
  assert.match(head, /href="\/admin-login.html"[^>]*>Login/, "the original login must stay one click away");
  assert.match(head, /href="\/my-businesses.html">My Businesses/);
  assert.match(head, /Get Started/);
  assert.match(head, /h-skip/);
});

test("every internal link and anchor on the landing resolves", () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  for (const [, href] of landing.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(href), `#${href}`);
});

test("footer shows only the legal essentials: name, CIN, GSTIN, address, email, phone; no PAN, TAN or price", () => {
  const foot = html.slice(html.indexOf('<footer class="h-footer">'), html.indexOf("<!-- home:main:end -->"));
  const t = foot.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const v of ["SCAN2PLATE PRIVATE LIMITED", "U62091BR2026PTC088933", "10ABVCS4198Q1ZC", "Darbhanga, Bihar", "info@scan2plate.com", "9142579601"]) assert.ok(t.includes(v), v);
  for (const v of ["PTNS23233A", "PAN", "TAN", "per business per month"]) assert.ok(!t.includes(v), `footer must not include ${v}`);
  assert.ok(!/\bABVCS4198Q\b/.test(t), "PAN must not appear on its own (it is inside the GSTIN, which stays)");
  for (const href of ["/privacy-policy", "/terms-of-service", "/refund-policy"]) assert.ok(foot.includes(`href="${href}"`), href);
  assert.equal((t.match(/SCAN2PLATE PRIVATE LIMITED/g) || []).length, 1, "company name appears once");
});
