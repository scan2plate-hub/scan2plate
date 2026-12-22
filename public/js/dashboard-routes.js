// Where a business's dashboard lives, by business type. Mirrors the routes
// login.js uses so the owner portal lands on exactly the same screens.
const ROUTES = {
  restaurant: "./admin-dashboard.html",
  cafe: "./cafe-token-panel.html",
  street_vendor: "./vendor-panel.html",
  hotel: "./hotel-room-panel.html",
  pharmacy: "./pharmacy.html",
  retail: "./retail.html",
  gym: "./gym.html",
  school: "./school.html",
  photography: "./photography.html",
  hospital: "./hospital.html",
  laboratory: "./lab.html",
  cloud_kitchen: "./cloud-kitchen-panel.html",
  food_court: "./food-court-panel.html",
  bakery: "./cafe-token-panel.html",
  sweet_shop: "./cafe-token-panel.html",
  dhaba: "./cafe-token-panel.html",
  fast_food: "./cafe-token-panel.html",
  juice_shop: "./cafe-token-panel.html",
  tea_stall: "./cafe-token-panel.html"
};

export function dashboardRouteFor(businessType, productId = "") {
  // Older salon records keep their existing dashboard; only the Salon application opens salon.html.
  if (String(businessType || "").toLowerCase() === "salon" && productId === "salon") return "./salon.html";
  const type = String(businessType || "restaurant").trim().toLowerCase().replace(/\s+/g, "_");
  return ROUTES[type] || ROUTES.restaurant;
}
