/* =========================================================
   THE PRODUCT CATALOGUE, FOR THE PUBLIC WEBSITE

   One record per application. scripts/build-site.mjs turns these
   into the product pages, the cards and the homepage street.

   status decides what a page may say, so it must be true:
     available    can be bought and used today
     early        built, being introduced one customer at a time
     development  not on sale. Lists what is planned, never as done.

   To add a category from the "also planned" list, add a record here
   and run `npm run build:site`. Nothing else needs to change.
========================================================= */
export const COMPANY = {
  name: "SCAN2PLATE PRIVATE LIMITED",
  gstin: "10ABVCS4198Q1ZC",
  pan: "ABVCS4198Q",
  cin: "U62091BR2026PTC088933",
  tan: "PTNS23233A",
  address: "C/o Narayan Sahani, Ward No. 6, Near Durga Mandir, Darbhanga, Bihar – 846004, India",
  email: "info@scan2plate.com",
  phone: "+91 9142579601"
};

export const PRICE = 499;

export const STATUS = {
  available: { label: "Available now", short: "Open" },
  early: { label: "Early access", short: "Early access" },
  development: { label: "In development", short: "Coming" }
};

export const PRODUCTS = [
  {
    slug: "restaurant", sign: "Restaurant", name: "Restaurant management software", status: "available",
    title: "Restaurant Management Software with QR Ordering | Scan2Plate",
    meta: "Take QR table orders, print kitchen tickets, bill with GST and check the day's sales. Scan2Plate for restaurants is ₹499 a month, per restaurant, all included.",
    lead: "Guests order from the table by scanning a QR code. The kitchen sees it at once, and the bill is ready when they are.",
    short: "QR table ordering, kitchen display, GST billing, stock, staff and daily reports.",
    groups: [
      ["At the table", ["QR menu that opens without an app", "Orders tied to the right table", "Guests add more items to the same bill", "Live order status on the guest's phone"]],
      ["In the kitchen", ["New, preparing and ready columns", "Sound alert for new orders", "Kitchen tickets on a thermal printer", "Added items marked separately"]],
      ["At the counter", ["Quick billing for walk-in customers", "GST, discounts and daily bill numbers", "Cash, UPI and card payment records", "Offline billing apps for Windows and Android"]],
      ["For the owner", ["Daily sales and payment reports", "Stock built from supplier bills", "Staff logins with separate permissions", "Attendance and payroll"]]
    ],
    faqs: [
      ["Do guests need to install an app?", "No. The QR code opens your menu in the phone's own browser, and the guest orders with a name and phone number."],
      ["Does billing work when the internet drops?", "Yes, with the Windows or Android billing app. It keeps billing offline and sends the bills to your account when the connection returns. QR ordering needs the internet."],
      ["Which printers can I use?", "Bills and kitchen tickets print through any printer installed on your device, including common 58 mm and 80 mm thermal printers. Tell us your model and we will check it with you before you pay."],
      ["What is not included?", "Payment gateway charges, hardware, GST return filing and direct links to food delivery apps are not part of the monthly price."]
    ]
  },
  {
    slug: "hotel", sign: "Hotel", name: "Hotel management software", status: "early",
    title: "Hotel Management Software: Front Desk, Billing | Scan2Plate",
    meta: "Reservations, check-in, room status, housekeeping, guest bills and night audit in one front desk. Scan2Plate for hotels is in early access at ₹499 a month.",
    lead: "Know which rooms are free, who arrives today and what each guest owes, all from one front desk screen.",
    short: "Reservations, check-in, room status, housekeeping, guest bills and night audit.",
    groups: [
      ["Front desk", ["Room availability and booking calendar", "Reservations and walk-ins", "Check-in and check-out", "Arrivals and departures for the day"]],
      ["Rooms", ["Room types and tariffs", "Clean, dirty and out-of-order status", "Housekeeping board for staff", "Holds that prevent double booking"]],
      ["Billing", ["One running bill for each stay", "Restaurant charges added to the room", "Part payments and balances", "Cashier shifts"]],
      ["Management", ["Occupancy and average room rate", "Night audit to close the day", "Guest history", "Separate access for each role"]]
    ],
    planned: ["RFID room locks, once a specific model is tested", "Guest ID document storage", "Online booking page"],
    faqs: [
      ["What does early access mean?", "The software is built and tested, and we are introducing it to hotels one at a time. We set it up with you and stay close during the first weeks."],
      ["Can it work with my restaurant?", "Yes. Restaurant orders can be added to a guest's room bill when both are set up on Scan2Plate. Each application has its own ₹499 monthly subscription."],
      ["Does it open RFID door locks?", "Not yet. Locks differ by maker, so we will list a model only after testing it. Tell us which lock you use."],
      ["Can I try it before paying?", "Yes. Contact us for a walkthrough using your own room types and tariffs."]
    ]
  },
  {
    slug: "hospital", sign: "Hospital", name: "Hospital management software", status: "development",
    title: "Hospital Management Software for OPD and IPD | Scan2Plate",
    meta: "Scan2Plate is building hospital software for registration, OPD and IPD, beds, prescriptions, nursing and billing. See what is planned and help us shape it.",
    lead: "One patient record that follows the person from registration to discharge, with each department seeing only what it needs.",
    short: "Registration, OPD and IPD, beds, prescriptions, nursing and billing.",
    groups: [
      ["Patients", ["Registration and history", "Doctor appointments", "Prescriptions", "Discharge summaries"]],
      ["Wards", ["Ward and bed allocation", "Nursing dashboard", "IPD admission and transfer"]],
      ["Departments", ["Pharmacy and laboratory links", "Billing and payments", "Medical reports", "Access limited by role"]]
    ],
    faqs: [
      ["Can I buy the hospital software today?", "No. It is in development and we will not sell it until it has been tested with real hospital work."],
      ["How will patient records be protected?", "Access will be limited by role and recorded, so reception, nursing and doctors each see only what their work needs."],
      ["Can my hospital take part in testing?", "Yes. Tell us your bed count and departments, and we will contact you when testing begins."]
    ]
  },
  {
    slug: "laboratory", sign: "Laboratory", name: "Laboratory management software", status: "development",
    title: "Laboratory Management Software for Diagnostics | Scan2Plate",
    meta: "Scan2Plate is building lab software for sample tracking, result entry, reference ranges, pathologist approval and shared reports. See what is planned first.",
    lead: "Follow each sample from collection to a signed report, with abnormal values flagged on the way.",
    short: "Sample tracking, result entry, reference ranges, approvals and report sharing.",
    groups: [
      ["Collection", ["Patient and referring doctor records", "Test catalogue with parameters", "Barcode and QR sample labels", "Sample tracking"]],
      ["Results", ["Result entry and calculations", "Reference range flags", "Pathologist approval", "Analyzer links for tested models"]],
      ["Reports and money", ["Digital report sharing", "Laboratory billing", "Daily collection reports", "More than one lab in an account"]]
    ],
    faqs: [
      ["Can I buy the laboratory software today?", "Not yet. We are preparing it for use by more than one laboratory, with each lab's records kept fully separate."],
      ["Will it read results from my analyzer?", "Only for models we have tested. Send us the maker and model of your analyzer and we will tell you where it stands."],
      ["Will patients get reports on their phone?", "That is planned, using a private link that the laboratory can switch off."]
    ]
  },
  {
    slug: "pharmacy", sign: "Pharmacy", name: "Pharmacy management software", status: "development",
    title: "Pharmacy Billing Software with Batch and Expiry | Scan2Plate",
    meta: "Scan2Plate is building pharmacy software for batch and expiry tracking, barcode billing, purchases, GST invoices and online orders. See what is planned now.",
    lead: "Sell the batch that expires first, reorder before the shelf is empty and bill with a scan.",
    short: "Batch and expiry tracking, barcode billing, purchases and online orders.",
    groups: [
      ["Stock", ["Batch and expiry tracking", "Low-stock and expiry alerts", "Suppliers and purchases", "Generic and brand names"]],
      ["Counter", ["Barcode billing", "GST invoices", "Customer records", "Counter and franchise permissions"]],
      ["Online", ["Medicine orders with a cart", "Prescription upload", "Order tracking", "Sales and profit reports"]]
    ],
    faqs: [
      ["Can I buy the pharmacy software today?", "Not yet. It is in development. Leave your details and we will tell you when it opens."],
      ["Will it warn me about expiring medicines?", "Yes, that is planned. Stock will be held by batch, so near-expiry items can be sold or returned in time."],
      ["Will it handle prescription medicines?", "Prescription upload is planned. The pharmacist will still check and approve every order that needs one."]
    ]
  },
  {
    slug: "school", sign: "School", name: "School and college management software", status: "development",
    title: "School Management Software for Fees and Exams | Scan2Plate",
    meta: "Scan2Plate is planning school software for admissions, attendance, fees, exams, report cards and parent access. See the plan and tell us what you need first.",
    lead: "Admissions, attendance, fees and report cards in one place, with parents kept informed.",
    short: "Admissions, attendance, fees, examinations, report cards and parent access.",
    groups: [
      ["Students", ["Admissions and profiles", "Classes and sections", "Daily attendance", "Homework and notices"]],
      ["Examinations", ["Exam timetable", "Marks entry", "Marksheets and report cards"]],
      ["Office", ["Fee collection and receipts", "Staff payroll", "Transport", "Parent and student portals"]]
    ],
    faqs: [
      ["Can I buy the school software today?", "No. It is in development, and this page shows what we plan to build."],
      ["Will it work with a fingerprint attendance machine?", "We plan to support this one tested model at a time. Tell us the maker and model you use."],
      ["Will it suit a coaching institute?", "A separate application for coaching institutes is on our list. Contact us so we know it matters to you."]
    ]
  },
  {
    slug: "retail", sign: "Clothing", name: "Retail and clothing store software", status: "development",
    title: "Retail POS Software for Clothing Stores | Scan2Plate",
    meta: "Scan2Plate is planning retail software for sizes and colours, barcode labels, billing, returns, stock transfers and profit reports. See what we are building.",
    lead: "Every size and colour counted separately, so you know what is on the rack without opening the box.",
    short: "Size and colour stock, barcode labels, billing, returns and profit reports.",
    groups: [
      ["Products", ["Size and colour variants", "Barcode labels", "Categories and brands", "Product photos"]],
      ["Counter", ["Barcode billing", "GST invoices", "Discounts and offers", "Returns and exchanges"]],
      ["Stock", ["Purchases and suppliers", "Transfers between branches", "Daily sales", "Profit reports"]]
    ],
    faqs: [
      ["Can I buy the retail software today?", "No. It is in development. Leave your details and we will tell you when it is ready."],
      ["Is it only for clothing?", "Clothing comes first because sizes and colours are the hardest part. Other shops can use the same stock and billing."],
      ["Will it print barcode labels?", "That is planned. We will publish the list of label printers we have tested."]
    ]
  },
  {
    slug: "photography", sign: "Photo studio", name: "Photography studio management software", status: "development",
    title: "Photography Studio Management Software in India | Scan2Plate",
    meta: "Scan2Plate is building studio software for wedding bookings, packages, advances, team schedules, albums and delivery. See the plan and tell us how you work.",
    lead: "Remember every wedding date, every advance paid and every album still to be delivered.",
    short: "Bookings, packages, advances, team schedules, galleries and delivery.",
    groups: [
      ["Bookings", ["Clients and event dates", "Wedding packages", "Quotations", "Advance and balance"]],
      ["Production", ["Photographer schedule", "Editor assignments", "Project progress", "Album and print orders"]],
      ["Delivery", ["Online gallery", "Private photo and video sharing", "Invoices", "Expenses and reports"]]
    ],
    faqs: [
      ["Can I buy the studio software today?", "Not yet. It is in development. Leave your details to hear when it opens."],
      ["Will clients see each other's photos?", "No. Each gallery is planned as a private link for that client, which the studio can close."],
      ["Will it track money still owed?", "Yes, that is planned. Each booking will show the package price, the advance and the balance."]
    ]
  },
  {
    slug: "salon", sign: "Salon", name: "Salon and beauty parlour software", status: "development",
    title: "Salon Management Software for Appointments | Scan2Plate",
    meta: "Scan2Plate is planning salon software for appointments, staff schedules, services, memberships, commission and billing. See the plan and tell us what you need.",
    lead: "Fill the empty chair, remember what each customer likes and pay commission without a calculator.",
    short: "Appointments, staff schedules, services, memberships, commission and billing.",
    groups: [
      ["Appointments", ["Booking calendar", "Staff schedule", "Customer visit history"]],
      ["Services", ["Service list and prices", "Membership packages", "Offers and discounts", "Product sales"]],
      ["Business", ["Billing and payments", "Staff commission", "Stock", "Daily revenue"]]
    ],
    faqs: [
      ["Can I buy the salon software today?", "No. It is in development, and this page shows what we plan to build."],
      ["Will it calculate staff commission?", "Yes, that is planned, by service and by product sold."],
      ["Will it suit a one-chair parlour?", "Yes. We plan to keep appointments and billing simple enough for one person to run."]
    ]
  },
  {
    slug: "gym", sign: "Gym", name: "Gym and fitness centre software", status: "development",
    title: "Gym Management Software for Memberships | Scan2Plate",
    meta: "Scan2Plate is planning gym software for memberships, renewals, attendance, trainers, payments and entry access. See the plan and tell us what your gym needs.",
    lead: "See whose membership ends this week, and collect the renewal before they stop coming.",
    short: "Memberships, renewals, attendance, trainers, payments and entry access.",
    groups: [
      ["Members", ["Registration and history", "Monthly and yearly plans", "Expiry and renewal reminders"]],
      ["Floor", ["Attendance", "Trainers", "Workout and diet plans"]],
      ["Business", ["Payments and dues", "Revenue reports", "Entry control for tested devices"]]
    ],
    faqs: [
      ["Can I buy the gym software today?", "No. It is in development. Leave your details and we will tell you when it opens."],
      ["Will it open my turnstile or door lock?", "We plan to support entry devices one tested model at a time. Tell us what you have installed."],
      ["Will members be reminded to renew?", "Yes, that is planned, a few days before the membership ends."]
    ]
  }
];

