/* Copy for the home page (public/index.html), built by scripts/build-home.mjs.
   Product names, prices and availability come from the product catalogue, never from here.
   Only describe what the application does today. Nothing here invents customers, ratings,
   testimonials, statistics or dates. */

// Four things each application really does, in plain words (checked against docs/<PRODUCT>.md).
export const BULLETS = {
  restaurant: ["POS and GST billing", "QR menu and table ordering", "Kitchen display and KOT", "Inventory and sales reports"],
  hotel: ["Room booking and reservations", "Check-in and check-out", "Guest records and room billing", "Housekeeping board"],
  hospital: ["Patient registration", "Doctors and OPD token queue", "Consultation fee receipts", "Role-limited, logged patient access"],
  laboratory: ["Patient registration", "Your own test catalogue", "Result entry, verification and approval", "Reports with a QR check, and billing"],
  pharmacy: ["Medicine catalogue with barcodes", "Barcode billing with GST invoices", "Batch and expiry tracking", "Stock receiving and alerts"],
  school: ["Student admissions", "Daily attendance", "Fee collection with receipts", "Fees-due list"],
  retail: ["POS and GST invoices", "Barcode billing", "Size and colour variants", "Stock, returns and credit notes"],
  photography: ["Bookings and packages", "Photographer scheduling", "Advance and balance payments", "GST invoices"],
  salon: ["Appointment scheduling", "Stylists and commission", "Service billing with GST", "Walk-in checkout"],
  gym: ["Membership plans and renewals", "Check-in desk", "Freeze and expiry tracking", "GST invoices"]
};

export const GROUPS = [
  { name: "Food and hospitality", ids: ["restaurant", "hotel"] },
  { name: "Healthcare", ids: ["hospital", "laboratory", "pharmacy"] },
  { name: "Education", ids: ["school"] },
  { name: "Retail and services", ids: ["retail", "photography", "salon", "gym"] }
];

// Each industry's own story, so the tabs do not repeat one generic list.
export const SOLUTIONS = {
  restaurant: ["Billing, QR ordering, KOT and kitchen operations", "Guests scan the table QR and order from their phone. The kitchen sees the order at once, the counter prints the bill, and the owner reads the day's sales. Delivery and takeaway ordering is available for restaurants that switch it on."],
  hotel: ["Rooms, bookings, check-in, check-out and guest billing", "Reception handles reservations, check-in and check-out, and bills the stay. Housekeeping has its own board so cleaned rooms go back on sale."],
  hospital: ["Patient registration, OPD queue and consultation receipts", "The front desk registers patients, issues a numbered token per doctor per day, and collects the consultation fee. It is a front-office tool: it stores no medical records, and patient details are available only through logged, role-limited access."],
  laboratory: ["Patient registration, tests, results, reports and billing", "Register the patient, choose tests from your own catalogue, collect samples, enter and approve results, and issue a signed report with a QR check. You enter and approve your own reference ranges; there is no analyzer import or patient portal."],
  pharmacy: ["Medicine stock, barcode billing and expiry control", "Receive stock in batches with expiry dates, scan the barcode to bill, and sell the earliest expiry first. Expired stock can never be sold, and low or expiring stock is flagged."],
  retail: ["Products with variants, barcodes, stock and billing", "Give each size and colour its own SKU and stock. Bill by scanning, take partial returns with credit notes, and watch low-stock items."],
  school: ["Admissions, attendance and fee collection", "Admit students into classes, mark attendance each day, raise fees per class with concessions, and collect them with numbered receipts. See who still owes."],
  photography: ["Bookings, packages and photographer scheduling", "Quote from your packages, confirm with an advance, and reserve each photographer for the date so nobody is double-booked. Track payments to the final balance."],
  salon: ["Appointments, stylists and checkout", "Book each stylist without clashes, check out from the appointment or a walk-in, and record each stylist's commission on the bill."],
  gym: ["Memberships, renewals and the check-in desk", "Sell plans, renew without losing days, and check members in by code or phone. Expired or frozen members are refused with the reason."]
};

export const PLATFORM = [
  ["layers", "Central business list", "My Businesses shows every business you own in one place. Combined revenue reports across businesses are on the roadmap.", "Available"],
  ["lock", "Secure owner login", "One owner account signs in to all of your businesses.", "Available"],
  ["layers", "Multiple business management", "Add a business whenever you need one. Each has its own data and its own subscription.", "Available"],
  ["users", "Staff and role-based access", "Give each person a role per business: owner, admin, manager, cashier or staff.", "Available"],
  ["receipt", "Billing and GST invoicing", "Each application bills with GST where it applies.", "Per application"],
  ["chart", "Reports", "Daily sales, dues and stock reports inside each application.", "Per application"],
  ["card", "Subscription management", "Renew each business subscription and see its plan and renewal date.", "Available"],
  ["cloud", "Cloud data", "Data is stored in the cloud and shared between your devices and staff.", "Available"],
  ["printer", "Hardware and printers", "Receipt printing from a counter PC through SCAN2PLATE Bridge is in development.", "In development"],
  ["phone", "Mobile-friendly access", "The web apps work on phones and tablets. An Android billing app is available for restaurants.", "Available"],
  ["contact", "Customer records", "Customer and patient records, where an application needs them.", "Per application"],
  ["shield", "Data separation and security", "Business data is kept separate, with role-based rules. Scheduled backups are on the roadmap.", "Available"]
];

