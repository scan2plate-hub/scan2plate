/* Generates /products, /industries and /products/<id> from the product
   catalogue (public/js/products-catalog.js) and the copy in content/products.mjs.

   - A launched product gets a full, indexable page with its own JSON-LD.
   - A product that is not launched gets a page that says "coming soon", is
     noindex and is left out of the sitemap. Flip `launched` in the catalogue
     when the application ships, then run this again.
   - Nothing here invents customers, ratings, screenshots or dates.

   Run: node scripts/build-products.mjs */
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { PRODUCTS, MONTHLY_PRICE_PAISE } from "../public/js/products-catalog.js";
import { COPY, SECTORS } from "../content/products.mjs";
import { navBlock, companyBlock, company } from "./lib/site-chrome.mjs";
import { ICONS } from "./lib/icons.mjs";

const SITE = "https://scan2plate.com";
const OG = `${SITE}/assets/scan2plate-hero.jpg`;
const PRICE = `&#8377;${MONTHLY_PRICE_PAISE / 100}`;
const esc = s => String(s).replace(/&(?!#?\w+;)/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const icon = id => `<span class="seo-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="${ICONS[id]}"/></svg></span>`;

function page({ path, title, description, robots, jsonld = [], body }) {
  const url = `${SITE}${path}`;
  const indexable = robots.startsWith("index");
  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="${robots}" />
  <link rel="canonical" href="${url}" />
  <link rel="icon" href="/assets/logo.PNG" />
${indexable ? `  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Scan2Plate" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${url}" />
  <meta property="og:image" content="${OG}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${OG}" />
` : ""}  <link rel="stylesheet" href="/css/style.css" />
  <link rel="stylesheet" href="/css/seo.css" />
${jsonld.map(b => `  <script type="application/ld+json">\n${JSON.stringify(b, null, 2)}\n  </script>`).join("\n")}
</head>
<body>
  <header class="topbar">
    <div class="container nav">
      <a class="seo-logo" href="/"><img src="/assets/logo.PNG" alt="Scan2Plate logo" /><span><strong>Scan2Plate</strong><small>${esc(company.tagline)}</small></span></a>
      ${navBlock()}
    </div>
  </header>
  <main>
${body}
  </main>
  <footer class="seo-footer">
    <div class="container seo-footer-grid">
      <div><strong>Scan2Plate</strong><p>Business management software for Indian businesses. One account, one separate subscription for each business application.</p></div>
      <nav aria-label="Footer navigation"><a href="/products">Products</a><a href="/industries">Industries</a><a href="/pricing">Pricing</a><a href="/features">Features</a><a href="/about">About</a><a href="/contact">Contact</a><a href="/privacy-policy">Privacy Policy</a><a href="/terms-of-service">Terms of Service</a><a href="/refund-policy">Refund Policy</a><a href="/cookie-policy">Cookie Policy</a></nav>
      <div><p><strong>Contact</strong><br>${company.phone}<br>${company.supportEmail}</p><a class="btn btn-outline" href="/my-businesses.html">Login</a></div>
    </div>
    ${companyBlock()}
  </footer>
</body>
</html>
`;
}

const crumbs = items => ({
  "@context": "https://schema.org", "@type": "BreadcrumbList",
  itemListElement: items.map(([name, item], i) => ({ "@type": "ListItem", position: i + 1, name, item }))
});
const webPage = (name, description, url) => ({
  "@context": "https://schema.org", "@type": "WebPage", name, description, url, inLanguage: "en-IN",
  isPartOf: { "@type": "WebSite", name: "Scan2Plate", url: `${SITE}/` },
  about: { "@type": "Organization", name: "Scan2Plate", url: `${SITE}/` }
});
const breadcrumb = parts => `<nav class="seo-breadcrumb container" aria-label="Breadcrumb">${parts.map(([label, href], i) => i === parts.length - 1 ? `<span>${label}</span>` : `<a href="${href}">${label}</a><span>/</span>`).join("")}</nav>`;

const live = PRODUCTS.filter(p => p.launched);
const soon = PRODUCTS.filter(p => !p.launched);

function card(p) {
  const c = COPY[p.id];
  const open = p.launched;
  return `<article class="seo-product-card">
        ${icon(p.id)}
        <h3>${esc(p.name)}</h3>
        <span class="seo-status ${open ? "live" : "soon"}">${open ? "Available now" : "Coming soon"}</span>
        <p style="margin-top:10px">${esc(c.short)}</p>
        <ul>${c.features.slice(0, 3).map(f => `<li>${esc(f)}</li>`).join("")}</ul>
        <p><span class="seo-price">${open ? `From ${PRICE}/month` : `Planned at ${PRICE}/month`}</span> per business, inclusive of GST</p>
        <div class="seo-card-actions">
          <a class="btn btn-outline" href="/products/${p.id}">View details</a>
          ${open ? `<a class="btn btn-primary" href="/my-businesses.html">Get started</a>` : `<a class="btn btn-primary" href="/contact?interest=${p.id}">Register interest</a>`}
        </div>
      </article>`;
}

const out = (path, html) => {
  const flat = `public${path}.html`;
  mkdirSync(flat.slice(0, flat.lastIndexOf("/")), { recursive: true });
  writeFileSync(flat, html);
  mkdirSync(`public${path}`, { recursive: true });
  writeFileSync(`public${path}/index.html`, html);          // twin for hosts without clean URLs
};

/* ---- /products ---- */
{
  const title = "Business Management Software India – ₹499/mo | Scan2Plate";
  const description = `One account for every business you run. Restaurant and hotel software are live today and ${soon.length} more are planned. ₹499 a month for each business application you run.`;
  out("/products", page({
    path: "/products", title, description, robots: "index,follow",
    jsonld: [webPage(title, description, `${SITE}/products`), crumbs([["Home", `${SITE}/`], ["Products", `${SITE}/products`]])],
    body: `    ${breadcrumb([["Home", "/"], ["Products"]])}
    <section class="seo-hero seo-hero-simple"><div class="container">
      <h1>Business management software, one application per business</h1>
      <p class="lede"><strong>Scan2Plate gives each kind of business its own application, and one login to run all of them.</strong> Each business you add has its own dashboard, staff, records and subscription at ${PRICE} a month. Two applications are available today; the rest are planned and marked as such.</p>
      <div class="seo-cta"><a class="btn btn-primary" href="/my-businesses.html">Get started</a><a class="btn btn-outline" href="/pricing">See pricing</a></div>
    </div></section>
    <section class="seo-section"><div class="container seo-content seo-wide">
      <h2>Available now</h2>
      <div class="seo-product-grid">${live.map(card).join("\n      ")}</div>
      <h2>Coming soon</h2>
      <p>These applications are being planned. They are not on sale yet, and the feature lists describe what we intend to build, not what exists. Register your interest and we will tell you when one opens.</p>
      <div class="seo-product-grid">${soon.map(card).join("\n      ")}</div>
      <h2>How pricing works across businesses</h2>
      <p>The price is per business application, not per account. A restaurant and a hotel under one login are two subscriptions, ${PRICE} each (inclusive of GST), managed separately. See <a href="/pricing">pricing</a> for an example.</p>
    </div></section>`
  }));
}

/* ---- /industries ---- */
{
  const title = "Software for Indian Businesses by Industry | Scan2Plate";
  const description = "Find the Scan2Plate application for your business: food and hospitality, healthcare, education, retail and services, or fitness. See which are live and planned.";
  out("/industries", page({
    path: "/industries", title, description, robots: "index,follow",
    jsonld: [webPage(title, description, `${SITE}/industries`), crumbs([["Home", `${SITE}/`], ["Industries", `${SITE}/industries`]])],
    body: `    ${breadcrumb([["Home", "/"], ["Industries"]])}
    <section class="seo-hero seo-hero-simple"><div class="container">
      <h1>Software for Indian businesses, by industry</h1>
      <p class="lede"><strong>Pick your industry to see the application built for it.</strong> Each one has its own workflows rather than a generic dashboard with a different title. Food and hospitality are live today; healthcare, education, retail, services and fitness are planned.</p>
    </div></section>
    <section class="seo-section"><div class="container seo-content seo-wide">
${SECTORS.map(s => `      <h2>${esc(s.name)}</h2>
      <p>${esc(s.blurb)}</p>
      <div class="seo-link-grid">${s.products.map(id => { const p = PRODUCTS.find(x => x.id === id); return `<a href="/products/${id}">${esc(p.name)} &mdash; ${p.launched ? "available now" : "coming soon"}</a>`; }).join("")}</div>`).join("\n")}
      <h2>Not listed here?</h2>
      <p>Coaching institutes, hostels, workshops, rentals, property, warehouses, wholesale, travel and events are on our list. <a href="/contact">Tell us what you run</a> and we will weigh it when planning what to build next.</p>
    </div></section>`
  }));
}

/* ---- /products/<id> ---- */
const COMPARE = {
  restaurant: ["Restaurant Software for Multiple Outlets | Scan2Plate", `Run each outlet as its own business under one login: QR ordering, billing, kitchen display and stock. ${"₹499"} a month per restaurant, subscribed separately.`],
  hotel: ["Hotel Management Software India – ₹499/mo | Scan2Plate", "Hotel software with rooms, reservations, check-in, guest folios, housekeeping and night audit. ₹499 a month per property, separate from any restaurant plan."],
  laboratory: ["Laboratory Software India – ₹499/mo | Scan2Plate", "Lab software for registration, your own test catalogue, samples, results, QR-checked reports and billing. ₹499 a month per laboratory, subscribed separately."]
};

for (const p of PRODUCTS) {
  const c = COPY[p.id];
  const url = `${SITE}/products/${p.id}`;
  if (p.launched) {
    const [title, description] = COMPARE[p.id];
    const faqs = c.faqs;
    const jsonld = [
      webPage(title, description, url),
      crumbs([["Home", `${SITE}/`], ["Products", `${SITE}/products`], [p.name, url]]),
      {
        "@context": "https://schema.org", "@type": "SoftwareApplication",
        name: `Scan2Plate ${p.name}`, applicationCategory: "BusinessApplication", operatingSystem: "Web, Windows, macOS, Android, Linux",
        url, description,
        offers: { "@type": "Offer", price: String(MONTHLY_PRICE_PAISE / 100), priceCurrency: "INR", url: `${SITE}/pricing`, availability: "https://schema.org/InStock",
          priceSpecification: { "@type": "UnitPriceSpecification", price: String(MONTHLY_PRICE_PAISE / 100), priceCurrency: "INR", valueAddedTaxIncluded: true, billingDuration: 1, billingIncrement: 1, unitCode: "MON", unitText: "MONTH" } }
      },
      { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) }
    ];
    out(`/products/${p.id}`, page({
      path: `/products/${p.id}`, title, description, robots: "index,follow", jsonld,
      body: `    ${breadcrumb([["Home", "/"], ["Products", "/products"], [p.name]])}
    <section class="seo-hero seo-hero-simple"><div class="container">
      ${icon(p.id)}
      <h1>${esc(c.h1)}</h1>
      <p class="lede"><strong>${esc(c.lede)}</strong></p>
      <p style="margin-top:14px"><span class="seo-status live">Available now</span> &nbsp; <span class="seo-price">${PRICE}/month</span> per business application, inclusive of GST. Built for: ${esc(c.audience.toLowerCase())}.</p>
      <div class="seo-cta"><a class="btn btn-primary" href="/my-businesses.html">Get started</a><a class="btn btn-outline" href="/pricing">See pricing</a><a class="btn btn-outline" href="/products">All products</a></div>
    </div></section>
    <section class="seo-section"><div class="container seo-content">
      <h2>What is included</h2>
      <ul>${c.features.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
${c.sections.map(([h, t]) => `      <h2>${esc(h)}</h2>\n      <p>${t}</p>`).join("\n")}
      <h2>Price</h2>
      <p>${PRICE} a month for this business application. Every business you add, of any kind, is subscribed separately.</p>
      <h2>Questions</h2>
      <div class="seo-faq">${faqs.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("")}</div>
    </div></section>`
    }));
  } else {
    const title = `${p.name} Software – Coming Soon | Scan2Plate`;
    const description = `${p.name} from Scan2Plate is planned and not yet available. See what we intend to build and register your interest.`;
    out(`/products/${p.id}`, page({
      path: `/products/${p.id}`, title, description, robots: "noindex,follow",
      jsonld: [crumbs([["Home", `${SITE}/`], ["Products", `${SITE}/products`], [p.name, url]])],
      body: `    ${breadcrumb([["Home", "/"], ["Products", "/products"], [p.name]])}
    <section class="seo-hero seo-hero-simple"><div class="container">
      ${icon(p.id)}
      <h1>${esc(p.name)} software, coming soon</h1>
      <p class="lede"><strong>${esc(c.short)}</strong></p>
      <p style="margin-top:14px"><span class="seo-status soon">Coming soon</span> &nbsp; Planned at <span class="seo-price">${PRICE}/month</span> per business, inclusive of GST.</p>
      <div class="seo-cta"><a class="btn btn-primary" href="/contact?interest=${p.id}">Register interest</a><a class="btn btn-outline" href="/products">All products</a></div>
    </div></section>
    <section class="seo-section"><div class="container seo-content">
      <div class="seo-notice"><strong>Not available yet.</strong> This application is being planned. You cannot buy or use it today, and the list below describes what we intend to build, not what exists.</div>
      <h2>Planned features</h2>
      <ul>${c.features.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
      <h2>Built for</h2>
      <p>${esc(c.audience)}.</p>
      <h2>What you can use today</h2>
      <p>If you also run a restaurant or a hotel, those applications are <a href="/products">available now</a> under the same login.</p>
    </div></section>`
    }));
  }
}

console.log(`products: ${live.length} live, ${soon.length} coming soon; wrote products, industries and ${PRODUCTS.length} product pages`);
