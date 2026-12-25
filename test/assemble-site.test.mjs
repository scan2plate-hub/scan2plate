import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = mkdtempSync(join(tmpdir(), "s2p-site-"));
execFileSync("node", ["scripts/assemble-site.mjs", out], { cwd: new URL("..", import.meta.url).pathname, stdio: "pipe" });
const has = p => existsSync(join(out, p));

test("pages are published at the root so absolute links resolve", () => {
  for (const p of ["index.html", "products.html", "industries.html", "pricing.html", "js/landing-pricing.js", "css/style.css", "assets/scan2plate-hero.jpg", "sitemap.xml", "robots.txt"]) assert.ok(has(p), p);
  assert.match(readFileSync(join(out, "index.html"), "utf8"), /home:main:start/, "root is the real home page, not the redirect stub");
});

test("old /public/... addresses, the app downloads and the custom domain still work", () => {
  for (const p of ["public/index.html", "public/products.html", "public/js/landing-pricing.js", "app/latest.json", "CNAME", ".nojekyll"]) assert.ok(has(p), p);
  assert.equal(readFileSync(join(out, "CNAME"), "utf8").trim(), "scan2plate.com");
});

test("the stale root-level copies of pages are not published", () => {
  assert.equal(readFileSync(join(out, "admin-login.html"), "utf8"), readFileSync(new URL("../public/admin-login.html", import.meta.url), "utf8"));
  assert.ok(!has("backend") && !has("node_modules") && !has("test"));
});

test("the workflow publishes again after GitHub's own Pages deploy, so ours is the one left live", () => {
  const wf = readFileSync(new URL("../.github/workflows/jekyll-gh-pages.yml", import.meta.url), "utf8");
  assert.match(wf, /workflow_run:\s*\n\s*workflows: \["pages build and deployment"\]/);
  assert.match(wf, /node scripts\/assemble-site\.mjs/);
});

test.after(() => rmSync(out, { recursive: true, force: true }));
