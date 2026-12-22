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
      <p><strong>${company.legalName}</strong> &middot; ${company.tagline}</p>
      <p>GSTIN ${company.gstin} &middot; PAN ${company.pan} &middot; CIN ${company.cin} &middot; TAN ${company.tan}</p>
      <p>Registered address: ${company.address}</p>
      <p><a href="mailto:${company.email}">${company.email}</a> &middot; <a href="/products">Products</a> &middot; <a href="/industries">Industries</a> &middot; <a href="/pricing">Pricing</a></p>
    </div>
    ${CO_END}`;
}
