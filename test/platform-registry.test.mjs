import test from "node:test";
import assert from "node:assert/strict";
import { PRODUCTS, getProduct, isLaunched, productForBusinessType, MONTHLY_PRICE_PAISE } from "../public/js/products-catalog.js";
import { can, normalizeRole, ROLES, ASSIGNABLE_ROLES } from "../public/js/rbac.js";
import { dashboardRouteFor } from "../public/js/dashboard-routes.js";
import { normalizeBusinessType, supportsModule } from "../public/js/business-types.js";

test("every product costs ₹499 a month, and each business is its own subscription", () => {
  assert.equal(MONTHLY_PRICE_PAISE, 49900);
  assert.ok(PRODUCTS.length >= 10);
  PRODUCTS.forEach(p => assert.equal(p.monthlyPricePaise, 49900, p.id));
  assert.equal(new Set(PRODUCTS.map(p => p.id)).size, PRODUCTS.length, "ids are unique");
});

test("only products with a working application are launched, and they map to a real business type", () => {
  const launched = PRODUCTS.filter(p => p.launched).map(p => p.id).sort();
  assert.deepEqual(launched, ["hotel", "laboratory", "restaurant"]);
  for (const product of PRODUCTS) {
    assert.equal(isLaunched(product.id), product.launched, product.id);
    if (product.launched) assert.equal(normalizeBusinessType(product.businessType), product.businessType, `${product.id} maps to a registered type`);
    // A product whose application is built but not yet cleared for sale may already map to its type.
    else if (product.businessType !== null) assert.equal(normalizeBusinessType(product.businessType), product.businessType, `${product.id} maps to a registered type`);
  }
  assert.equal(supportsModule("hotel", "frontDesk"), true);
  assert.equal(isLaunched("pharmacy"), false);
  assert.equal(isLaunched("unknown"), false);
  assert.equal(getProduct(" Hotel ").id, "hotel");
});

test("existing business types resolve to a product", () => {
  assert.equal(productForBusinessType("Cafe"), "restaurant");
  assert.equal(productForBusinessType("street vendor"), "restaurant");
  assert.equal(productForBusinessType(undefined), "restaurant");
  assert.equal(productForBusinessType("Hotel"), "hotel");
});

test("roles: only the owner manages the subscription; admins manage people; staff only view", () => {
  assert.equal(can("owner", "subscription.manage"), true);
  assert.equal(can("admin", "subscription.manage"), false);
  assert.equal(can("admin", "members.manage"), true);
  assert.equal(can("manager", "members.manage"), false);
  for (const role of ["cashier", "kitchen", "waiter", "staff"]) {
    assert.equal(can(role, "business.view"), true);
    assert.equal(can(role, "branches.manage"), false);
  }
  assert.equal(can("nonsense", "business.manage"), false, "unknown roles get the weakest role");
  assert.equal(normalizeRole("Administrator"), "admin");
  assert.equal(ASSIGNABLE_ROLES.includes("owner"), false);
  assert.ok(ROLES.includes("owner"));
});

test("dashboard routes match login.js and fall back to the restaurant dashboard", () => {
  assert.equal(dashboardRouteFor("hotel"), "./hotel-room-panel.html");
  assert.equal(dashboardRouteFor("Street Vendor"), "./vendor-panel.html");
  assert.equal(dashboardRouteFor("restaurant"), "./admin-dashboard.html");
  assert.equal(dashboardRouteFor("something-new"), "./admin-dashboard.html");
});
