/* Builds the company pages from scripts/site-data.mjs.
 *
 *   products.html, products/<slug>.html, industries.html
 *   the marked blocks in index.html, about.html, contact.html and pricing.html
 *   the header and footer on every other marketing page
 *
 * Safe to run again: it replaces what sits between <!-- co:name --> markers
 * and leaves the rest of a hand-written page alone.
 *
 * Run: npm run build:site
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { COMPANY, INDUSTRIES, LATER, PRICE, PRODUCTS, STATUS } from "./site-data.mjs";

const SITE = "https://scan2plate.com";
const esc = v => String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const inr = n => `₹${n.toLocaleString("en-IN")}`;
const list = (items, cls) => `<ul class="${cls}">${items.map(i => `<li>${esc(i)}</li>`).join("")}</ul>`;
const bySlug = Object.fromEntries(PRODUCTS.map(p => [p.slug, p]));

/* ---------- drawings: flat, two inks, standing on the shop floor ---------- */
const K = 'fill="none" stroke="#111" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"';
const O = 'fill="#f39a2b" stroke="#111" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"';
const W = 'fill="#fff" stroke="#111" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"';
const ART = {
  restaurant: `<path ${O} d="M8 92h84v8H8z"/><path ${W} d="M30 24h40v52H30z"/><path fill="#111" d="M36 30h11v11H36zM53 30h11v11H53zM36 47h11v11H36zM53 47h5v5h-5zM59 53h5v5h-5z"/><path ${K} d="M36 67h28"/><path ${W} d="M42 76h16l6 16H36z"/>`,
  hotel: `<path ${O} d="M8 92h84v8H8z"/><circle ${W} cx="50" cy="34" r="13"/><path ${K} d="M50 47v38M50 74h12M50 85h9"/><path ${O} d="M18 52h22v26H18z"/><path ${K} d="M29 52l12-12"/><path fill="#111" d="M24 59h10v3H24zM24 66h10v3H24z"/>`,
  hospital: `<path ${W} d="M10 62h80v16H10z"/><path ${O} d="M10 40h10v50H10zM80 54h10v36H80z"/><path ${W} d="M22 50h20v12H22z"/><path ${O} d="M54 14h12v10h10v12H66v10H54V36H44V24h10z"/><path ${K} d="M10 100h80"/>`,
  laboratory: `<path ${W} d="M26 20h14v58a7 7 0 0 1-14 0zM60 20h14v58a7 7 0 0 1-14 0z"/><path ${O} d="M26 52h14v26a7 7 0 0 1-14 0zM60 40h14v38a7 7 0 0 1-14 0z"/><path ${K} d="M22 20h22M56 20h22M12 60h10M44 60h12M78 60h10M12 60v40M88 60v40M8 100h84"/>`,
  pharmacy: `<path ${W} d="M14 34h44v58H14z" transform="rotate(-9 36 63)"/><g ${O}><circle cx="27" cy="51" r="6"/><circle cx="43" cy="48" r="6"/><circle cx="30" cy="67" r="6"/><circle cx="46" cy="64" r="6"/><circle cx="33" cy="83" r="6"/><circle cx="49" cy="80" r="6"/></g><path ${W} d="M66 48h22v44H66z"/><path ${O} d="M68 34h18v14H68zM66 60h22v18H66z"/><path ${K} d="M8 100h84"/>`,
  school: `<path ${W} d="M10 22h80v50H10z"/><path ${O} d="M10 72h80v7H10z"/><path ${K} d="M24 58l8-22 8 22M27 50h10M54 36h18M54 47h22M54 58h12M22 79l-6 21M78 79l6 21M8 100h84"/>`,
  retail: `<path ${K} d="M50 26v-6a6 6 0 1 1 6 5"/><path ${K} d="M50 26L22 42M50 26l28 16"/><path ${O} d="M36 36h28l24 14-9 17-9-5v34H30V62l-9 5-9-17z"/><path ${K} d="M41 36a9 9 0 0 0 18 0"/>`,
  photography: `<path ${K} d="M50 74L30 100M50 74l20 26M50 74v26"/><path ${W} d="M16 34h68v38H16z"/><path ${O} d="M36 24h24l5 10H31z"/><circle ${O} cx="50" cy="53" r="13"/><circle ${W} cx="50" cy="53" r="5"/><path fill="#111" d="M73 40h6v5h-6z"/>`,
  salon: `<path ${K} d="M34 72L62 18M62 72L34 18"/><circle ${O} cx="29" cy="82" r="11"/><circle ${O} cx="67" cy="82" r="11"/><path ${K} d="M8 100h84"/>`,
  gym: `<path ${K} d="M28 66h44"/><path ${O} d="M18 44h12v44H18zM70 44h12v44H70z"/><path ${W} d="M8 54h10v24H8zM82 54h10v24H82z"/><path ${K} d="M4 100h92"/>`
};
const art = slug => `<svg viewBox="0 0 100 102" aria-hidden="true" focusable="false">${ART[slug]}</svg>`;

