/* Applies the shared navigation and company block to every page that has the
   standard header/footer. Idempotent: markers delimit what it owns, so running
   it twice changes nothing, and it never touches a page's own content.

   Run:  node scripts/apply-site-chrome.mjs [--check]
   --check exits non-zero if any page would change (used by the tests/CI). */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { navBlock, companyBlock, NAV_START, NAV_END, CO_START, CO_END } from "./lib/site-chrome.mjs";

const check = process.argv.includes("--check");
const files = [];
const walk = dir => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (!["js", "css", "assets", "node_modules"].includes(e.name)) walk(p); }
    else if (e.name.endsWith(".html")) files.push(p);
  }
};
walk("public");

const between = (html, start, end) => {
  const a = html.indexOf(start), b = html.indexOf(end);
  return a >= 0 && b > a ? [a, b + end.length] : null;
};

function applyNav(html) {
  const marked = between(html, NAV_START, NAV_END);
  if (marked) return html.slice(0, marked[0]) + navBlock() + html.slice(marked[1]);
  const old = html.match(/<nav class="seo-nav"[\s\S]*?<\/nav>/);
  return old ? html.replace(old[0], () => navBlock()) : html;
}

function applyCompany(html) {
  if (!/<footer class="seo-footer"/.test(html)) return html;
  const marked = between(html, CO_START, CO_END);
  if (marked) return html.slice(0, marked[0]) + companyBlock() + html.slice(marked[1]);
  return html.replace(/(<footer class="seo-footer"[\s\S]*?)(\s*<\/footer>)/, (_m, a, b) => `${a}\n    ${companyBlock()}${b}`);
}

// The homepage has its own header and footer, so it is handled separately.
function applyHome(html) {
  html = html.replace(/(<nav class="landing-nav-links"[^>]*>)([\s\S]*?)(<\/nav>)/, (_m, open, inner, close) => {
    if (inner.includes('href="/products"')) return _m;
    // "Product" and "Solutions" were in-page anchors; the product catalogue and
    // the industries page take their place. The sections themselves stay on the page.
    return `${open}${inner.replace('<a href="#product">Product</a>', '<a href="/products">Products</a>').replace('<a href="#solutions">Solutions</a>', '<a href="/industries">Industries</a>')}${close}`;
  });
  html = html.replace(/<a href="\.\/admin-login\.html\?v=[^"]*" class="btn btn-outline">Admin Login<\/a>/, '<a href="/my-businesses.html" class="btn btn-outline">Login</a>');
  html = html.replace('<a href="/contact" class="btn btn-primary">Book a Demo</a>', '<a href="/my-businesses.html" class="btn btn-primary">Get Started</a>');
  const marked = between(html, CO_START, CO_END);
  const block = companyBlock();
  if (marked) return html.slice(0, marked[0]) + block + html.slice(marked[1]);
  return html.replace(/(<footer class="footer">[\s\S]*?)(\s*<\/footer>)/, (_m, a, b) => `${a}\n      ${block}${b}`);
}

let changed = 0;
for (const file of files) {
  const before = readFileSync(file, "utf8");
  const after = file === "public/index.html" ? applyHome(before) : applyCompany(applyNav(before));
  if (after !== before) { changed++; if (!check) writeFileSync(file, after); }
}
console.log(`site chrome: ${files.length} pages scanned, ${changed} ${check ? "out of date" : "updated"}`);
if (check && changed) process.exit(1);
