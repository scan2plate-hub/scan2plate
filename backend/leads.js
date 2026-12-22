/* =========================================================
   DEMO ENQUIRIES  (POST /api/leads)   public, no login

   The home-page form posts here. An enquiry is validated with the same rules as
   the browser (public/js/lead-core.js), de-duplicated and written to the Admin-SDK-only
   `leads` collection. Firestore rules give browsers no access to it.

   Spam: a hidden `website` field that people leave empty (a filled one is answered
   with success and dropped, so bots learn nothing), a per-address rate limit, a body
   size cap and strict validation. There is no CAPTCHA; add one if abuse appears.

   Personal details are stored but never logged. Read the enquiries in the Firebase
   console (collection `leads`), newest first.
========================================================= */
import express from "express";
import { createHash } from "node:crypto";
import { validateLead } from "../public/js/lead-core.js";

export function createLeadsRouter({ getFirestore, FieldValue, limiter }) {
  const router = express.Router();
  router.post("/", limiter, express.json({ limit: "8kb" }), async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      if (String(body.website || "").trim()) return res.json({ success: true });      // honeypot
      const checked = validateLead(body);
      if (!checked.ok) return res.status(400).json({ success: false, error: checked.errors[0], errors: checked.errors });
      const v = checked.value;
      // One enquiry per person, business type and day: a double click or a retry is the same enquiry.
      const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const id = `${day}_${createHash("sha256").update(`${v.phone}|${v.email}|${v.category}`).digest("hex").slice(0, 24)}`;
      const ref = getFirestore().doc(`leads/${id}`);
      if ((await ref.get()).exists) return res.json({ success: true });
      await ref.set({ ...v, source: "home-page", status: "new", createdAt: FieldValue.serverTimestamp() });
      res.status(201).json({ success: true });
    } catch (error) {
      console.error("lead save failed:", error.message);
      res.status(500).json({ success: false, error: "We could not save your enquiry. Please call or email us instead." });
    }
  });
  return router;
}