/* ---------- shared pieces ---------- */
const NAV = [["Home", "/"], ["Products", "/products"], ["Industries", "/industries"], ["Pricing", "/pricing"], ["Features", "/features"], ["About us", "/about"], ["Contact", "/contact"]];
const navLinks = here => NAV.map(([label, href]) => `<a href="${href}"${href === here ? ' aria-current="page"' : ""}>${label}</a>`).join("")
  + `<a href="/admin-login.html">Login</a><a class="co-btn is-main" href="/products">Get started</a>`;
export const header = here => `<header class="co co-head">
  <a class="co-skip" href="#main">Skip to content</a>
  <div class="co-wrap co-bar">
    <a class="co-logo" href="/"><img src="/assets/logo.webp" alt="" width="42" height="42">Scan2Plate</a>
    <nav class="co-nav is-wide" aria-label="Main">${navLinks(here)}</nav>
    <details class="co-menu"><summary>Menu</summary><nav class="co-nav" aria-label="Main, small screens">${navLinks(here)}</nav></details>
  </div>
</header>`;

const LEGAL = [["GSTIN", COMPANY.gstin], ["CIN", COMPANY.cin], ["PAN", COMPANY.pan], ["TAN", COMPANY.tan]];
export const footer = () => `<footer class="co co-foot">
  <div class="co-wrap">
    <div class="co-foot-grid">
      <address>
        <h2>${COMPANY.name}</h2>
        <span>Scan, Order &amp; Relax</span>
        <span>${esc(COMPANY.address)}</span>
        <a href="mailto:${COMPANY.email}">${COMPANY.email}</a>
        <a href="tel:${COMPANY.phone.replace(/\s/g, "")}">${COMPANY.phone}</a>
      </address>
      <div><h2>Products</h2><ul>${PRODUCTS.map(p => `<li><a href="/products/${p.slug}">${esc(p.sign)}</a></li>`).join("")}</ul></div>
      <div><h2>Company</h2><ul><li><a href="/industries">Industries</a></li><li><a href="/pricing">Pricing</a></li><li><a href="/features">Features</a></li><li><a href="/about">About us</a></li><li><a href="/contact">Contact</a></li><li><a href="/blog">Blog</a></li><li><a href="/download">Download the apps</a></li></ul></div>
      <div><h2>Help and policies</h2><ul><li><a href="/contact">Support</a></li><li><a href="/track.html">Track a food order</a></li><li><a href="/privacy-policy">Privacy policy</a></li><li><a href="/terms-of-service">Terms and conditions</a></li><li><a href="/refund-policy">Refund policy</a></li><li><a href="/cookie-policy">Cookie policy</a></li></ul></div>
    </div>
    <dl class="co-legal">${LEGAL.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
  </div>
</footer>`;

