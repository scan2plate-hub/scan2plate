import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
const js = read("../public/js/super-admin-dashboard.js"), html = read("../public/super-admin-dashboard.html"), server = read("../backend/server.js");

test("the legacy Super Admin dashboard prices from the real charge, not invented tier prices", () => {
  const charged = Number(/"scan2plate-complete":\s*\{\s*monthlyAmountPaise:\s*(\d+)/.exec(server)[1]) / 100;
  assert.equal(charged, 499);
  assert.equal(Number(/PLATFORM_MONTHLY_PRICE\s*=\s*(\d+)/.exec(js)[1]), charged, "the dashboard fallback equals what the backend charges");
});

test("the three browser-local Basic/Advance/Enterprise price fields are gone", () => {
  for (const id of ["basicPrice", "advancePrice", "enterprisePrice"]) {
    assert.ok(!js.includes(id), `${id} still in the script`);
    assert.ok(!html.includes(`id="${id}"`), `${id} still in the page`);
  }
  assert.ok(!/planPrices/.test(js));
  assert.match(html, /₹499 per business per month, inclusive of GST/);
});

test("revenue counts only paying businesses: not trials, not staging", () => {
  assert.match(js, /isPaying = r => String\(r\.subscriptionStatus[^;]*"active" && !r\.staging && r\.billingState !== "staging"/);
});
