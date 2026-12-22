/* Shared site chrome: primary navigation, mobile menu and the company block.
   Used by build-products.mjs (new pages) and apply-site-chrome.mjs (existing
   pages). Company facts come from content/company.json, nowhere else. */
import { readFileSync } from "node:fs";

export const company = JSON.parse(readFileSync(new URL("../../content/company.json", import.meta.url), "utf8"));

export const NAV_LINKS = [
  ["Home", "/"], ["Products", "/products"], ["Industries", "/industries"], ["Pricing", "/pricing"],
  ["Features", "/features"], ["About Us", "/about"], ["Contact", "/contact"], ["Login", "/my-businesses.html"]
];
const GET_STARTED = "/my-businesses.html";

export const NAV_START = "<!-- s2p:nav:start -->";
export const NAV_END = "<!-- s2p:nav:end -->";
export const CO_START = "<!-- s2p:company:start -->";
export const CO_END = "<!-- s2p:company:end -->";

const link = ([label, href]) => `<a href="${href}">${label}</a>`;

export function navBlock() {
  const links = NAV_LINKS.map(link).join("\n        ");
  return `${NAV_START}
      <nav class="seo-nav" aria-label="Primary navigation">
        ${links}
        <a class="btn btn-primary" href="${GET_STARTED}">Get Started</a>
      </nav>
      <details class="seo-menu">
        <summary aria-label="Open menu">Menu</summary>
        <div class="seo-menu-list">
          ${NAV_LINKS.map(link).join("\n          ")}
          <a class="btn btn-primary" href="${GET_STARTED}">Get Started</a>
        </div>
      </details>
      ${NAV_END}`;
}

export function companyBlock() {
  return `${CO_START}
    <div class="container seo-company">
      <p><strong data-co="legalName">${company.legalName}</strong> &middot; <span data-co="tagline">${company.tagline}</span></p>
      <p>GSTIN <span data-co="gstin">${company.gstin}</span> &middot; PAN <span data-co="pan">${company.pan}</span> &middot; CIN <span data-co="cin">${company.cin}</span> &middot; TAN <span data-co="tan">${company.tan}</span></p>
      <p>Subscription: &#8377;499 per business per month, inclusive of GST.</p>
      <p>Registered address: <span data-co="address">${company.address}</span></p>
      <p><a data-co="email" data-co-mail href="mailto:${company.email}">${company.email}</a> &middot; <a href="/products">Products</a> &middot; <a href="/industries">Industries</a> &middot; <a href="/pricing">Pricing</a></p>
    </div>
    <script defer src="/js/company-live.js"></script>
    ${CO_END}`;
}