const status = p => `<span class="co-status" data-status="${p.status}">${STATUS[p.status].label}</span>`;
const price = p => `<p class="co-price">${inr(PRICE)} <small>a month${p.status === "development" ? ", when it opens" : ""}</small></p>`;
const startHref = p => (p.status === "available" ? `/products/${p.slug}#pricing` : `/contact?product=${p.slug}`);
const startLabel = p => ({ available: "Get started", early: "Ask for access", development: "Register interest" })[p.status];
const shop = (p, tag = "a") => `<${tag} class="co-shop" data-status="${p.status}"${tag === "a" ? ` href="/products/${p.slug}"` : ""}>
      <span class="co-sign">${esc(p.sign)}</span>
      <span class="co-door">${art(p.slug)}<span class="co-shutter">${p.status === "available" ? "" : `<b>${STATUS[p.status].short}</b>`}</span></span>
    </${tag}>`;
const faqBlock = faqs => `<div class="co-faq">${faqs.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("")}</div>`;
const faqLd = faqs => ({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) });
const crumbLd = trail => ({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: trail.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${SITE}${path}` })) });
const ld = o => `<script type="application/ld+json">\n${JSON.stringify(o, null, 2)}\n</script>`;

export const checkoutModal = `<div class="co checkout-modal" id="checkoutModal" role="dialog" aria-modal="true" aria-labelledby="checkoutModalTitle">
  <div class="checkout-modal-panel">
    <button type="button" class="checkout-modal-close" data-close-checkout aria-label="Close">&times;</button>
    <div data-checkout-form-step>
      <h3 id="checkoutModalTitle">Restaurant software, ${inr(PRICE)} a month</h3>
      <p>Tell us about your restaurant, then pay securely with Razorpay.</p>
      <form data-checkout-form novalidate>
        <label>Restaurant name<input name="restaurantName" autocomplete="organization" required></label>
        <label>Owner name<input name="ownerName" autocomplete="name" required></label>
        <label>Phone<input name="phone" type="tel" autocomplete="tel" required></label>
        <label>Email<input name="email" type="email" autocomplete="email" required></label>
        <label>City<input name="city" autocomplete="address-level2" required></label>
        <p class="checkout-error hidden" data-checkout-error role="alert"></p>
        <button type="submit" class="btn btn-dark">Continue to Payment — ${inr(PRICE)}</button>
      </form>
    </div>
    <div class="hidden checkout-status" data-checkout-paying-step><p>Opening secure Razorpay checkout…</p></div>
    <div class="hidden checkout-status" data-checkout-success-step>
      <h3>Payment verified</h3><p>Our team will activate your Scan2Plate account within 24 hours.</p>
      <button type="button" class="btn" data-close-checkout>Close</button>
    </div>
    <div class="hidden checkout-status" data-checkout-failed-step>
      <h3>Payment was not completed</h3><p>Scan2Plate has not charged your account. You can try again now.</p>
      <div class="checkout-status-actions"><button type="button" class="btn btn-dark" data-checkout-retry>Try again</button><a href="/contact" class="btn">Contact support</a></div>
    </div>
  </div>
</div>`;

function page({ path, title, meta, body, schema, here, extra = "" }) {
  const url = `${SITE}${path}`;
  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(meta)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="theme-color" content="#f39a2b">
<link rel="canonical" href="${url}">
<link rel="icon" href="/assets/logo.PNG">
<link rel="manifest" href="/site.webmanifest">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Scan2Plate">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(meta)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/assets/scan2plate-hero.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(meta)}">
<meta name="twitter:image" content="${SITE}/assets/scan2plate-hero.jpg">
<link rel="preload" href="/assets/fonts/anek-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/company.css">
${schema.map(ld).join("\n")}
</head>
<body class="co">
${header(here)}
<main id="main">
${body}
</main>
${footer()}
${extra}
</body>
</html>
`;
}

/* ---------- pages ---------- */
const PLANCARD = `<div class="plans plans-single">
        <div class="plan-card">
          <div class="plan-tag">Scan2Plate for restaurants</div>
          <div class="price">${inr(PRICE)} <span>a month, per restaurant</span></div>
          <ul class="plan-checklist">${["QR ordering and digital menu", "Kitchen display and tickets", "Tables and running bills", "GST billing and payment records", "Stock and supplier bills", "Staff, attendance and payroll", "Sales and payment reports", "Windows and Android billing apps"].map(f => `<li>${f}</li>`).join("")}</ul>
          <div class="plan-cta-group"><button type="button" class="btn btn-dark" data-open-checkout>Get started for ${inr(PRICE)}</button><a class="btn" href="/contact?product=restaurant">Book a free demo</a></div>
          <p class="plan-note">Tax, if it applies, is shown before you pay.</p>
        </div>
      </div>`;
const GUIDES = [["Billing software", "/restaurant-billing-software"], ["Restaurant POS", "/restaurant-pos"], ["QR ordering", "/restaurant-qr-ordering"], ["Digital menu", "/digital-menu"], ["Table ordering", "/table-ordering-system"], ["Kitchen display", "/kitchen-display-system"], ["Stock control", "/restaurant-inventory"], ["Sales reports", "/restaurant-analytics"], ["For cafes", "/cafe-billing-software"], ["For cloud kitchens", "/cloud-kitchen-software"], ["Compare with Petpooja", "/petpooja-alternative"]];
const SHOTS = {
  restaurant: ["/assets/screen-order-tracking.webp", 390, 760, "What a guest sees after ordering from the table. Sample order.", "co-phone"],
  hotel: ["/assets/screen-hotel-front-desk.webp", 1280, 800, "The front desk screen of a new hotel, before its first booking.", "co-shot"]
};
const shot = slug => { const [src, w, h, cap, cls] = SHOTS[slug]; return `<figure><div class="${cls}"><img src="${src}" width="${w}" height="${h}" alt="${esc(cap)}" loading="lazy" decoding="async"></div><figcaption>${esc(cap)}</figcaption></figure>`; };

function productPage(p) {
  const path = `/products/${p.slug}`;
  const dev = p.status === "development";
  const primary = p.status === "available" ? `<button type="button" class="co-btn is-main" data-open-checkout>Get started</button>` : `<a class="co-btn is-main" href="${startHref(p)}">${startLabel(p)}</a>`;
  const others = PRODUCTS.filter(x => x.slug !== p.slug);
  const body = `
<div class="co-wrap"><nav class="co-crumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/products">Products</a></li><li aria-current="page">${esc(p.sign)}</li></ol></nav></div>
<section class="co-page-top"><div class="co-wrap co-page-grid">
  <div class="co-copy">
    ${status(p)}
    <h1>${esc(p.name)}</h1>
    <p class="co-lead">${esc(p.lead)}</p>
    ${price(p)}
    <div class="co-btns">${primary}<a class="co-btn" href="/contact?product=${p.slug}">${dev ? "Tell us what you need" : "Book a free demo"}</a></div>
  </div>
  <div class="co-street">${shop(p, "div")}</div>
</div></section>
<section class="co-sec is-tint"><div class="co-wrap">
  <div class="co-sec-head"><h2>${dev ? "What we plan to build" : "What it does"}</h2>${dev ? `<p class="co-lead">None of this is on sale yet. We list it so you can tell us what is missing.</p>` : ""}</div>
  <div class="co-groups">${p.groups.map(([h, items]) => `<div><h3>${esc(h)}</h3>${list(items, dev ? "co-ticks co-plans-list" : "co-ticks")}</div>`).join("")}</div>
</div></section>
${SHOTS[p.slug] ? `<section class="co-sec"><div class="co-wrap ${p.slug === "restaurant" ? "co-lead-product" : ""}">
  ${p.slug === "restaurant" ? `<div class="co-copy"><h2>The guest always knows where the food is</h2><p class="co-lead">When the kitchen moves an order from new to preparing to ready, the guest's phone changes with it. Fewer people walk to the counter to ask.</p><p>In use at Old Monk Cafe, Darbhanga.</p></div>` : `<div class="co-sec-head"><h2>One screen for the front desk</h2><p class="co-lead">Occupancy, arrivals, departures and rooms waiting for cleaning, as they stand now.</p></div>`}
  ${shot(p.slug)}
</div></section>` : ""}
${p.planned ? `<section class="co-sec is-tint"><div class="co-wrap co-copy"><h2>Planned next</h2>${list(p.planned, "co-ticks co-plans-list")}</div></section>` : ""}
${p.status === "available" ? `<section class="co-sec is-tint" id="pricing"><div class="co-wrap"><div class="co-sec-head"><h2>One price, everything included</h2></div>
      ${PLANCARD}</div></section>
<section class="co-sec"><div class="co-wrap"><div class="co-sec-head"><h2>Read more about each part</h2></div><ul class="co-btns">${GUIDES.map(([l, h]) => `<li><a class="co-link" href="${h}">${l}</a></li>`).join("")}</ul></div></section>` : ""}
<section class="co-sec"><div class="co-wrap"><div class="co-sec-head"><h2>Common questions</h2></div>${faqBlock(p.faqs)}</div></section>
<section class="co-sec is-tint"><div class="co-wrap"><div class="co-sec-head"><h2>Other applications</h2></div><ul class="co-btns">${others.map(o => `<li><a class="co-link" href="/products/${o.slug}">${esc(o.sign)}</a></li>`).join("")}</ul></div></section>`;
  const software = dev ? [] : [{ "@context": "https://schema.org", "@type": "SoftwareApplication", name: `Scan2Plate ${p.name}`, applicationCategory: "BusinessApplication", operatingSystem: "Web browser", url: `${SITE}${path}`, description: p.meta, provider: { "@id": `${SITE}/#organization` }, offers: { "@type": "Offer", price: String(PRICE), priceCurrency: "INR", availability: p.status === "available" ? "https://schema.org/InStock" : "https://schema.org/LimitedAvailability" } }];
  return page({
    path, title: p.title, meta: p.meta, body, here: "/products",
    schema: [crumbLd([["Home", "/"], ["Products", "/products"], [p.sign, path]]), ...software, faqLd(p.faqs)],
    extra: p.status === "available" ? `${checkoutModal}\n<script type="module" src="/js/landing-pricing.js"></script>\n<script src="/js/checkout.js" defer></script>` : ""
  });
}

const card = p => `<article class="co-card" data-status="${p.status}">
  <div class="co-card-top">${status(p)}${art(p.slug)}</div>
  <div class="co-card-body"><h2 style="font-size:1.45rem">${esc(p.name)}</h2><p>${esc(p.lead)}</p>${list(p.groups.map(g => g[1][0]).concat(p.groups[0][1][1]).slice(0, 4), p.status === "development" ? "co-ticks co-plans-list" : "co-ticks")}${price(p)}</div>
  <div class="co-card-foot"><a class="co-btn" href="/products/${p.slug}" aria-label="View details of ${esc(p.name)}">View details</a><a class="co-btn is-main" href="${startHref(p)}">${startLabel(p)}</a></div>
</article>`;

const productsPage = () => page({
  path: "/products", here: "/products",
  title: "Business Management Software for 10 Industries | Scan2Plate",
  meta: "Software for restaurants, hotels, hospitals, laboratories, pharmacies, schools, shops, studios, salons and gyms. ₹499 a month each. See which are open today.",
  schema: [crumbLd([["Home", "/"], ["Products", "/products"]]), { "@context": "https://schema.org", "@type": "ItemList", itemListElement: PRODUCTS.map((p, i) => ({ "@type": "ListItem", position: i + 1, name: p.name, url: `${SITE}/products/${p.slug}` })) }],
  body: `<section class="co-page-top" style="padding-top:clamp(40px,6vw,76px)"><div class="co-wrap co-copy"><h1>Software made for the business you run</h1><p class="co-lead">Each application is separate, with its own screens, staff and records, and costs ${inr(PRICE)} a month. We mark what you can use today and what we are still building.</p></div></section>
<section style="padding-bottom:clamp(56px,7vw,100px)"><div class="co-wrap co-cards">${PRODUCTS.map(card).join("\n")}</div></section>
<section class="co-sec is-tint"><div class="co-wrap co-two"><div><h2>Also on our list</h2><p>We have not started these. If one is yours, tell us, because requests decide the order.</p><div class="co-btns"><a class="co-btn is-main" href="/contact?product=other">Request software</a></div></div>${list(LATER, "co-ticks co-plans-list")}</div></section>`
});

const industriesPage = () => page({
  path: "/industries", here: "/industries",
  title: "Software by Industry for Indian Businesses | Scan2Plate",
  meta: "Find the Scan2Plate application for your kind of business, from cafes and hotels to clinics, schools, shops and gyms, and see whether it is open today.",
  schema: [crumbLd([["Home", "/"], ["Industries", "/industries"]])],
  body: `<section class="co-page-top" style="padding-top:clamp(40px,6vw,76px)"><div class="co-wrap co-copy"><h1>What do you run?</h1><p class="co-lead">Find your business and go straight to the software made for it.</p></div></section>
<section style="padding-bottom:clamp(56px,7vw,100px)"><div class="co-wrap co-groups">${INDUSTRIES.map(([h, items]) => `<div><h2 style="font-size:1.5rem;padding-bottom:10px;border-bottom:3px solid var(--orange)">${h}</h2><ul style="display:grid;gap:12px">${items.map(([l, s]) => `<li style="display:grid;gap:2px"><a class="co-link" style="justify-self:start" href="/products/${s}">${l}</a>${status(bySlug[s])}</li>`).join("")}</ul></div>`).join("")}</div></section>
<section class="co-end"><div class="co-wrap"><h2>Your business is not here?</h2><p>Tell us what you run and what takes up most of your day.</p><a class="co-btn" href="/contact?product=other">Contact us</a></div></section>`
});

const bill = `<div class="co-bill"><h3>One owner, one month</h3><dl>${["Restaurant", "Hotel", "Pharmacy", "Laboratory"].map(n => `<dt>${n}</dt><dd>${inr(PRICE)}</dd>`).join("")}<dt class="is-total">Total</dt><dd class="is-total">${inr(PRICE * 4)}</dd></dl><p>An example. You pay only for the applications you use, once they are open.</p></div>`;

const HOME_FAQS = [
  ["Which applications can I use today?", "Restaurant software is available now. Hotel software is in early access, so we set it up with you. The others are in development and are marked that way."],
  ["How much does Scan2Plate cost?", "₹499 a month for each business application. If you run a restaurant and a hotel, that is two subscriptions, ₹998 a month. Tax, if it applies, is shown before you pay."],
  ["What happens to my records if my subscription ends?", "They are kept. Access to the dashboard is paused, and it returns when you renew."],
  ["Can I see it before I pay?", "Yes. Ask for a free demo and we will show you the software with your own menu or room types."]
];
export const home = `<section class="co-hero">
  <div class="co-wrap">
    <h1>One platform. Every business. Smarter operations.</h1>
    <p class="co-lead">Business software for restaurants, hotels, laboratories, hospitals, pharmacies, schools, shops and more. Each one has its own application, at ${inr(PRICE)} a month.</p>
    <div class="co-btns"><a class="co-btn is-main" href="/products">Explore software</a><a class="co-btn" href="/products/restaurant">See restaurant software</a></div>
  </div>
  <div class="co-street" role="group" aria-label="Our applications">${PRODUCTS.map(p => shop(p)).join("")}</div>
  <div class="co-wrap" style="padding-block:18px 0"><p class="co-key"><span class="k-open">Open: use it today</span><span class="k-early">Half open: early access</span><span class="k-development">Closed: we are building it</span></p></div>
</section>
<section class="co-sec"><div class="co-wrap co-lead-product">
  <div class="co-copy">
    ${status(bySlug.restaurant)}
    <h2>Scan the table, send it to the kitchen, print the bill</h2>
    <p class="co-lead">${esc(bySlug.restaurant.lead)}</p>
    ${list(["Guests order without installing an app", "Orders ring in the kitchen with the table number", "GST bills with cash, UPI and card records", "Windows and Android apps keep billing offline"], "co-ticks")}
    ${price(bySlug.restaurant)}
    <div class="co-btns"><button type="button" class="co-btn is-main" data-open-checkout>Get started</button><a class="co-btn" href="/products/restaurant">View details</a></div>
    <p>In use at Old Monk Cafe, Darbhanga.</p>
  </div>
  ${shot("restaurant")}
</div></section>
<section class="co-sec is-tint" id="products"><div class="co-wrap">
  <div class="co-sec-head"><h2>Every business gets its own application</h2><p class="co-lead">A hotel does not work like a kitchen, so we do not give it the kitchen's screens with a new name.</p></div>
  <div class="co-rows">${PRODUCTS.slice(1).map(p => `<div class="co-row">${art(p.slug)}<div><h3>${esc(p.sign)}</h3>${status(p)}</div><p>${esc(p.short)}</p><a class="co-link" href="/products/${p.slug}" aria-label="View details of ${esc(p.name)}">View details</a></div>`).join("")}</div>
</div></section>
<section class="co-sec is-dark" id="pricing"><div class="co-wrap co-split">
  <div class="co-copy"><h2>${inr(PRICE)} a month for each application</h2><p class="co-lead">Run one shop or four. Every business keeps its own staff, records, bills and subscription, and nothing is shared between them.</p><p class="co-lead">We are building one login that opens all your businesses. Until it is ready, each business has its own login.</p><div class="co-btns"><a class="co-btn is-main" href="/pricing">See pricing</a></div></div>
  ${bill}
</div></section>
<section class="co-sec"><div class="co-wrap">
  <div class="co-sec-head"><h2>How to start with restaurant software</h2></div>
  <ol class="co-steps"><li><h3>Tell us about your restaurant</h3><p>Your name, phone, email and city.</p></li><li><h3>Pay for the first month</h3><p>${inr(PRICE)} through Razorpay.</p></li><li><h3>Get your login</h3><p>We activate your account within 24 hours.</p></li><li><h3>Add your menu and staff</h3><p>Items, prices, tables, and a login for each person.</p></li><li><h3>Place the QR codes</h3><p>One for each table. Guests can order straight away.</p></li></ol>
</div></section>
<section class="co-sec is-tint" id="hardware"><div class="co-wrap">
  <div class="co-sec-head"><h2>Works with the machines on your counter</h2><p class="co-lead">Whether a device works depends on its maker, driver and model. We name a model only after testing it.</p></div>
  <div class="co-two"><div><h3>In use now</h3>${list(["Thermal printers for bills and kitchen tickets, installed on your device", "Windows computers with the billing app", "Android phones, tablets and Android POS devices with the billing app"], "co-ticks")}<a class="co-link" style="justify-self:start" href="/download">Download the apps</a></div>
  <div><h3>Planned, one tested model at a time</h3>${list(["Barcode printers and scanners", "Fingerprint attendance machines", "RFID readers and hotel door locks", "Cash drawers and weighing scales", "Gym gates and customer displays"], "co-ticks co-plans-list")}</div></div>
</div></section>
<section class="co-sec" id="answers"><div class="co-wrap"><div class="co-sec-head"><h2>Common questions</h2></div>${faqBlock(HOME_FAQS)}</div></section>
<section class="co-end"><div class="co-wrap"><h2>Your business deserves smarter software</h2><p>See the restaurant software today, or tell us which shutter to open next.</p><div class="co-btns"><a class="co-btn" href="/products">Explore our products</a><a class="co-btn" href="/contact">Contact us</a></div></div></section>`;

const companyDetails = `<dl class="co-details"><dt>Company</dt><dd>${COMPANY.name}</dd><dt>Registered address</dt><dd>${esc(COMPANY.address)}</dd><dt>Email</dt><dd><a href="mailto:${COMPANY.email}">${COMPANY.email}</a></dd><dt>Phone</dt><dd><a href="tel:${COMPANY.phone.replace(/\s/g, "")}">${COMPANY.phone}</a></dd>${LEGAL.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
const BLOCKS = {
  home,
  company: `<section class="co co-sec"><div class="co-wrap"><div class="co-sec-head"><h2>Company details</h2></div>${companyDetails}</div></section>`,
  prices: `<section class="co co-sec is-tint" id="all-applications"><div class="co-wrap co-split"><div class="co-copy"><h2>${inr(PRICE)} a month for each application</h2><p class="co-lead">Two businesses means two subscriptions, each with its own renewal date. Restaurant is available now and hotel is in early access. The rest open one by one.</p><a class="co-link" href="/products">See all applications</a></div>${bill}</div></section>`,
  checkout: checkoutModal,
  "contact-options": `<label>What do you need?<select name="product"><option value="">Choose one</option>${PRODUCTS.map(p => `<option value="${p.slug}">${esc(p.name)}</option>`).join("")}<option value="support">Help with my account</option><option value="other">Something else</option></select></label>`
};
export function fillBlocks(html) {
  for (const [name, block] of Object.entries(BLOCKS)) {
    html = html.replace(new RegExp(`(<!-- co:${name} -->)[\\s\\S]*?(<!-- /co:${name} -->)`), (_, a, b) => `${a}\n${block}\n${b}`);
  }
  return html;
}

/* ---------- write ---------- */
if (process.argv[1]?.endsWith("build-site.mjs")) {
  mkdirSync("public/products", { recursive: true });
  const token = (readFileSync("public/index.html", "utf8").match(/js\/firebase\.js(\?v=[\w-]+)/) || ["", ""])[1];
  // build-schema.mjs owns the search data on the pages directly inside public/.
  const keepSchema = file => { const old = existsSync(file) ? readFileSync(file, "utf8") : ""; const blocks = old.match(/ *<script type="application\/ld\+json">[\s\S]*?<\/script>/g); return html => (blocks ? html.replace(/(?:<script type="application\/ld\+json">[\s\S]*?<\/script>\s*)+/, () => `${blocks.join("\n")}\n`) : html); };
  const save = (file, html) => { html = html.replace(/(\/js\/landing-pricing\.js|\/admin-login\.html|\/track\.html)(?=")/g, `$1${token}`); if (!existsSync(file) || readFileSync(file, "utf8") !== html) writeFileSync(file, html); };
  for (const p of PRODUCTS) save(`public/products/${p.slug}.html`, productPage(p));
  for (const f of ["public/products.html", "public/products/index.html"]) save(f, keepSchema("public/products.html")(productsPage()));
  mkdirSync("public/industries", { recursive: true });
  for (const f of ["public/industries.html", "public/industries/index.html"]) save(f, keepSchema("public/industries.html")(industriesPage()));

  let shared = 0;
  const files = readdirSync("public").filter(f => f.endsWith(".html")).map(f => `public/${f}`)
    .concat(existsSync("public/blog") ? readdirSync("public/blog", { recursive: true }).filter(f => String(f).endsWith(".html")).map(f => `public/blog/${f}`) : []);
  for (const file of files) {
    let html = readFileSync(file, "utf8");
    if (/(products|industries)\.html$/.test(file)) continue;
    html = fillBlocks(html);
    const here = file === "public/index.html" ? "/" : file.replace(/^public|\.html$/g, "");
    if (/class="(?:co co-foot|seo-footer)"/.test(html)) {
      html = html.replace(/<header class="(?:co co-head|topbar)"[\s\S]*?<\/header>/, () => header(here)).replace(/<footer class="(?:co co-foot|seo-footer)"[\s\S]*?<\/footer>/, () => footer());
      if (!html.includes("/css/company.css")) html = html.replace("</head>", '  <link rel="stylesheet" href="/css/company.css">\n</head>');
      shared += 1;
    }
    save(file, html);
  }
  console.log(`built ${PRODUCTS.length} product pages, products, industries; shared header and footer on ${shared} pages`);
}
