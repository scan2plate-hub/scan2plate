# Home page (multi-industry landing)

`public/index.html` is two pages in one file: the marketing landing and the customer QR-ordering screen
(`?r=<restaurantId>&table=<n>`). Printed table QR codes depend on the second, so it is untouched.

## What is generated
`node scripts/build-home.mjs` rewrites only the regions between these markers:

- `<!-- home:header:start --> … <!-- home:header:end -->` (sticky header and menus)
- `<!-- home:main:start --> … <!-- home:main:end -->` (all landing sections and the footer)

Names, availability and the ₹499 price come from `public/js/products-catalog.js`. Copy lives in `content/home.mjs`
(feature bullets, solutions, platform, hardware, FAQ). To open a product, set `launched: true` in the catalogue
**after** its staging checks pass, then re-run the build. Nothing else needs editing.

After any change: `node scripts/build-home.mjs && npm run stamp:cache && npm run predeploy` (repeat until "Cache tokens are current").
Styles: `public/css/home.css` (all classes `h-…`). Behaviour: `public/js/home.js` (no framework, no third-party code).

## Honesty rules the tests enforce (`test/home-page.test.mjs`)
- Only Restaurant and Hotel say "Available now" and only Restaurant has a buy button on the page.
- ₹499 is always "per business application", "inclusive of GST", with separate subscriptions.
- Barcode-label printers, biometric and RFID are "Planned". SCAN2PLATE Bridge is "in development".
- No customer counts, ratings, testimonials, awards, partner logos.
- The dashboard picture is labelled as a representative illustration with sample data.

## Demo enquiry form
`POST https://scan2plate.onrender.com/api/leads` (public, `backend/leads.js`).
Validated by `public/js/lead-core.js` (same rules in browser and server), honeypot field, 5 requests/minute per address,
8 KB body cap, one enquiry per person + category + day. Stored in Firestore collection `leads` (Admin SDK only; the
rules deny every browser). Read them in the Firebase console, newest first. Nothing is kept in browser storage.
No CAPTCHA yet; add one if spam appears. **The Render backend and the Firestore rules must be deployed before the form works.**

## Not done / needs your input
- The reference image was not visible to the build, so the layout follows the written brief.
- No real product screenshots yet; the hero uses an original illustration.
- Open Graph image is the existing one; a new 1200×630 image would help sharing.
- Header "Support" goes to /contact; there is no separate help centre.