export const LATER = ["Coaching institutes", "Hostels and PGs", "Automobile workshops", "Car rental", "Real estate and property", "Warehouses", "Supermarkets", "Distributors and wholesalers", "Online stores", "Service centres", "Event management", "Travel agencies"];

/** What do you run? Points every kind of business at the right page. */
export const INDUSTRIES = [
  ["Food and drink", [["Restaurants", "restaurant"], ["Cafes", "restaurant"], ["Cloud kitchens", "restaurant"], ["Food courts", "restaurant"], ["Bakeries", "restaurant"], ["Street vendors", "restaurant"]]],
  ["Stays", [["Hotels", "hotel"], ["Guest houses", "hotel"], ["Lodges", "hotel"]]],
  ["Health", [["Hospitals", "hospital"], ["Clinics", "hospital"], ["Diagnostic laboratories", "laboratory"], ["Medical stores", "pharmacy"]]],
  ["Education", [["Schools", "school"], ["Colleges", "school"]]],
  ["Shops", [["Clothing stores", "retail"], ["Boutiques", "retail"], ["General retail", "retail"]]],
  ["Services", [["Photography studios", "photography"], ["Salons", "salon"], ["Beauty parlours", "salon"], ["Gyms", "gym"], ["Fitness centres", "gym"]]]
];