export const HARDWARE = [
  ["printer", "Thermal receipt printers", "SCAN2PLATE Bridge, a small program on a counter PC, is being built to print bills and KOT. It has not been tested on real printers yet.", "In development"],
  ["scan", "Barcode and QR scanners", "Billing screens accept a scanned or typed barcode. Which scanners work depends on how they connect to your device.", "Model dependent"],
  ["desktop", "Desktop billing", "A Windows desktop billing app is available for restaurants.", "Available"],
  ["printer", "Barcode label printers", "Label printing is not built yet.", "Planned"],
  ["fingerprint", "Biometric attendance", "Not built yet. Gym and school attendance are manual today.", "Planned"],
  ["rfid", "RFID devices", "Not built yet.", "Planned"],
  ["drawer", "Cash drawers", "Drawers wired to a receipt printer may open with it. Not tested by us.", "Not verified"]
];

export const WHY = [
  ["One platform for many business types", "Run a restaurant, a hotel and a clinic from one login instead of three separate tools."],
  ["Industry-specific software", "Each application has its own screens and rules for its industry, not a restaurant tool renamed."],
  ["Simple subscription", "₹499 per business application per month, inclusive of GST. You pay only for the applications you use."],
  ["Central business management", "One owner account, a separate subscription and separate data for each business."],
  ["Local business support", "A company registered in Bihar, India, reachable by phone and email."],
  ["A growing ecosystem", "Restaurant, Hotel and Laboratory are open today. The other applications are being built and tested before they open."],
  ["Web and device roadmap", "Web apps and an Android and Windows billing app today, with printer and device support in development."]
];

export const FAQ = [
  ["What is Scan2Plate?", "Scan2Plate is business software from SCAN2PLATE PRIVATE LIMITED. One owner account can run several businesses, each with its own industry application, its own data and its own subscription."],
  ["Which business categories are supported?", "Restaurants and hotels are available now. Applications for hospitals, laboratories, pharmacies, schools and colleges, retail and clothing stores, photography studios, salons and gyms are in development and marked Coming soon."],
  ["Can one owner manage multiple businesses?", "Yes. You sign in once and see all of your businesses on the My Businesses page. Each business has its own staff roles and data."],
  ["Does each business need a separate subscription?", "Yes. Every business application has its own subscription at ₹499 per month. One subscription never covers several businesses."],
  ["What is the starting price?", "₹499 per month per business application, inclusive of GST. Three businesses on three applications come to ₹1,497 a month."],
  ["Are the Restaurant, Hotel and Laboratory applications available?", "Yes. You can start the Restaurant, Hotel or Laboratory application today. The other applications are not open for sign-up yet."],
  ["When will the other applications launch?", "We have not set dates. An application opens only after it has been tested on live infrastructure. Request a demo and tell us which one you need, and we will contact you when it is ready."],
  ["Can I use Scan2Plate on mobile?", "Yes. The web applications work in a phone or tablet browser. There is also an Android billing app for restaurants."],
  ["Does Scan2Plate support printers and barcode scanners?", "Billing screens accept scanned or typed barcodes, depending on how your scanner connects. Printing from a counter PC through SCAN2PLATE Bridge is in development and has not been tested on real printers. Support depends on the device model and how it connects."],
  ["How can I request a demo?", "Fill in the demo form on this page, call +91 9142579601, or email info@scan2plate.com."]
];

/* ---- premium landing (scripts/build-home.mjs) ---- */
export const ROTATE = ["Manage Smarter.", "Operate Faster.", "Grow Bigger."];

// The six products in the interactive showcase. Text comes from SOLUTIONS/BULLETS above.
export const SHOWCASE = ["restaurant", "hotel", "hospital", "laboratory", "pharmacy", "retail"];

export const HOW = [
  ["Choose your business", "Pick the application built for your industry. Restaurant, Hotel and Laboratory are open today; the rest are on the way."],
  ["Manage your operations", "Handle billing, stock, customers and daily workflows in one place, with roles for your staff."],
  ["Grow with confidence", "Open your business from one owner account and keep an eye on how each one is doing."]
];

// Only things the applications do today. "Where the application has it" is stated, not implied.
export const FEATURES = [
  ["receipt", "Smart billing", "Fast counter billing with tables, items, discounts and receipts, in the applications that bill at a counter."],
  ["card", "GST invoicing", "GST-aware bills and invoices in the billing applications. Your own subscription is billed with GST tax invoices."],
  ["layers", "Inventory management", "Stock, batches and low-stock alerts where the application tracks stock, such as Restaurant, Pharmacy and Retail."],
  ["contact", "Customer management", "Customer, guest and patient records, kept only in the applications that need them."],
  ["users", "Staff and role management", "Owner, admin, manager, cashier and staff roles, set separately for each business."],
  ["chart", "Sales reports", "Daily sales, dues and stock reports inside each application. Combined multi-business reports are in development."],
  ["cloud", "Cloud-based access", "Your data is stored in the cloud and available to you and your staff from any device with a browser."],
  ["lock", "Subscription management", "Each business has its own subscription, plan and renewal date, shown in My Businesses."]
];

export const WHY_SIMPLE = [
  ["Easy-to-use applications", "Clear screens for the daily jobs of each industry, not a maze of settings."],
  ["Industry-specific workflows", "Tables and KOT for restaurants, rooms for hotels, tokens for clinics, batches for pharmacies."],
  ["One owner account", "Sign in once to reach every business you own."],
  ["Separate business data", "Each business keeps its own records, staff and subscription."],
  ["Flexible subscriptions", "Pay ₹499 a month, inclusive of GST, only for the applications you use."],
  ["Mobile-friendly access", "Web applications that work on phones and tablets, plus an Android billing app for restaurants."]
];
