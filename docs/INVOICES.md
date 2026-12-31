# GST tax invoices for subscription payments

Every ₹499 payment a customer makes is invoiced automatically with a
gap-free, per-financial-year number, for example `S2P/2026-27/00001`.

The ₹499 is **GST-inclusive** (the site and checkout say so). The invoice
therefore carves tax *out of* what was paid: at 18% that is taxable value
₹422.88 + CGST ₹38.06 + SGST ₹38.06 = ₹499.00. The total on the invoice is
always exactly what Razorpay charged; nothing is rounded to the rupee.

## What you must do before it works

Invoices are **not issued** until a Super Admin confirms the settings in
*Platform console → Invoices*:

| Setting | Why it is yours to decide |
|---|---|
| **SAC code** | The service classification for the subscription. Your accountant gives it. This software does not guess it. |
| **GST rate** | 18% is typical for software services; confirm it. |
| **Number prefix** | For example `S2P`. Locked once the first invoice exists, because changing it would break the numbering. |

Payments that arrive before you save are **not lost**: they wait in
`invoiceQueue` and the *Issue waiting invoices* button invoices them in order.

## How it works

1. A payment is verified (Razorpay webhook `subscription.charged`, or the website checkout's verify call).
2. It is written to `invoiceQueue/{paymentId}`. The payment id is the key, so a replayed webhook, a second event or a double verify call can never create a second invoice.
3. An invoice is issued from the queue entry in one transaction that also takes the next number, so a failure cannot leave a gap or a duplicate.
4. If issuing fails or is not yet allowed, the webhook still succeeds (the money is recorded); the entry stays `pending`.
   If *recording* fails, the webhook returns an error so Razorpay retries.

A recurring charge that cannot be matched to a business is kept pending and
uses **no number**. It needs a person to look at it (see the queue in Firestore).

## Tax split

* **CGST + SGST** when the place of supply is the supplier's state (Bihar, from the GSTIN in the company details).
* **IGST** otherwise.
* Place of supply is the customer's: from their GSTIN's state code, else their billing state, else (no address on record) the supplier's state. The invoice prints which one was used.

## GSTIN check

A GSTIN is checked for its shape **and its last (check) character**, which is worked out from the first 14 by the published mod-36 method. This catches a mistyped or swapped character before it is printed on an invoice. It does **not** prove the GSTIN is registered or belongs to that name: only the GST portal can say that. The same check applies to the company GSTIN in the platform company details.

## Customers

*My Businesses → Tax invoices*: list, view, print or save as PDF. They can
enter a GSTIN and the registered name; it applies to **future** invoices. An
issued invoice is never rewritten. Only the business owner can edit billing
details. A customer sees an invoice if it belongs to their business, or if the
**verified** e-mail on their account matches the e-mail used at checkout.

## Super Admin

*Platform console → Invoices*: settings, the invoice book with a date filter,
and a CSV download (cells starting with `=`, `+`, `-`, `@` are neutralised so a
business name cannot inject a spreadsheet formula).

## Not covered (decide with your accountant)

* **Credit notes / refunds.** There is no credit-note flow. A refund needs one.
* **E-invoicing (IRN / QR).** Required above a turnover threshold; not built.
* **GSTR-1 export.** The CSV gives the figures, not the government's file format.
* **Invoices for payments made before this was deployed** are not back-filled.
* **E-mailing the invoice.** Customers download it from their account.
* **Old Super Admin dashboard** plan prices are unrelated and unchanged.

## Rollback

The feature only adds collections and routes. To switch it off, leave the
settings unconfirmed (nothing is issued) or deploy the previous backend.
Existing payment handling is unchanged apart from one extra write.
