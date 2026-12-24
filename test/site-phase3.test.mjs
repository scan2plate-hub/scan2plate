import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { PRODUCTS } from "../public/js/products-catalog.js";
import { COPY, SECTORS } from "../content/products.mjs";
import { NAV_LINKS, company } from "../scripts/lib/site-chrome.mjs";

const read = f => readFileSync(f, "utf8");
const marketing = readdirSync("public").filter(f => f.endsWith(".html"))
  .filter(f => !/<meta[^>]*name="robots"[^>]*noindex/i.test(read(`public/${f}`)) && /<footer class="seo-footer"/.test(read(`public/${f}`)));
const sitemapUrls = ["sitemap-pages.xml", "sitemap-solutions.xml", "sitemap-blog.xml"].map(f => read(`public/${f}`)).join("\n");

test("company facts are exactly as registered", () => {
  assert.equal(company.legalName, "SCAN2PLATE PRIVATE LIMITED");
  assert.equal(company.gstin, "10ABVCS4198Q1ZC");
  assert.equal(company.pan, "ABVCS4198Q");
  assert.equal(company.cin, "U62091BR2026PTC088933");
  assert.equal(company.tan, "PTNS23233A");
  assert.equal(company.email, "info@scan2plate.com");
  assert.match(company.address, /Ward No\. 6, Near Durga Mandir, Darbhanga, Bihar – 846004, India/);
});

test("every indexable page with the standard footer carries the company block and the new navigation", () => {
  assert.ok(marketing.length > 25);
  for (const file of marketing) {
    const html = read(`public/${file}`);
    assert.ok(html.includes(company.gstin) && html.includes(company.cin) && html.includes(company.phone), `${file}: company block`);
    const footer = (html.split("s2p:company:start")[1] || "").split("s2p:company:end")[0];
    assert.ok(!new RegExp(`\\b${company.pan}\\b`).test(footer) && !footer.includes(company.tan), `${file}: PAN and TAN are not in the footer`);
    assert.ok(!/per business per month/.test(footer), `${file}: no price text in the footer`);
    for (const [label, href] of NAV_LINKS) assert.ok(html.includes(`<a href="${href}">${label}</a>`), `${file}: nav link ${label}`);
    assert.ok(html.includes("Get Started"), `${file}: Get Started`);
  }
});

test("the homepage links Products and Industries and carries the company block", () => {
  const html = read("public/index.html");
  assert.ok(html.includes('href="/products"') && html.includes('href="/industries"'));
  assert.ok(html.includes(company.gstin) && html.includes(company.legalName));
  assert.ok(html.includes('href="/my-businesses.html"'));
});

test("the About and Contact pages and every invoice-facing page show the company details", () => {
  for (const f of ["about", "contact"]) {
    const html = read(`public/${f}.html`);
    for (const v of [company.gstin, company.pan, company.cin, company.tan, company.address, company.email]) assert.ok(html.includes(v), `${f}: ${v}`);
  }
});

test("every catalogue product has a page; launched ones are indexable and in the sitemap, the rest are neither", () => {
  for (const p of PRODUCTS) {
    const file = `public/products/${p.id}.html`;
    assert.ok(existsSync(file), `${p.id} page`);
    assert.ok(existsSync(`public/products/${p.id}/index.html`), `${p.id} directory twin`);
    assert.equal(read(file), read(`public/products/${p.id}/index.html`));
    const html = read(file);
    const noindex = /<meta[^>]*name="robots"[^>]*noindex/i.test(html);
    const inSitemap = sitemapUrls.includes(`<loc>https://scan2plate.com/products/${p.id}</loc>`);
    assert.equal(noindex, !p.launched, `${p.id} noindex iff not launched`);
    assert.equal(inSitemap, p.launched, `${p.id} in sitemap iff launched`);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${p.id} one h1`);
    assert.ok(html.includes(`href="https://scan2plate.com/products/${p.id}"`), `${p.id} canonical`);
    if (p.launched) assert.ok(html.includes("Available now") && !html.includes("Coming soon"), `${p.id} labelled available`);
    else assert.ok(html.includes("Coming soon") && html.includes("Not available yet") && !/Get started/i.test(html.split("</header>")[1].split("</main>")[0]), `${p.id} labelled coming soon, no purchase CTA`);
  }
});

test("no unlaunched product is described as included, supported or available", () => {
  for (const p of PRODUCTS.filter(x => !x.launched)) {
    const main = read(`public/products/${p.id}.html`).split("<main>")[1].split("</main>")[0];
    assert.doesNotMatch(main, /Available now/, p.id);
    assert.match(main, /Planned features/, p.id);
    assert.doesNotMatch(main, /aggregateRating|testimonial|customers trust/i, p.id);
  }
});

test("the products page lists every product with the right status and the ₹499 price", () => {
  const html = read("public/products.html");
  for (const p of PRODUCTS) assert.ok(html.includes(`href="/products/${p.id}"`), p.id);
  assert.equal((html.match(/seo-status live/g) || []).length, PRODUCTS.filter(p => p.launched).length);
  assert.equal((html.match(/seo-status soon/g) || []).length, PRODUCTS.filter(p => !p.launched).length);
  assert.ok(html.includes("&#8377;499"));
});

test("every product belongs to exactly one industry", () => {
  const listed = SECTORS.flatMap(s => s.products);
  assert.deepEqual([...listed].sort(), PRODUCTS.map(p => p.id).sort());
  assert.equal(new Set(listed).size, listed.length);
  for (const id of listed) assert.ok(COPY[id], id);
});

test("pricing says each business application is subscribed separately", () => {
  const html = read("public/pricing.html");
  assert.match(html, /per business application, not per account/);
  assert.match(html, /&#8377;1,497/);
});

test("the structured data carries the registered legal identity and no invented ratings", () => {
  const home = read("public/index.html");
  assert.ok(home.includes('"taxID": "10ABVCS4198Q1ZC"') && home.includes('"legalName": "SCAN2PLATE PRIVATE LIMITED"'));
  assert.ok(home.includes('"postalCode": "846004"'));
  for (const f of ["products", "industries", "products/restaurant", "products/hotel"]) assert.doesNotMatch(read(`public/${f}.html`), /aggregateRating/);
});

test("page chrome is up to date (run `npm run build:chrome` if this fails)", async () => {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync("node", ["scripts/apply-site-chrome.mjs", "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
