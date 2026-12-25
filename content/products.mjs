/* Marketing copy for each product page. The product list, prices and
   `launched` flags come from public/js/products-catalog.js; this file only
   adds words. Launched products get a full indexable page; the rest get a
   clearly labelled "coming soon" page that is noindex and left out of the
   sitemap until the product ships and its flag is flipped.

   Rule for the copy of a launched product: say only what the shipped
   application does. Rule for the others: say "planned", never "included". */

export const SECTORS = [
  { id: "food", name: "Food and hospitality", blurb: "Run a restaurant, a cafe or a hotel property.", products: ["restaurant", "hotel"] },
  { id: "health", name: "Healthcare", blurb: "Clinical, diagnostic and pharmacy operations.", products: ["hospital", "laboratory", "pharmacy"] },
  { id: "education", name: "Education", blurb: "Schools and colleges.", products: ["school"] },
  { id: "retail", name: "Retail and services", blurb: "Shops, studios and salons.", products: ["retail", "photography", "salon"] },
  { id: "fitness", name: "Fitness", blurb: "Gyms and fitness centres.", products: ["gym"] }
];

export const COPY = {
  restaurant: {
    short: "QR menu, table ordering, kitchen display, billing and inventory for restaurants, cafes and cloud kitchens.",
    audience: "Restaurants, cafes, dhabas, food courts, bakeries and cloud kitchens",
    features: [
      "QR menu and table ordering from the guest's own phone, with no app to install",
      "Live order screen and kitchen display for the kitchen",
      "Table management with open bills and order tracking",
      "Billing for table, token and counter service, with discounts and tax",
      "Cash, UPI, card and online payment records",
      "Inventory with supplier-bill scanning",
      "Staff accounts, roles, attendance and payroll",
      "Daily sales, item-wise and payment-mode reports",
      "Installed Windows, macOS, Linux and Android apps that keep billing offline"
    ],
    title: "Restaurant Management Software India – ₹499/mo | Scan2Plate",
    description: "Run your restaurant from one account: QR ordering, billing, kitchen display and inventory. ₹499 a month per restaurant, each outlet subscribed on its own.",
    h1: "Restaurant management software for Indian restaurants",
    lede: "The restaurant application is the product Scan2Plate started with, and it is live. Guests scan a table QR and order from their phone, the kitchen sees the ticket at once, and the bill is ready when they ask for it.",
    sections: [
      ["How a service runs", "A guest scans the QR on the table, browses your menu and places the order without installing anything. The order appears on the live order screen and the kitchen display. Staff add items, move the order through preparing and ready, then close the bill with the payment method the guest used. The same flow works for token and counter service when there are no tables."],
      ["One account, several outlets", "If you run two restaurants, each is its own business inside your account with its own menu, tables, staff, numbering and subscription. Nothing is shared between them unless you set it up that way, and a manager at one outlet cannot see the other. Each costs ₹499 a month."],
      ["Where to read more", "The detailed pages cover each part of the product: <a href=\"/restaurant-billing-software\">billing</a>, <a href=\"/restaurant-pos\">POS</a>, <a href=\"/restaurant-qr-ordering\">QR ordering</a>, <a href=\"/kitchen-display-system\">kitchen display</a>, <a href=\"/restaurant-inventory\">inventory</a> and <a href=\"/restaurant-analytics\">analytics</a>."]
    ],
    faqs: [
      ["Do my guests need to install an app?", "No. Guests scan the QR code and order from the browser on their phone."],
      ["If I own two restaurants, do I pay once?", "No. Each restaurant is a separate business application with its own ₹499 monthly subscription (inclusive of GST)."],
      ["Can I keep billing when the internet is down?", "Yes, with the installed desktop or Android app, which keeps billing offline and syncs when the connection returns. QR ordering from guests needs the internet."]
    ]
  },
  hotel: {
    short: "Rooms, reservations, check-in and check-out, guest folios, housekeeping and night audit for hotels and guest houses.",
    audience: "Hotels, guest houses, lodges and small resorts",
    features: [
      "Room types, rooms and rate plans",
      "Reservations and a booking calendar that blocks double bookings",
      "Check-in and check-out with guest records",
      "Guest ID documents stored apart from the guest record, visible to the owner only",
      "Guest folios for room charges, food, services and payments",
      "Invoices that cannot be edited after check-out",
      "Housekeeping board, maintenance requests, lost and found, linen and minibar",
      "Cashier shifts and a night audit that closes each business day",
      "Restaurant orders from the in-house kitchen can be charged to a room"
    ],
    title: "Hotel Management Software India – ₹499/mo | Scan2Plate",
    description: "Hotel software with rooms, reservations, check-in, guest folios, housekeeping and night audit. ₹499 a month per property, separate from your restaurant plan.",
    h1: "Hotel management software for hotels and guest houses",
    lede: "The hotel application covers the front desk, housekeeping and the books for one property. It is built on the same platform as the restaurant software, so a hotel with its own kitchen can bill food to a room.",
    sections: [
      ["What the front desk gets", "Reception sees room availability on a booking calendar, takes a reservation, checks the guest in and opens a folio. Charges land on the folio as they happen: the room tariff, food from the kitchen, extra services. At check-out the folio becomes an invoice. Because each room-night is booked as a single record, two receptionists cannot sell the same room for the same night."],
      ["Privacy for guest documents", "Passport numbers and ID scans are kept in a separate record that only the owner account can read. A housekeeper or a receptionist sees the guest's name and phone, not their identity documents."],
      ["Separate from the restaurant plan", "A hotel is its own business application at ₹499 a month. If the property also runs a stand-alone restaurant, that restaurant is a second business with its own subscription."]
    ],
    faqs: [
      ["Can the hotel kitchen bill to a room?", "Yes. Orders taken in the property's restaurant can be posted to the guest's room folio."],
      ["Who can see guest ID documents?", "Only the owner account. Reception and housekeeping staff cannot read them."],
      ["Does it connect to RFID door locks?", "Not yet. Door-lock integration is on the roadmap and will be listed only after it has been tested with specific lock models."]
    ]
  },
  hospital: {
    short: "Front office for clinics and hospitals: patient registration, doctors, daily OPD token queue and consultation fee receipts.",
    audience: "Clinics, nursing homes and hospitals",
    features: ["Patient registration with a unique patient number", "Doctor list with consultation fees and daily token limits", "OPD token queue per doctor and day", "Consultation fee receipts with GST where applicable", "Concessions and voids by managers only, with a reason", "Patient details visible only through role-limited, logged access", "Consent recorded at registration; export and erase on request", "Front office only: no medical records, prescriptions, wards or inpatient care"]
  },
  laboratory: {
    short: "Run a diagnostic lab: patient registration, your own test catalogue, samples, result entry, verified reports with a QR check, and billing.",
    audience: "Pathology and diagnostic laboratories and collection centres",
    features: ["Patient registration with a unique lab number and recorded consent", "Your own test catalogue, imported from your file or typed in, with units and reference ranges that you enter and approve", "Test packages and profiles, ordered and billed as one item", "Orders with a daily running sample number, and sample collection and receiving", "Result entry with abnormal flags against your ranges, then verification and approval by authorised staff", "A4 reports with your lab name, logo and signatories, a report number, revision history and print or save as PDF", "A QR code on each report that shows only whether it is genuine and current, never patient details", "Billing with part payments, dues, refunds with a reason, and a daily collection report", "Lab roles (front desk, technician, pathologist, lab manager) so each person sees only what their work needs", "Patient records are private to your laboratory and are not visible to SCAN2PLATE administrators", "Not included: analyzer (machine) import, a patient portal, and clinical reference ranges (you supply and approve your own)"],
    title: "Laboratory Software India – ₹499/mo | Scan2Plate",
    description: "Lab software for registration, your own test catalogue, samples, results, QR-checked reports and billing. ₹499 a month per laboratory, subscribed separately.",
    h1: "Laboratory software for diagnostic labs and collection centres",
    lede: "The laboratory application covers the front desk, the bench and the report for one lab. Your tests, units and reference ranges are yours: you import or type them, and your own authorised staff approve every result.",
    sections: [
      ["From registration to a signed report", "Reception registers the patient with consent and creates an order from your catalogue or a package. Samples are collected and received against a daily running number, a technician enters results, a verifier and an approver sign them off, and the lab issues an A4 report with its own name, logo and signatories. Reprints and revisions keep a history, and an older report shows as superseded."],
      ["A QR code that proves a report is genuine", "Each report carries a QR code. Scanning it shows only the laboratory name, report number, revision, issue date and whether the report is current. It never shows the patient's name or any result, so a printed report can be checked without exposing anything."],
      ["Private to your laboratory", "Patient records are stored where no browser can read them, and only people added to your laboratory can reach them through the app. SCAN2PLATE administrators see whether your subscription is active and usage counts, not patients, orders or reports."],
      ["Roles for a real lab floor", "Give each person a laboratory role: front desk, technician, pathologist or lab manager. Entering results, verifying and approving are separate permissions, and refunds and voids need a reason and are logged."],
      ["Separate subscription", "A laboratory is its own business application at ₹499 a month, with a trial and annual options set up in your account. A seven-day grace period follows the end of a plan, and after that you can still open and export your records and reports."]
    ],
    faqs: [
      ["Does it supply reference ranges or test rates?", "No. You enter and approve your own catalogue, units and ranges, or import them from your own file. The software flags values against the ranges you set and does not make clinical decisions."],
      ["Can it connect to analyzers or lab machines?", "Not yet. Results are entered by your staff. Analyzer integration is not available and will be listed only once it works and has been tested."],
      ["Can patients log in to see their reports?", "Not yet. There is no patient portal. You print or save the report as a PDF and hand it over, and anyone can check it is genuine by scanning its QR code."],
      ["Who can see patient records?", "Only staff you add to your laboratory, according to their role. SCAN2PLATE administrators cannot open patients, orders, results or reports."]
    ]
  },
  pharmacy: {
    short: "Medicine catalogue, batch and expiry tracking, barcode billing with GST invoices, and stock alerts for pharmacies.",
    audience: "Medical stores and pharmacy chains",
    features: ["Medicine catalogue with generic name, schedule, HSN, GST and barcode", "Stock received in batches with expiry dates; expired stock is never sold", "Earliest-expiry-first billing with barcode or name search", "Sequential GST invoices showing batch and expiry on each line", "Voids by managers only, with a reason, restoring the same batches", "Alerts for expired, soon-to-expire and low stock", "Daily sales, GST, credit due and estimated profit", "Not included yet: sales returns, supplier payments, label printing, multi-branch stock, offline billing"]
  },
  school: {
    short: "Student admissions, daily attendance, fee items and collection with receipts for schools and coaching institutes.",
    audience: "Schools, colleges and coaching institutes",
    features: ["Classes and sections", "Student registration with a unique admission number and guardian contact", "Daily attendance per class (present, absent, late)", "Fee items raised per class, with per-student concessions", "Fee collection with gap-free receipts and part payments", "Waivers and receipt voids by managers only, with a reason", "Fees-due list with overdue filter", "Not included yet: exams and report cards, timetables, parent logins, reminders, transport, payroll"]
  },
  retail: {
    short: "Product catalogue with size and colour variants, barcode billing with GST invoices, stock, returns and low-stock alerts for shops.",
    audience: "Clothing stores and general retail shops",
    features: ["Products with size and colour variants, each with its own SKU and barcode", "Stock received from suppliers, with audited corrections", "Billing by name, SKU or barcode with GST invoices", "Partial returns within 30 days with credit notes, and optional restock", "Voids by managers only, with a reason", "Low-stock list", "Daily sales, refunds, GST, credit due and estimated profit", "Not included yet: exchanges, loyalty, purchase returns, label printing, multi-branch stock, offline billing"]
  },
  photography: {
    short: "Bookings, packages, photographer scheduling without double booking, payments and GST invoices for studios.",
    audience: "Photography and wedding studios",
    features: ["Wedding and event packages with GST", "Bookings from enquiry to confirmed, shot and delivered", "Photographers reserved per date, so no double booking", "Advance and balance payments with receipts", "Reschedule and cancel, with the refund due recorded", "GST invoice issued once per booking", "Upcoming shoots and payment totals", "Not included yet: online galleries, client portal, contracts, album orders, expenses, reminders"]
  },
  salon: {
    short: "Appointments without double booking, services, stylists, billing with GST invoices and stylist commission for salons.",
    audience: "Salons and beauty parlours",
    features: ["Service catalogue with duration and GST-inclusive price", "Stylists with a commission percentage", "Appointment booking that never double-books a stylist", "Move, cancel and no-show handling", "Checkout from an appointment or a walk-in, with GST invoices", "Commission recorded per bill line", "Voids by managers only, with a reason", "Not included yet: membership packages, customer rewards, reminders, online booking, multi-branch"]
  },
  gym: {
    short: "Membership plans, sales and renewals with GST invoices, a check-in desk with expiry checks, and freezes for gyms.",
    audience: "Gyms and fitness centres",
    features: ["Member registration with a unique member code", "Membership plans; renewals never lose days", "Check-in by member code or phone, refused with the reason when expired or frozen", "One check-in per member per day", "Freeze memberships for 1 to 90 days, by managers only", "Sequential GST invoices and voids with a reason", "Members expiring or expired at a glance", "Not included yet: card, QR or biometric entry hardware, trainers, workout plans, reminders, part payments"]
  }
};
