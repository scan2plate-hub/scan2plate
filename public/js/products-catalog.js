/* =========================================================
   PRODUCT CATALOGUE

   The list of business applications SCAN2PLATE sells. One entry per
   product; each business an owner creates is an instance of one product
   and carries its own subscription (₹499/month per business application,
   never one price for unlimited businesses).

   `launched` is the only thing that lets an owner create a business of
   that product. A product stays `launched: false` until its application
   is built AND tested, and the website must not present it as available
   until then. Flipping the flag is the launch decision.

   `businessType` is the id in business-types.js that the product runs
   as today. A product with no working application has `businessType:
   null`: creating a business of it is refused rather than silently
   producing a restaurant dashboard under another name.

   Shared by the browser and the backend (plain ES module, no imports).
========================================================= */

export const MONTHLY_PRICE_PAISE = 49900;

export const PRODUCTS = [
  { id: "restaurant",  name: "Restaurant Management",       businessType: "restaurant", launched: true,  icon: "fa-utensils" },
  { id: "hotel",       name: "Hotel Management",            businessType: "hotel",      launched: true,  icon: "fa-hotel" },
  { id: "hospital",    name: "Hospital Management",         businessType: "hospital", launched: false, icon: "fa-hospital" },
  { id: "laboratory",  name: "Laboratory / Diagnostics",    businessType: "laboratory", launched: false, icon: "fa-flask" },
  { id: "pharmacy",    name: "Pharmacy Management",         businessType: "pharmacy", launched: false, icon: "fa-pills" },
  { id: "school",      name: "School / College Management", businessType: "school", launched: false, icon: "fa-school" },
  { id: "retail",      name: "Retail / Clothing Store",     businessType: "retail", launched: false, icon: "fa-shirt" },
  { id: "photography", name: "Photography / Wedding Studio", businessType: "photography", launched: false, icon: "fa-camera" },
  { id: "salon",       name: "Salon / Beauty Parlour",      businessType: "salon", launched: false, icon: "fa-scissors" },
  { id: "gym",         name: "Gym / Fitness Centre",        businessType: "gym", launched: false, icon: "fa-dumbbell" }
].map(product => ({ ...product, monthlyPricePaise: MONTHLY_PRICE_PAISE }));

const BY_ID = new Map(PRODUCTS.map(product => [product.id, product]));

export function getProduct(id) {
  return BY_ID.get(String(id || "").trim().toLowerCase()) || null;
}

export function isLaunched(id) {
  const product = getProduct(id);
  return Boolean(product && product.launched && product.businessType);
}

// Existing businesses predate products. Hotels are the hotel product,
// every food-service type is the restaurant product.
export function productForBusinessType(businessType) {
  const type = String(businessType || "restaurant").trim().toLowerCase().replace(/\s+/g, "_");
  return type === "hotel" ? "hotel" : "restaurant";
}
