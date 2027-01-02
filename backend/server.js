import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import twilio from "twilio";
import multer from "multer";
import crypto from "crypto";
import Razorpay from "razorpay";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
// The single source of truth for what a business type is. Imported rather
// than re-implemented so "RestaurantAdmin", "Street Vendor" and
// "street_vendor" resolve identically on the server and in the browser — a
// second copy of this table would eventually disagree with the first, and
// the thing it guards is which plan a business is allowed to buy.
import { normalizeBusinessType } from "../public/js/business-types.js";
// The same coupon rules the browser prices with. Imported rather than
// reimplemented so what a customer is shown and what they are charged can
// never drift apart — and so the server, not the page, has the final word.
import { findCouponOffer, normalizeCouponCode, discountAmount, isCouponOffer } from "../public/js/subscription-core.js";
// The offline billing app's backup/restore API. Kept in its own module: it
// authenticates with device API keys rather than Firebase ID tokens, so it
// shares none of this file's auth middleware and would only tangle with it.
import { createPlatformRouter } from "./platform.js";
import { createPublicOrdersRouter } from "./public-orders.js";
import { createPharmacyRouter } from "./pharmacy.js";
import { createRetailRouter } from "./retail.js";
import { createSalonRouter } from "./salon.js";
import { createGymRouter } from "./gym.js";
import { createSchoolRouter } from "./school.js";
import { createPhotographyRouter } from "./photography.js";
import { createHospitalRouter } from "./hospital.js";
import { createLabRouter, createLabVerifyRouter } from "./lab.js";
import { createLeadsRouter } from "./leads.js";
import { createSuperAdminRouter, companyPublicHandler } from "./superadmin.js";
import { createBridgeRouters } from "./bridge.js";
import { createInvoiceRouter, createInvoiceAdminRouter, queuePayment } from "./invoices.js";
import { todayIST as invoiceTodayIST } from "../public/js/invoice-core.js";
import { createOfflinePosRouter, issueApiKey, listApiKeys, revokeApiKey, listDevices } from "./offline-pos.js";

dotenv.config();
const app = express();
const corsAllowedOrigins = new Set([
  "https://scan2plate.com",
  "https://www.scan2plate.com",
  "http://localhost:5502",
  "http://127.0.0.1:5502",
  // Extra origins (comma separated), e.g. the Capacitor app's origin.
  ...String(process.env.CORS_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean)
]);
if (process.env.CORS_STRICT !== "true") {
  console.warn("CORS_STRICT is not 'true': every browser origin is accepted. Set CORS_STRICT=true (and CORS_ORIGINS for the mobile/desktop apps) once those origins are confirmed.");
}
app.use(cors({
  origin(origin, callback) {
    if (!origin || corsAllowedOrigins.has(origin) || process.env.CORS_STRICT !== "true") return callback(null, true);
    return callback(new Error("Not allowed by CORS"));
  }
}));
// `verify` keeps the untouched request bytes so the Razorpay webhook can check
// its HMAC signature against exactly what Razorpay sent. Re-serialising the
// parsed body would change whitespace/key order and break verification.
app.use(express.json({
  limit: "2mb",
  verify: (req, _res, buffer) => { req.rawBody = buffer; }
}));


/* ---------- minimal in-memory rate limiter ----------
   For endpoints that must stay reachable without a login (customer order
   notifications, public checkout). Per-instance and best-effort: it stops
   casual abuse and runaway loops, it is not a substitute for auth. */
// RATE_LIMIT_SCALE multiplies every limit; test suites that fire hundreds of requests from one address raise it.
const RATE_SCALE = Math.max(1, Number(process.env.RATE_LIMIT_SCALE) || 1);
function rateLimit({ windowMs = 60_000, max = 20, name = "route" } = {}) {
  max *= RATE_SCALE;
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, entry] of hits) if (entry.start < cutoff) hits.delete(key);
  }, windowMs).unref();
  return (req, res, next) => {
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start >= windowMs) { hits.set(key, { start: now, count: 1 }); return next(); }
    entry.count += 1;
    if (entry.count > max) {
      res.set("Retry-After", String(Math.ceil((entry.start + windowMs - now) / 1000)));
      return res.status(429).json({ success: false, ok: false, error: "Too many requests. Please wait a moment and try again." });
    }
    next();
  };
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const twilioRequired = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_WHATSAPP_FROM"];
const missing = twilioRequired.filter(key => !process.env[key]);
const twilioEnabled = missing.length === 0;
const client = twilioEnabled ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN) : null;
const rawBucket = process.env.FIREBASE_STORAGE_BUCKET || "";
const storageBucketName = rawBucket.replace(/^gs:\/\//, "").trim();
console.log("Firebase Storage bucket:", storageBucketName);
const aiHelpDailyUsage = new Map();

const razorpayKeyId = String(process.env.RAZORPAY_KEY_ID || "").trim();
const razorpayKeySecret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
const razorpayReady = Boolean(razorpayKeyId && razorpayKeySecret);
const razorpayClient = razorpayReady ? new Razorpay({ key_id: razorpayKeyId, key_secret: razorpayKeySecret }) : null;
// Test and live are entirely separate Razorpay universes: a plan created in
// one does not exist in the other, and the ids look identical. The key id is
// the only thing that says which one we are in, so it is recorded alongside
// every plan id we store and checked before anything is billed.
const razorpayMode = razorpayKeyId.startsWith("rzp_live") ? "live" : razorpayKeyId.startsWith("rzp_test") ? "test" : "unset";
if (!razorpayReady) console.warn("Razorpay not configured: RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET missing. Payment routes will return 503.");
// Trusted server-side plan catalog. Never accept an amount from the client.
const SUBSCRIPTION_PLANS = {
  "scan2plate-complete": { monthlyAmountPaise: 49900 }
};
function subscriptionAmountPaise(planId, billingCycle) {
  const plan = SUBSCRIPTION_PLANS[planId];
  if (!plan) return null;
  if (billingCycle === "yearly" && plan.yearlyAmountPaise) return plan.yearlyAmountPaise;
  return plan.monthlyAmountPaise;
}

let adminReady = false;
let firebaseAdminError = "FIREBASE_SERVICE_ACCOUNT missing.";
try {
  // FIREBASE_SERVICE_ACCOUNT is the preferred name. Keep the old *_JSON name working for existing deployments.
  const serviceAccountValue = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "";
  const serviceAccount = serviceAccountValue ? JSON.parse(serviceAccountValue) : null;
  if (serviceAccount) initializeApp(getApps().length ? undefined : { credential: cert(serviceAccount), storageBucket: storageBucketName });
  else if (getApps().length === 0 && (process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.GOOGLE_CLOUD_PROJECT || process.env.K_SERVICE || process.env.FUNCTION_TARGET)) initializeApp();
  adminReady = getApps().length > 0;
  if (!adminReady) firebaseAdminError = "FIREBASE_SERVICE_ACCOUNT missing.";
} catch (error) { console.error("Firebase Admin setup failed:", error.message); firebaseAdminError = "FIREBASE_SERVICE_ACCOUNT missing."; }

function sanitizePhone(phone) {
  if (!phone) return "";
  const raw = String(phone).trim();
  if (raw.startsWith("whatsapp:")) return raw;
  const clean = raw.replace(/[^\d+]/g, "");
  return clean ? `whatsapp:${clean}` : "";
}
async function sendMessage(to, body) {
  if (!twilioEnabled) return { skipped: true, reason: `Missing env: ${missing.join(", ")}` };
  if (!to) return { skipped: true, reason: "Missing recipient" };
  const message = await client.messages.create({ from: process.env.TWILIO_WHATSAPP_FROM, to: sanitizePhone(to), body });
  return { sid: message.sid };
}
function normalizedName(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function normalizeUnit(quantity, rawUnit) {
  const unit = String(rawUnit || "pcs").toLowerCase().replace(/\./g, "");
  const qty = Number(quantity || 0);
  if (["g", "gm", "gram", "grams"].includes(unit)) return { quantity: qty / 1000, unit: "kg" };
  if (["kg", "kgs", "kilogram", "kilograms"].includes(unit)) return { quantity: qty, unit: "kg" };
  if (["ml", "millilitre", "milliliter"].includes(unit)) return { quantity: qty / 1000, unit: "litre" };
  if (["l", "lt", "ltr", "litre", "liter", "litres", "liters"].includes(unit)) return { quantity: qty, unit: "litre" };
  if (["packet", "packets", "pkt"].includes(unit)) return { quantity: qty, unit: "packet" };
  if (["box", "boxes"].includes(unit)) return { quantity: qty, unit: "box" };
  if (["bottle", "bottles"].includes(unit)) return { quantity: qty, unit: "bottle" };
  return { quantity: qty, unit: "pcs" };
}

function ocrKey() { return String(process.env.OCR_SPACE_API_KEY || "").trim(); }
function missingOcrKeyMessage() { return "OCR_SPACE_API_KEY missing. Add it in backend environment variables."; }
function ocrKeyDebug() {
  const key = ocrKey();
  return { keyExists: Boolean(key), keyLength: key.length, keyEnding: key ? key.slice(-4) : "" };
}
function ocrErrorPayload(response, result = {}, extra = {}) {
  return {
    error: extra.error || "OCR Space test failed",
    OCRExitCode: result.OCRExitCode,
    IsErroredOnProcessing: result.IsErroredOnProcessing,
    ErrorMessage: result.ErrorMessage,
    httpStatus: response?.status,
    ...extra
  };
}
function ocrFailure(response, result = {}, extra = {}) {
  const detail = Array.isArray(result.ErrorMessage) ? result.ErrorMessage.join(" ") : String(result.ErrorMessage || "");
  let message = detail || "OCR parse failed.";
  if (response.status === 429 || /limit|quota/i.test(detail)) message = "OCR API limit reached. Please try again later.";
  else if (response.status === 401 || /api.?key|invalid key|unauthor/i.test(detail)) message = "OCR API key was rejected by OCR.space.";
  else if (!response.ok) message = "OCR provider is unavailable. Please try again.";
  const error = new Error(message);
  error.status = response.status === 429 ? 429 : 422;
  error.ocr = ocrErrorPayload(response, result, extra);
  return error;
}
function debugOcr(event, data) { if (process.env.NODE_ENV !== "production") console.info(`[OCR] ${event}`, data); }
function safeString(value, max = 1200) { return String(value || "").replace(/\s+/g, " ").trim().slice(0, max); }
const helpKnowledgeBase = [
  {
    keys: ["qr", "not opening", "customer page", "loading stuck", "scan"],
    answer: "1. Check the QR URL has the correct restaurantId and table number.\n2. Open the same link in an incognito browser.\n3. Confirm the restaurant is active in Super Admin.\n4. Check internet connection on the customer phone.\n5. If the customer page keeps loading, open Admin Settings and confirm the menu has active items.\n6. If still failing, create a support ticket with the QR link."
  },
  {
    keys: ["order", "not showing", "visible", "live order"],
    answer: "1. Refresh Admin Dashboard and check Live Orders > Active.\n2. Confirm the customer used the correct restaurant QR.\n3. Check the order was not already marked paid/completed.\n4. Confirm Firebase internet access is working.\n5. Check Super Admin plan status is active.\n6. If the order is still missing, create a support ticket."
  },
  {
    keys: ["kot", "print", "kitchen"],
    answer: "1. Check printer is connected and selected as the default printer.\n2. Open Settings > Print Settings.\n3. Use Browser Print Mode.\n4. Allow popup permission in the browser.\n5. Set paper size to 80mm and scale to 100%.\n6. Try Print KOT again.\n7. If still not working, create a support ticket."
  },
  {
    keys: ["bill", "print", "small", "blur", "thermal"],
    answer: "1. Use Chrome browser for thermal bill printing.\n2. In print dialog choose the 80mm thermal printer.\n3. Set margins to none/default and scale to 100%.\n4. Disable headers and footers.\n5. If logo or QR is blurry, upload a smaller clear logo and retry.\n6. If still unclear, create a support ticket with a bill photo."
  },
  {
    keys: ["logo", "upload", "storage", "bucket"],
    answer: "1. Use JPG, PNG, or WEBP logo under 1MB after compression.\n2. Check Backend URL in Settings is correct.\n3. Confirm Firebase Storage bucket is configured on backend.\n4. Save Settings again and wait for success.\n5. Refresh the page and check logo preview.\n6. If upload fails again, create a support ticket with the exact error."
  },
  {
    keys: ["ocr", "scan", "supplier", "bill", "apikey"],
    answer: "1. Open Settings and click Test OCR Connection.\n2. Confirm Backend URL is correct.\n3. Use a clear JPG/PNG/PDF bill image.\n4. Keep the bill flat, bright, and readable.\n5. If OCR key is missing, backend env OCR_SPACE_API_KEY must be added.\n6. If scan still fails, create a support ticket with the error shown."
  },
  {
    keys: ["dashboard", "zero", "today", "reset"],
    answer: "1. Dashboard counts only today's business data.\n2. Check Restaurant Settings > Daily Order Number Reset Time.\n3. Orders before reset time may count in the previous business day.\n4. Check Live Orders > All to see older orders.\n5. Refresh once after internet reconnects.\n6. If counts are still wrong, create a support ticket."
  },
  {
    keys: ["whatsapp", "message", "twilio"],
    answer: "1. Confirm kitchen/customer phone numbers include country code.\n2. Check backend Twilio environment variables are configured.\n3. Confirm Backend URL in Settings is correct.\n4. Try a new test order.\n5. WhatsApp sandbox numbers may require joining the sandbox first.\n6. If messages still do not arrive, create a support ticket."
  },
  {
    keys: ["payment", "upi", "razorpay", "paid"],
    answer: "1. Confirm UPI ID or payment settings are saved.\n2. Refresh Settings and verify the value remains.\n3. For bill QR, check Show QR on Paid Bills if needed.\n4. Mark payment status carefully from the order card.\n5. Check Reports payment breakdown after marking paid.\n6. If payment is not showing, create a support ticket."
  },
  {
    keys: ["menu", "price", "half", "full", "variant", "item"],
    answer: "1. Open Menu Items and edit the item.\n2. For normal items, keep Half/Full pricing disabled and enter one price.\n3. For portion items, enable Half and Full pricing and enter both prices.\n4. Save the item and refresh the customer menu.\n5. Old items without variants continue using normal price.\n6. If price is wrong in cart or bill, create a support ticket."
  },
  {
    keys: ["table", "occupied", "yesterday", "status"],
    answer: "1. Table status is based on active unpaid orders.\n2. Mark old completed orders as Paid or Completed.\n3. Check Live Orders > All for old active orders on that table.\n4. Use Reset Data only if you intentionally want to clear scoped business data.\n5. If table remains occupied incorrectly, create a support ticket."
  },
  {
    keys: ["backend", "disconnected", "render", "health"],
    answer: "1. Open the Backend URL and check it says Scan2Plate backend is running.\n2. Open /api/health on the backend URL.\n3. If Render was sleeping, wait 30-60 seconds and retry.\n4. Confirm Backend URL in Settings has no extra slash/path.\n5. If health fails, create a support ticket with the backend URL."
  },
  {
    keys: ["firebase", "permission", "denied", "rules"],
    answer: "1. Confirm you are logged in with the correct restaurant account.\n2. Refresh the page and login again if needed.\n3. Check that restaurantId matches the account.\n4. Firebase permission errors usually need rules or backend access updates.\n5. Create a support ticket with the exact permission-denied message."
  }
];
function fallbackHelpAnswer(message = "") {
  const text = safeString(message, 2000).toLowerCase();
  const scored = helpKnowledgeBase
    .map(item => ({ item, score: item.keys.reduce((sum, key) => sum + (text.includes(key) ? 1 : 0), 0) }))
    .sort((a, b) => b.score - a.score)[0];
  if (scored?.score > 0) return scored.item.answer;
  return "1. Refresh the page and check your internet connection.\n2. Confirm the correct restaurant account is logged in.\n3. Open Settings and verify Backend URL if the issue uses OCR, WhatsApp, logo upload, or diagnostics.\n4. Try the action once more and note the exact error message.\n5. If the problem continues, create a support ticket so the Scan2Plate team can check it.";
}
function aiHelpSystemPrompt() {
  return "You are Scan2Plate AI Help Assistant for restaurant owners. Give concise, practical troubleshooting steps for Scan2Plate admin dashboard, QR ordering, KOT, billing, menu, inventory OCR, logo upload, WhatsApp, payment, table status, reports, and backend health. Never ask for API keys or private customer data. End with creating a support ticket if unresolved.";
}
function aiLimitForPlan(planType = "") {
  const plan = String(planType || "").toLowerCase();
  if (plan.includes("basic") || plan.includes("free")) return Number(process.env.DAILY_AI_LIMIT_BASIC || 20);
  return Number(process.env.DAILY_AI_LIMIT_ADVANCED || process.env.DAILY_AI_LIMIT_ADVANCE || 100);
}
function aiUsageKey(restaurantId = "") {
  return `${safeString(restaurantId || "unknown", 80)}_${new Date().toISOString().slice(0, 10)}`;
}
function incrementAiUsage(restaurantId, planType) {
  const key = aiUsageKey(restaurantId);
  const used = Number(aiHelpDailyUsage.get(key) || 0);
  const limit = aiLimitForPlan(planType);
  if (used >= limit) return { allowed: false, used, limit };
  aiHelpDailyUsage.set(key, used + 1);
  return { allowed: true, used: used + 1, limit };
}
async function callAiProvider({ userMessage, appContext, diagnostics }) {
  const provider = String(process.env.AI_PROVIDER || "openai").toLowerCase();
  const apiKey = String(process.env.AI_API_KEY || "").trim();
  const model = String(process.env.AI_MODEL || (provider.includes("gemini") ? "gemini-1.5-flash" : "gpt-4o-mini")).trim();
  if (!apiKey) return null;
  const safePayload = {
    restaurantId: safeString(appContext?.restaurantId, 80),
    restaurantName: safeString(appContext?.restaurantName, 120),
    pageName: safeString(appContext?.pageName, 80),
    planType: safeString(appContext?.planType, 60),
    recentError: safeString(appContext?.recentError, 500),
    diagnostics
  };
  if (provider.includes("gemini")) {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: `${aiHelpSystemPrompt()}\nContext: ${JSON.stringify(safePayload)}\nProblem: ${safeString(userMessage, 1200)}` }] }] })
    });
    if (!response.ok) throw new Error(`AI provider HTTP ${response.status}`);
    const result = await response.json();
    return result.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("\n").trim() || null;
  }
  const response = await fetch(process.env.AI_BASE_URL || "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: aiHelpSystemPrompt() },
        { role: "user", content: `Context: ${JSON.stringify(safePayload)}\nProblem: ${safeString(userMessage, 1200)}` }
      ],
      temperature: 0.2,
      max_tokens: 500
    })
  });
  if (!response.ok) throw new Error(`AI provider HTTP ${response.status}`);
  const result = await response.json();
  return result.choices?.[0]?.message?.content?.trim() || null;
}
async function requestOcrSpace(form, endpoint = "https://api.ocr.space/parse/image", extra = {}) {
  let response;
  try { response = await fetch(endpoint, { method: "POST", body: form }); }
  catch { const error = new Error("OCR provider is unreachable. Check backend internet connection."); error.status = 503; throw error; }
  const result = await response.json().catch(() => ({}));
  debugOcr("response", { status: response.status, parsedPages: result.ParsedResults?.length || 0 });
  if (!response.ok || result.IsErroredOnProcessing) throw ocrFailure(response, result, extra);
  return result;
}
function getOcrFileType(file = {}) {
  const mime = String(file.mimetype || "").toLowerCase();
  const name = String(file.originalname || "").toLowerCase();
  if (mime.includes("pdf") || name.endsWith(".pdf")) return "PDF";
  if (mime.includes("png") || name.endsWith(".png")) return "PNG";
  if (mime.includes("webp") || name.endsWith(".webp")) return "WEBP";
  if (mime.includes("jpeg") || mime.includes("jpg") || name.endsWith(".jpg") || name.endsWith(".jpeg")) return "JPG";
  return "JPG";
}
async function testOcrSpaceConnection() {
  const key = String(process.env.OCR_SPACE_API_KEY || "").trim();
  const params = new URLSearchParams();
  params.append("apikey", key);
  params.append("url", "https://ocr.space/Content/Images/receipt-ocr-original.jpg");
  params.append("language", "eng");
  params.append("OCREngine", "2");
  params.append("isOverlayRequired", "false");
  params.append("filetype", "JPG");

  return fetch("https://api.ocr.space/parse/imageurl", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString()
  });
}

function asIsoDate(value = "") {
  const match = String(value).match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/);
  if (!match) return "";
  const [, day, month, year] = match;
  const fullYear = year.length === 2 ? `20${year}` : year;
  const date = new Date(`${fullYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? "" : `${fullYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

// Conservative parser: it only suggests rows; the UI always requires human review before saving.
function parseBillText(text = "") {
  const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const supplierName = lines.find(line => !/^(tax invoice|invoice|bill|gstin|phone|mobile|address)/i.test(line)) || lines[0] || "";
  const billDate = asIsoDate((text.match(/\b(\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4})\b/) || [])[1] || "");
  const billNumber = (text.match(/(?:invoice|bill)\s*(?:no\.?|number|#)\s*[:#-]?\s*([a-z0-9/-]+)/i) || [])[1] || "";
  const taxMatch = text.match(/(?:gst|tax|cgst|sgst|igst)\D{0,12}(\d+(?:\.\d{1,2})?)/i);
  const grandTotalMatch = text.match(/\b(?:grand\s*total|net\s*amount|total)\b\D{0,12}(\d+(?:\.\d{1,2})?)/i);
  const items = lines.map(rawLine => {
    const line = rawLine.replace(/[|]/g, " ").replace(/\s+/g, " ").replace(/^\d+\s+(?:[.)-]\s*)?(?=[A-Za-z])/, "").trim();
    const match = line.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*(kg|kgs?|gm|g|ml|l|ltr|litre|litres|pcs?|piece|packet|pkt|box|bottles?)?\s+(?:@\s*)?(\d+(?:\.\d{1,2})?)\s+(\d+(?:\.\d{1,2})?)$/i);
    if (match) {
      const normalized = normalizeUnit(match[2], match[3]);
      return { itemName: match[1].trim(), quantity: normalized.quantity, unit: normalized.unit, unitPrice: Number(match[4]), totalPrice: Number(match[5]), category: "", supplierName, billDate };
    }
    // Handles bills that print pack size followed by a quantity, e.g. "Amul Ghee 500ml Qty 1".
    const pack = line.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*(kg|kgs?|gm|g|ml|l|litre|litres)\s*(?:x|qty)?\s*(\d+(?:\.\d+)?)?$/i);
    if (!pack) return null;
    const normalized = normalizeUnit(Number(pack[2]) * Number(pack[4] || 1), pack[3]);
    return { itemName: pack[1].trim(), quantity: normalized.quantity, unit: normalized.unit, unitPrice: 0, totalPrice: 0, category: "", supplierName, billDate };
  }).filter(Boolean);
  const reviewItems = items.map(item => ({ ...item, rate: item.unitPrice, amount: item.totalPrice }));
  const parseWarnings = reviewItems.length ? [] : ["OCR text was received, but no item rows matched. Edit the raw text and try parsing again, or enter rows manually."];
  return { supplierName, billNumber, billDate, taxAmount: Number(taxMatch?.[1] || 0), grandTotal: Number(grandTotalMatch?.[1] || 0), items: reviewItems, rawText: text, parseWarnings };
}
// Only a Super Admin may manage the plan catalogue, offers and other
// businesses' subscriptions. Mirrors the client-side role resolution in
// super-admin-auth.js, but the decision is made here, server-side.
async function verifySuperAdmin(req, res, next) {
  if (!adminReady) return res.status(503).json({ ok: false, error: firebaseAdminError });
  try {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) throw new Error("Missing bearer token");
    const user = await getAuth().verifyIdToken(token);
    const db = getFirestore();
    const email = lowerEmail(user.email);
    const isSuper = data => String(data?.role || "").trim().toLowerCase() === "super_admin"
      && !["disabled", "suspended", "inactive"].includes(String(data?.status || "active").toLowerCase());

    // The dedicated Super Admin collections come first, because that is the
    // order super-admin-auth.js checks them in the browser. They were missing
    // here, so an account whose grant lives ONLY in superAdmins was let into
    // the console and then refused by every route it called — the console
    // said "Main Super Admin" while the server said "access required".
    //
    // A document in a collection named superAdmins IS the grant, so its mere
    // presence is enough, exactly as the browser treats it. An explicit role
    // that says something else is still honoured, which is one notch stricter
    // than the browser rather than one looser.
    const grantsSuper = data => !["disabled", "suspended", "inactive"].includes(String(data?.status || "active").toLowerCase())
      && ["", "super_admin"].includes(String(data?.role || "").trim().toLowerCase());
    for (const collectionName of ["superAdmins", "super_admins"]) {
      const snap = await db.collection(collectionName).doc(user.uid).get();
      if (snap.exists && grantsSuper(snap.data())) { req.user = user; return next(); }
    }

    const direct = await db.collection("users").doc(user.uid).get();
    if (direct.exists && isSuper(direct.data())) { req.user = user; return next(); }

    const byUid = await db.collection("users").where("uid", "==", user.uid).limit(5).get();
    if (byUid.docs.some(docSnap => isSuper(docSnap.data()))) { req.user = user; return next(); }

    if (email) {
      const byEmail = await db.collection("admins").where("email", "==", email).limit(5).get();
      if (byEmail.docs.some(docSnap => isSuper(docSnap.data()))) { req.user = user; return next(); }
    }
    // Logged with the uid so a mis-provisioned account is diagnosable from the
    // server log rather than by guessing.
    console.warn(`super admin denied: uid=${user.uid} email=${email || "(none)"} has no super_admin grant in superAdmins/super_admins/users/admins`);
    // Echo back WHICH account was checked. Without it the message sends people
    // hunting through Firestore with no idea which document id to look for —
    // and the console can show a stale localStorage session, so the account
    // signed in is not always the one they assume. This is the caller's own
    // uid and email, returned to them after their own token verified, so it
    // discloses nothing they did not already send.
    return res.status(403).json({
      ok: false,
      error: `Super Admin access required. No super_admin record in Firestore for ${email || "this account"} (uid ${user.uid}). Add it to superAdmins/${user.uid}.`,
      code: "not_super_admin",
      uid: user.uid,
      email: email || ""
    });
  } catch {
    return res.status(401).json({ ok: false, error: "Authentication required." });
  }
}

async function verifyAdmin(req, res, next) {
  if (!adminReady) return res.status(503).json({ error: firebaseAdminError });
  try {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) throw new Error("Missing bearer token");
    req.user = await getAuth().verifyIdToken(token);
    next();
  } catch (error) {
    // Say why, so a rejected login can be diagnosed from the server log. Never log the token itself.
    console.warn(`verifyIdToken failed on ${req.method} ${req.originalUrl.split("?")[0]}: ${error?.code || "no-code"} ${String(error?.message || "").slice(0, 200)}`);
    res.status(401).json({ error: "Admin authentication required." });
  }
}

function accessDeniedError(debug = {}) {
  const error = new Error("Not permitted for this restaurant");
  error.status = 403;
  error.debug = debug;
  return error;
}

function lowerEmail(value = "") {
  return String(value || "").trim().toLowerCase();
}

function emailListIncludes(list, email) {
  const cleanEmail = lowerEmail(email);
  if (!cleanEmail) return false;
  if (Array.isArray(list)) return list.map(lowerEmail).includes(cleanEmail);
  if (list && typeof list === "object") return Object.keys(list).map(lowerEmail).includes(cleanEmail) || Object.values(list).map(lowerEmail).includes(cleanEmail);
  return lowerEmail(list) === cleanEmail;
}

async function assertRestaurantAccess(uid, restaurantId, user = {}) {
  const db = getFirestore();
  const requestedRestaurantId = String(restaurantId || "").trim();
  const loggedInEmail = lowerEmail(user.email);
  const restaurant = await findRestaurantDocByBusinessId(requestedRestaurantId);
  const debug = { requestedRestaurantId, loggedInEmail, foundRestaurantId: restaurant?.id || "", reason: "" };
  if (!restaurant) {
    debug.reason = "restaurant_not_found";
    throw accessDeniedError(debug);
  }

  const data = restaurant.data() || {};
  const ownerUid = data.ownerUid || data.adminUid || data.uid || "";
  const uidFields = [ownerUid, data.createdByUid, data.adminUserId, data.userId].map(value => String(value || ""));
  if (uid && uidFields.includes(String(uid))) return restaurant;

  const directEmails = [data.ownerEmail, data.adminEmail, data.email, data.createdByEmail].map(lowerEmail).filter(Boolean);
  if (loggedInEmail && directEmails.includes(loggedInEmail)) return restaurant;
  if (emailListIncludes(data.adminEmails, loggedInEmail)) return restaurant;
  // data.staffEmails is deliberately NOT honoured here: it lists ordinary staff,
  // and this check guards owner/manager-level backend actions.

  const docIdsToCheck = [...new Set([requestedRestaurantId, restaurant.id].filter(Boolean))];
  for (const docId of docIdsToCheck) {
    const memberships = await db.collection(`restaurants/${docId}/users`).where("uid", "==", uid).limit(1).get();
    const member = memberships.docs[0]?.data();
    const role = String(member?.role || "").toLowerCase();
    if (member && ["admin", "owner", "manager"].includes(role)) return restaurant;

    if (loggedInEmail) {
      const emailDocId = loggedInEmail.replaceAll("@", "_").replaceAll(".", "_");
      const emailDoc = await db.doc(`restaurants/${docId}/users/${emailDocId}`).get();
      const emailRole = String(emailDoc.data()?.role || "").toLowerCase();
      if (emailDoc.exists && ["admin", "owner", "manager"].includes(emailRole)) return restaurant;
    }
  }

  debug.reason = "no_owner_admin_or_membership_match";
  throw accessDeniedError(debug);
}
async function findRestaurantDocByBusinessId(restaurantId) {
  const db = getFirestore();
  const directSnap = await db.doc(`restaurants/${restaurantId}`).get();
  if (directSnap.exists) return directSnap;

  const fields = ["restaurantId", "id", "businessId"];
  for (const field of fields) {
    const snap = await db.collection("restaurants").where(field, "==", restaurantId).limit(1).get();
    if (!snap.empty) return snap.docs[0];
  }

  return null;
}

// Multi-business owner layer: my businesses, create business, branches, members.
app.use("/api/platform", createPlatformRouter({
  getFirestore: () => getFirestore(),
  getAuth: () => getAuth(),
  FieldValue,
  verifyUser: verifyAdmin,
  verifySuperAdmin,
  limiter: rateLimit({ name: "platform", max: 60 })
}));

// Pharmacy application: catalogue, purchases, billing, voids.
app.use("/api/pharmacy/:businessId", createPharmacyRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "pharmacy", max: 120 })
}));

// Retail / clothing store application.
app.use("/api/retail/:businessId", createRetailRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "retail", max: 120 })
}));

// Salon / beauty parlour application.
app.use("/api/salon/:businessId", createSalonRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "salon", max: 120 })
}));

// Gym / fitness centre application.
app.use("/api/gym/:businessId", createGymRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "gym", max: 120 })
}));

// School / college application.
app.use("/api/school/:businessId", createSchoolRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "school", max: 120 })
}));

// Photography / wedding studio application.
app.use("/api/photography/:businessId", createPhotographyRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "photography", max: 120 })
}));

// Hospital front-office application (no clinical records).
app.use("/api/hospital/:businessId", createHospitalRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "hospital", max: 120 })
}));
app.use("/api/lab-verify", createLabVerifyRouter({ getFirestore, limiter: rateLimit({ name: "lab-verify", max: 30 }) }));
app.use("/api/lab/:businessId", createLabRouter({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "lab", max: 120 })
}));

// Demo enquiries from the website: public, rate-limited, validated, stored for the team (see backend/leads.js).
app.use("/api/leads", createLeadsRouter({ getFirestore: () => getFirestore(), FieldValue, limiter: rateLimit({ name: "leads", max: 5 }) }));

// Company details: public read (website footer, About, Contact); edited only through /api/superadmin.
app.get("/api/platform/company", rateLimit({ name: "company", max: 120 }), companyPublicHandler({ getFirestore: () => getFirestore() }));

// Super Admin console API. verifySuperAdmin decides, server-side, on every request.
// GST invoices. The super-admin routes must come BEFORE the general /api/superadmin mount so they match first.
app.use("/api/superadmin/invoices", rateLimit({ name: "superadmin-invoices", max: 60 }), verifySuperAdmin, createInvoiceAdminRouter({ getFirestore: () => getFirestore(), FieldValue }));
app.use("/api/invoices", createInvoiceRouter({ getFirestore: () => getFirestore(), FieldValue, verifyUser: verifyAdmin, limiter: rateLimit({ name: "invoices", max: 60 }) }));
app.use("/api/superadmin", rateLimit({ name: "superadmin", max: 120 }), verifySuperAdmin, createSuperAdminRouter({
  getFirestore: () => getFirestore(),
  getAuth: () => getAuth(),
  FieldValue
}));

// SCAN2PLATE Bridge: connects a shop computer (and its printer) to the platform.
const bridgeRouters = createBridgeRouters({
  getFirestore: () => getFirestore(),
  FieldValue,
  verifyUser: verifyAdmin,
  limiter: rateLimit({ name: "bridge", max: 60 }),
  pairLimiter: rateLimit({ name: "bridge-pair", max: 10 }),
  agentLimiter: rateLimit({ name: "bridge-agent", max: 240 })
});
app.use("/api/bridge/agent", bridgeRouters.agent);
app.use("/api/bridge/:businessId", bridgeRouters.staff);

// Order lookups for customers who are not signed in (tracking page, table QR).
app.use("/api/public", createPublicOrdersRouter({
  getFirestore: () => getFirestore(),
  isReady: () => adminReady,
  limiter: rateLimit({ name: "public-orders", max: 60 })
}));

app.get("/", (_, res) => res.send("Scan2Plate backend is running"));
app.get("/health", (_, res) => res.json({ ok: true, twilioEnabled, missing, inventoryBackendReady: adminReady }));
app.get("/api/health", (_, res) => res.json({
  ok: true,
  service: "scan2plate-backend",
  backendName: "scan2plate",
  storageBucket: storageBucketName,
  firebaseAdminReady: adminReady,
  logoUploadRoute: true,
  ocrKeyConfigured: Boolean(ocrKey()),
  // Booleans only. The values themselves are never exposed, and the key id is
  // reported as a masked prefix so a wrong-account mix-up is spottable without
  // revealing anything secret.
  razorpayConfigured: razorpayReady,
  razorpayKeyIdPreview: razorpayKeyId ? `${razorpayKeyId.slice(0, 11)}…` : "",
  razorpayMode,
  razorpayWebhookConfigured: Boolean(String(process.env.RAZORPAY_WEBHOOK_SECRET || "").trim()),
  ocrKeyLength: ocrKey().length,
  ocrTestRoute: true,
  ocrScanRoute: true,
  aiHelpEnabled: process.env.AI_HELP_ENABLED !== "false",
  aiProvider: process.env.AI_PROVIDER || "fallback",
  aiModel: process.env.AI_MODEL || "",
  aiLimitBasic: Number(process.env.DAILY_AI_LIMIT_BASIC || 20),
  aiLimitAdvanced: Number(process.env.DAILY_AI_LIMIT_ADVANCED || process.env.DAILY_AI_LIMIT_ADVANCE || 100),
  menuImageGeneration: Boolean(String(process.env.AI_IMAGE_API_KEY || process.env.AI_API_KEY || "").trim()),
  menuImageProvider: String(process.env.AI_IMAGE_PROVIDER || process.env.AI_PROVIDER || "openai").toLowerCase(),
  time: new Date().toISOString()
}));
app.post("/api/ai/help", rateLimit({ name: "ai-help", max: 15 }), verifyAdmin, async (req, res) => {
  const { restaurantId = "", pageName = "", userMessage = "", recentError = "", appContext = {}, diagnostics = {} } = req.body || {};
  const cleanMessage = safeString(userMessage, 1500);
  if (!cleanMessage) return res.status(400).json({ success: false, answer: fallbackHelpAnswer(""), error: "userMessage is required" });
  const backendDiagnostics = {
    backendHealth: true,
    firebaseAdminReady: adminReady,
    storageBucketConfigured: Boolean(storageBucketName),
    ocrKeyConfigured: Boolean(ocrKey()),
    serverTime: new Date().toISOString()
  };
  const context = {
    restaurantId: safeString(restaurantId || appContext.restaurantId, 80),
    restaurantName: safeString(appContext.restaurantName, 120),
    pageName: safeString(pageName || appContext.pageName, 80),
    planType: safeString(appContext.planType, 60),
    recentError: safeString(recentError || appContext.recentError, 500)
  };
  if (process.env.AI_HELP_ENABLED === "false") return res.status(403).json({ success: false, error: "AI Help Assistant is disabled" });
  const usage = incrementAiUsage(context.restaurantId || restaurantId || "unknown", context.planType);
  if (!usage.allowed) return res.status(429).json({ success: false, error: "Daily AI help limit reached. Please create support ticket.", limit: usage.limit, used: usage.used });
  let answer = "";
  let source = "fallback";
  let providerFailed = false;
  try {
    answer = await callAiProvider({ userMessage: cleanMessage, appContext: context, diagnostics: { frontend: diagnostics, backend: backendDiagnostics } });
    if (answer) source = "ai";
  } catch (error) {
    providerFailed = true;
    console.warn("AI help provider failed:", error.message);
  }
  if (!answer) answer = `${providerFailed ? "AI service is temporarily unavailable. Here is a standard troubleshooting guide.\n\n" : ""}${fallbackHelpAnswer(cleanMessage)}`;
  res.json({ success: true, answer, source, diagnostics: backendDiagnostics });
});

/* =========================================================
   MENU ITEM IMAGES

   Two routes, deliberately separate:

   /menu-image/generate  asks the image provider for a picture and
                         returns it as base64 for PREVIEW ONLY. It
                         stores nothing, so Regenerate and Cancel
                         cannot leave orphaned files in Storage.
   /menu-image           stores an image (uploaded or accepted from
                         a preview) in Firebase Storage and returns
                         its URL and path.

   The provider API key only ever exists here, in backend env. It is
   never sent to, or reachable from, the browser.
========================================================= */
function aiImageKey() {
  return String(process.env.AI_IMAGE_API_KEY || process.env.AI_API_KEY || "").trim();
}

function aiImageProvider() {
  return String(process.env.AI_IMAGE_PROVIDER || process.env.AI_PROVIDER || "openai").toLowerCase();
}

// The prompt is built from the restaurant's own item name so every item gets
// its own picture. The negative constraints keep out the things that make a
// generated image unusable on a menu: people, text, logos and watermarks.
function menuImagePrompt({ itemName, category = "", description = "" }) {
  const name = safeString(itemName, 120);
  const extra = [safeString(category, 60), safeString(description, 200)].filter(Boolean).join(", ");
  return `Realistic professional restaurant menu photograph of ${name}, authentic ${name}${extra ? ` (${extra})` : ""}, appetizing presentation, high-quality food photography, served on an appropriate plate or bowl, clean restaurant presentation, natural lighting, realistic food texture, no people, no text, no logo, no watermark.`;
}

async function generateMenuImageBase64(prompt) {
  const apiKey = aiImageKey();
  if (!apiKey) {
    const error = new Error("Image generation is not configured on the server.");
    error.status = 503;
    throw error;
  }
  const provider = aiImageProvider();

  if (provider.includes("gemini") || provider.includes("imagen") || provider.includes("google")) {
    const model = String(process.env.AI_IMAGE_MODEL || "imagen-3.0-generate-002").trim();
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:predict?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { sampleCount: 1, aspectRatio: "1:1" } })
    });
    if (!response.ok) throw new Error(`Image provider HTTP ${response.status}`);
    const result = await response.json();
    const b64 = result?.predictions?.[0]?.bytesBase64Encoded;
    if (!b64) throw new Error("Image provider returned no image.");
    return { base64: b64, contentType: "image/png" };
  }

  const model = String(process.env.AI_IMAGE_MODEL || "gpt-image-1").trim();
  const baseUrl = String(process.env.AI_IMAGE_BASE_URL || "https://api.openai.com/v1/images/generations").trim();
  const response = await fetch(baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, prompt, n: 1, size: "1024x1024" })
  });
  if (!response.ok) throw new Error(`Image provider HTTP ${response.status}`);
  const result = await response.json();
  const entry = result?.data?.[0] || {};
  if (entry.b64_json) return { base64: entry.b64_json, contentType: "image/png" };
  if (entry.url) {
    // Some models return a link instead of bytes; fetch it here so the key and
    // the provider's host stay server-side.
    const imageResponse = await fetch(entry.url);
    if (!imageResponse.ok) throw new Error(`Image download HTTP ${imageResponse.status}`);
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    return { base64: buffer.toString("base64"), contentType: imageResponse.headers.get("content-type") || "image/png" };
  }
  throw new Error("Image provider returned no image.");
}

app.post("/api/restaurants/:restaurantId/menu-image/generate", verifyAdmin, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || "").trim();
    const { itemName = "", category = "", description = "" } = req.body || {};
    if (!restaurantId) return res.status(400).json({ ok: false, error: "restaurantId is required." });
    if (!String(itemName).trim()) return res.status(400).json({ ok: false, error: "Enter the item name first." });
    await assertRestaurantAccess(req.user.uid, restaurantId, req.user);

    const prompt = menuImagePrompt({ itemName, category, description });
    const { base64, contentType } = await generateMenuImageBase64(prompt);
    // Returned for preview only — nothing is written to Storage until the user
    // accepts the image.
    res.json({ ok: true, success: true, dataUrl: `data:${contentType};base64,${base64}`, prompt });
  } catch (error) {
    const status = error.status || 502;
    console.warn("Menu image generation failed:", error.message);
    res.status(status).json({ ok: false, error: status === 503 ? error.message : "Unable to generate image. Please try again." });
  }
});

app.post("/api/restaurants/:restaurantId/menu-image", verifyAdmin, (req, res, next) => {
  logoUpload.fields([{ name: "image", maxCount: 1 }, { name: "file", maxCount: 1 }])(req, res, error => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") return res.status(413).json({ ok: false, error: "Image must be 5MB or smaller." });
    return res.status(400).json({ ok: false, error: error.message || "Image upload failed." });
  });
}, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || "").trim();
    const uploaded = req.file || req.files?.image?.[0] || req.files?.file?.[0] || null;
    if (!restaurantId) return res.status(400).json({ ok: false, error: "restaurantId is required." });
    if (!uploaded) return res.status(400).json({ ok: false, error: "Image file is required." });
    const mime = String(uploaded.mimetype || "").toLowerCase();
    if (!["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(mime)) {
      return res.status(415).json({ ok: false, error: "Use a JPG, PNG or WEBP image." });
    }
    if (!adminReady) return res.status(503).json({ ok: false, error: "FIREBASE_SERVICE_ACCOUNT missing on backend" });
    if (!storageBucketName) return res.status(503).json({ ok: false, error: "FIREBASE_STORAGE_BUCKET missing on backend" });
    await assertRestaurantAccess(req.user.uid, restaurantId, req.user);

    const extension = ({ "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg", "image/jpg": "jpg" })[mime] || "jpg";
    const storagePath = `restaurants/${restaurantId}/menu-images/item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
    const bucket = getStorage().bucket(storageBucketName);
    const file = bucket.file(storagePath);
    const token = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
    await file.save(uploaded.buffer, {
      metadata: { contentType: mime, metadata: { firebaseStorageDownloadTokens: token } },
      resumable: false
    });
    const imageUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucketName)}/o/${encodeURIComponent(storagePath)}?alt=media&token=${token}`;
    res.json({ ok: true, success: true, imageUrl, imageStoragePath: storagePath });
  } catch (error) {
    console.warn("Menu image upload failed:", error.message);
    res.status(error.status || 500).json({ ok: false, error: "Could not save the image. Please try again." });
  }
});

app.post("/api/restaurants/:restaurantId/staff", verifyAdmin, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || req.body?.restaurantId || "").trim();
    const { name = "", email = "", password = "", phone = "", role = "waiter" } = req.body || {};
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanRole = String(role || "waiter").trim().toLowerCase();
    const allowedRoles = new Set(["owner", "manager", "cashier", "kitchen", "waiter"]);
    if (!restaurantId) return res.status(400).json({ ok: false, error: "restaurantId is required." });
    if (!String(name).trim()) return res.status(400).json({ ok: false, error: "Staff name is required." });
    if (!cleanEmail) return res.status(400).json({ ok: false, error: "Email is required." });
    if (!allowedRoles.has(cleanRole)) return res.status(400).json({ ok: false, error: "Invalid staff role." });
    if (!String(password).trim() || String(password).length < 6) return res.status(400).json({ ok: false, error: "Password must be at least 6 characters." });
    await assertRestaurantAccess(req.user.uid, restaurantId, req.user);

    const auth = getAuth();
    let userRecord;
    try {
      userRecord = await auth.getUserByEmail(cleanEmail);
      // Only a login this business created itself may have its password set here.
      if (!(await managesLogin(getFirestore(), restaurantId, userRecord.uid))) {
        return res.status(409).json({ ok: false, error: "That email already has a Scan2Plate login. Use a different email for this staff member.", code: "email_in_use" });
      }
      await auth.updateUser(userRecord.uid, { password: String(password), displayName: String(name).trim(), disabled: false });
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
      userRecord = await auth.createUser({ email: cleanEmail, password: String(password), displayName: String(name).trim(), disabled: false });
    }

    const db = getFirestore();
    const docId = cleanEmail.replaceAll("@", "_").replaceAll(".", "_");
    const staffPayload = {
      uid: userRecord.uid,
      restaurantId,
      email: cleanEmail,
      name: String(name).trim(),
      phone: String(phone || "").trim(),
      role: cleanRole,
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      createdBy: req.user.email || req.user.uid,
      updatedAt: FieldValue.serverTimestamp()
    };
    await db.doc(`restaurants/${restaurantId}/users/${docId}`).set(staffPayload, { merge: true });
    await db.doc(`restaurantStaff/${userRecord.uid}`).set(staffPayload, { merge: true });
    await db.collection("auditLogs").add({
      restaurantId,
      action: "staff_created",
      performedBy: req.user.email || req.user.uid,
      role: "owner",
      details: { staffUid: userRecord.uid, email: cleanEmail, role: cleanRole },
      createdAt: FieldValue.serverTimestamp()
    });
    res.json({ ok: true, success: true, uid: userRecord.uid, staff: { ...staffPayload, createdAt: null, updatedAt: null } });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, error: error.message || "Could not create staff." });
  }
});

// Only restaurant owner/admin may deactivate, reactivate or delete staff (stricter than
// assertRestaurantAccess, which also allows "manager" for read/operational routes).
async function assertOwnerOrAdminAccess(uid, restaurantId, user = {}) {
  const restaurant = await assertRestaurantAccess(uid, restaurantId, user);
  const data = restaurant.data() || {};
  const ownerUid = data.ownerUid || data.adminUid || data.uid || "";
  const uidFields = [ownerUid, data.createdByUid, data.adminUserId, data.userId].map(value => String(value || ""));
  if (uid && uidFields.includes(String(uid))) return restaurant;

  const loggedInEmail = lowerEmail(user.email);
  const directEmails = [data.ownerEmail, data.adminEmail, data.email, data.createdByEmail].map(lowerEmail).filter(Boolean);
  if (loggedInEmail && directEmails.includes(loggedInEmail)) return restaurant;
  if (emailListIncludes(data.adminEmails, loggedInEmail)) return restaurant;

  const db = getFirestore();
  const docIdsToCheck = [...new Set([String(restaurantId || "").trim(), restaurant.id].filter(Boolean))];
  for (const docId of docIdsToCheck) {
    const memberships = await db.collection(`restaurants/${docId}/users`).where("uid", "==", uid).limit(1).get();
    const role = String(memberships.docs[0]?.data()?.role || "").toLowerCase();
    if (["admin", "owner"].includes(role)) return restaurant;
  }
  throw accessDeniedError({ reason: "owner_or_admin_required" });
}
/* May this business change the LOGIN of this account (password, disable, delete), or only its own staff record?
   An owner can edit their own staff list directly, so a uid appearing there proves nothing. restaurantStaff is written only by
   this server, when it created the login for that business, and is closed to every browser. */
async function managesLogin(db, restaurantId, uid) {
  const record = await db.doc(`restaurantStaff/${uid}`).get();
  return record.exists && String(record.data().restaurantId || "") === String(restaurantId);
}

async function findStaffDoc(db, restaurantId, uid) {
  const snap = await db.collection(`restaurants/${restaurantId}/users`).where("uid", "==", uid).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

// Edit an existing staff member. This deliberately looks the target up by uid
// and writes back to THAT SAME document (staffDoc.ref) rather than deriving a
// document id from the email: editing can therefore never create a second,
// duplicate staff record, even if the name or role changes.
app.patch("/api/restaurants/:restaurantId/staff/:uid", verifyAdmin, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || "").trim();
    const targetUid = String(req.params.uid || "").trim();
    if (!restaurantId || !targetUid) return res.status(400).json({ ok: false, error: "restaurantId and uid are required." });
    await assertOwnerOrAdminAccess(req.user.uid, restaurantId, req.user);

    const db = getFirestore();
    const staffDoc = await findStaffDoc(db, restaurantId, targetUid);
    if (!staffDoc) return res.status(404).json({ ok: false, error: "Staff account not found." });
    const staffData = staffDoc.data() || {};
    const ownLogin = await managesLogin(db, restaurantId, targetUid);
    const currentRole = String(staffData.role || "").toLowerCase();

    // Owner/admin accounts are managed elsewhere; this route only edits staff.
    if (["owner", "admin"].includes(currentRole)) {
      return res.status(400).json({ ok: false, error: "Owner/admin accounts cannot be edited here." });
    }

    const { name, phone, role, status, permissions, assignedSection, assignedTable, kitchenAccess } = req.body || {};
    const update = { updatedAt: FieldValue.serverTimestamp(), updatedBy: req.user.email || req.user.uid };

    if (name !== undefined) {
      const cleanName = String(name || "").trim();
      if (cleanName.length < 2) return res.status(400).json({ ok: false, error: "Staff name is required." });
      update.name = cleanName;
    }
    if (phone !== undefined) {
      const cleanPhone = String(phone || "").trim();
      if (cleanPhone && cleanPhone.replace(/\D/g, "").length < 10) {
        return res.status(400).json({ ok: false, error: "Enter a valid phone number, or leave it empty." });
      }
      update.phone = cleanPhone;
    }
    if (role !== undefined) {
      const cleanRole = String(role || "").trim().toLowerCase();
      const editableRoles = new Set(["manager", "cashier", "kitchen", "waiter"]);
      // Promoting a staff account to owner/admin is never done from this route.
      if (["owner", "admin"].includes(cleanRole)) {
        return res.status(400).json({ ok: false, error: "Staff cannot be promoted to owner or admin here." });
      }
      // An unchanged legacy role is allowed through so editing a staff member
      // created under an older role set does not force a role change.
      if (!editableRoles.has(cleanRole) && cleanRole !== currentRole) {
        return res.status(400).json({ ok: false, error: "Invalid staff role." });
      }
      update.role = cleanRole;
    }
    if (permissions !== undefined) {
      if (!Array.isArray(permissions)) return res.status(400).json({ ok: false, error: "Permissions must be a list." });
      update.permissions = [...new Set(permissions.map(value => String(value || "").trim()).filter(Boolean))].slice(0, 40);
    }
    if (assignedSection !== undefined) update.assignedSection = String(assignedSection || "").trim().slice(0, 120);
    if (assignedTable !== undefined) update.assignedTable = String(assignedTable || "").trim().slice(0, 40);
    if (kitchenAccess !== undefined) update.kitchenAccess = kitchenAccess === true;

    if (status !== undefined) {
      const cleanStatus = String(status || "").trim().toLowerCase();
      if (!["active", "inactive"].includes(cleanStatus)) return res.status(400).json({ ok: false, error: "Status must be active or inactive." });
      if (targetUid === req.user.uid && cleanStatus === "inactive") {
        return res.status(400).json({ ok: false, error: "You cannot deactivate your own account." });
      }
      update.status = cleanStatus;
      update.isActive = cleanStatus === "active";
      const wasInactive = String(staffData.status || "").toLowerCase() === "inactive" || staffData.isActive === false;
      // Only touch the Auth account when the status actually changes, so an
      // ordinary name/phone edit never disturbs an active login.
      if (wasInactive !== (cleanStatus === "inactive")) {
        if (ownLogin) await getAuth().updateUser(targetUid, { disabled: cleanStatus === "inactive" });
        update[cleanStatus === "inactive" ? "deactivatedAt" : "reactivatedAt"] = FieldValue.serverTimestamp();
        update[cleanStatus === "inactive" ? "deactivatedBy" : "reactivatedBy"] = req.user.email || req.user.uid;
      }
    }

    if (ownLogin && update.name && update.name !== staffData.name) {
      try {
        await getAuth().updateUser(targetUid, { displayName: update.name });
      } catch (error) {
        if (error.code !== "auth/user-not-found") throw error;
      }
    }

    // Both copies of the staff record stay in step, exactly as create does.
    await staffDoc.ref.set(update, { merge: true });
    if (ownLogin) await db.doc(`restaurantStaff/${targetUid}`).set(update, { merge: true });
    await db.collection("auditLogs").add({
      restaurantId,
      action: "staff_updated",
      performedBy: req.user.email || req.user.uid,
      details: { staffUid: targetUid, email: staffData.email || "", changed: Object.keys(update).filter(key => !["updatedAt", "updatedBy"].includes(key)) },
      createdAt: FieldValue.serverTimestamp()
    });
    res.json({ ok: true, success: true, uid: targetUid });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, error: error.message || "Could not update staff." });
  }
});

app.post("/api/restaurants/:restaurantId/staff/:uid/deactivate", verifyAdmin, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || "").trim();
    const targetUid = String(req.params.uid || "").trim();
    if (!restaurantId || !targetUid) return res.status(400).json({ ok: false, error: "restaurantId and uid are required." });
    await assertOwnerOrAdminAccess(req.user.uid, restaurantId, req.user);
    if (targetUid === req.user.uid) return res.status(400).json({ ok: false, error: "You cannot deactivate your own account." });

    const db = getFirestore();
    const staffDoc = await findStaffDoc(db, restaurantId, targetUid);
    if (!staffDoc) return res.status(404).json({ ok: false, error: "Staff account not found." });
    const staffData = staffDoc.data();
    if (["owner", "admin"].includes(String(staffData.role || "").toLowerCase())) {
      return res.status(400).json({ ok: false, error: "Owner/admin accounts cannot be deactivated here." });
    }

    const ownLogin = await managesLogin(db, restaurantId, targetUid);
    if (ownLogin) await getAuth().updateUser(targetUid, { disabled: true });
    const update = {
      status: "inactive",
      isActive: false,
      deactivatedAt: FieldValue.serverTimestamp(),
      deactivatedBy: req.user.email || req.user.uid,
      updatedAt: FieldValue.serverTimestamp()
    };
    await staffDoc.ref.set(update, { merge: true });
    if (ownLogin) await db.doc(`restaurantStaff/${targetUid}`).set(update, { merge: true });
    await db.collection("auditLogs").add({
      restaurantId,
      action: "staff_deactivated",
      performedBy: req.user.email || req.user.uid,
      details: { staffUid: targetUid, email: staffData.email || "" },
      createdAt: FieldValue.serverTimestamp()
    });
    res.json({ ok: true, success: true });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, error: error.message || "Could not deactivate staff." });
  }
});

app.post("/api/restaurants/:restaurantId/staff/:uid/reactivate", verifyAdmin, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || "").trim();
    const targetUid = String(req.params.uid || "").trim();
    if (!restaurantId || !targetUid) return res.status(400).json({ ok: false, error: "restaurantId and uid are required." });
    await assertOwnerOrAdminAccess(req.user.uid, restaurantId, req.user);

    const db = getFirestore();
    const staffDoc = await findStaffDoc(db, restaurantId, targetUid);
    if (!staffDoc) return res.status(404).json({ ok: false, error: "Staff account not found." });
    const staffData = staffDoc.data();

    const ownLogin = await managesLogin(db, restaurantId, targetUid);
    if (ownLogin) await getAuth().updateUser(targetUid, { disabled: false });
    const update = {
      status: "active",
      isActive: true,
      reactivatedAt: FieldValue.serverTimestamp(),
      reactivatedBy: req.user.email || req.user.uid,
      updatedAt: FieldValue.serverTimestamp()
    };
    await staffDoc.ref.set(update, { merge: true });
    if (ownLogin) await db.doc(`restaurantStaff/${targetUid}`).set(update, { merge: true });
    await db.collection("auditLogs").add({
      restaurantId,
      action: "staff_reactivated",
      performedBy: req.user.email || req.user.uid,
      details: { staffUid: targetUid, email: staffData.email || "" },
      createdAt: FieldValue.serverTimestamp()
    });
    res.json({ ok: true, success: true });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, error: error.message || "Could not reactivate staff." });
  }
});

app.delete("/api/restaurants/:restaurantId/staff/:uid", verifyAdmin, async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || "").trim();
    const targetUid = String(req.params.uid || "").trim();
    if (!restaurantId || !targetUid) return res.status(400).json({ ok: false, error: "restaurantId and uid are required." });
    await assertOwnerOrAdminAccess(req.user.uid, restaurantId, req.user);
    if (targetUid === req.user.uid) return res.status(400).json({ ok: false, error: "You cannot delete your own account." });

    const db = getFirestore();
    const staffDoc = await findStaffDoc(db, restaurantId, targetUid);
    if (!staffDoc) return res.status(404).json({ ok: false, error: "Staff account not found." });
    const staffData = staffDoc.data();
    if (String(staffData.status || "").toLowerCase() !== "inactive") {
      return res.status(400).json({ ok: false, error: "Deactivate this staff member first, then permanently delete." });
    }
    const cleanEmail = lowerEmail(staffData.email);

    // Attendance/payroll are tracked in a separate Staff Master collection (name/phone based,
    // not linked to this login account by uid/email), so the one reliable operational-history
    // signal available here is whether this account billed/created any order.
    const ordersSnap = cleanEmail
      ? await db.collection("orders").where("createdBy", "==", cleanEmail).limit(1).get()
      : { empty: true };
    if (!ordersSnap.empty) {
      return res.status(400).json({
        ok: false,
        error: "This staff member has attendance, payroll or operational history and cannot be permanently deleted. You can deactivate the staff account instead."
      });
    }

    const ownLogin = await managesLogin(db, restaurantId, targetUid);
    await staffDoc.ref.delete();
    if (ownLogin) await db.doc(`restaurantStaff/${targetUid}`).delete();
    try {
      if (ownLogin) await getAuth().deleteUser(targetUid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
    await db.collection("auditLogs").add({
      restaurantId,
      action: "staff_deleted_permanently",
      performedBy: req.user.email || req.user.uid,
      details: { staffUid: targetUid, email: cleanEmail },
      createdAt: FieldValue.serverTimestamp()
    });
    res.json({ ok: true, success: true });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, error: error.message || "Could not delete staff." });
  }
});

/* =========================================================
   RAZORPAY — RECURRING SUBSCRIPTIONS

   Plans and subscriptions are created here, never in the browser.
   RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET exist only in
   backend env; the frontend only ever receives the public key id
   and a subscription id.

   The plan catalogue lives in Firestore (`subscriptionPlans`) and
   is readable by the client, because it is public pricing. Every
   WRITE goes through a Super Admin route here.
========================================================= */
const razorpayWebhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();

// Razorpay bills for a fixed number of cycles. These are the defaults used
// when Super Admin does not set one; a subscription simply renews for this
// many cycles before Razorpay stops charging.
const DEFAULT_TOTAL_COUNT = { monthly: 120, yearly: 10 };

function planCycleAmountPaise(planDoc, billingCycle) {
  const rupees = billingCycle === "yearly" ? planDoc.yearlyPrice : planDoc.monthlyPrice;
  const numeric = Number(rupees);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Math.round(numeric * 100);
}

function billingError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.safe = true;   // safe to show to the Super Admin who caused it
  return error;
}

// Razorpay plan ids look like plan_PabC12dEf34GhI. Checking the shape before
// calling out means a pasted price, URL or subscription id fails with a
// sentence the admin can act on instead of a Razorpay API error.
const RAZORPAY_PLAN_ID_SHAPE = /^plan_[A-Za-z0-9]{6,}$/;

const CYCLE_FIELDS = {
  monthly: { id: "razorpayMonthlyPlanId", amount: "razorpayMonthlyAmountPaise", mode: "razorpayMonthlyPlanMode", source: "razorpayMonthlyPlanSource", price: "monthlyPrice" },
  yearly:  { id: "razorpayYearlyPlanId",  amount: "razorpayYearlyAmountPaise",  mode: "razorpayYearlyPlanMode",  source: "razorpayYearlyPlanSource",  price: "yearlyPrice" }
};

/**
 * Checks a Razorpay plan id a Super Admin created in the Razorpay dashboard
 * and pasted in, BEFORE it is ever billed against.
 *
 * The fetch is the whole point. Test and live are separate universes, and a
 * plan id carries no marker of which one it belongs to — so the only way to
 * know a live plan id was not pasted into a test-key deployment is to ask
 * Razorpay, on the current keys, whether it exists. That same call also
 * returns the real period and amount, which is how a monthly id pasted into
 * the yearly box, or a plan that actually charges a different price from the
 * one being advertised, is caught here rather than on a customer's card.
 */
async function verifyRazorpayPlan(rawId, billingCycle) {
  const id = String(rawId || "").trim();
  if (!RAZORPAY_PLAN_ID_SHAPE.test(id)) {
    throw billingError(`"${id}" is not a Razorpay plan id. Plan ids start with "plan_" — copy it from Razorpay Dashboard → Subscriptions → Plans.`);
  }
  if (!razorpayReady) throw billingError("Razorpay is not configured on the server.", 503);

  let fetched;
  try {
    fetched = await razorpayClient.plans.fetch(id);
  } catch {
    // Deliberately not forwarding Razorpay's message: for a cross-mode id it
    // says only "id provided does not exist", which sends people hunting for
    // a typo in an id that is perfectly valid — in the other mode.
    throw billingError(
      `Razorpay does not recognise plan ${id} on the ${razorpayMode.toUpperCase()} keys this server is using. ` +
      `A plan created in ${razorpayMode === "live" ? "TEST" : "LIVE"} mode cannot be billed with ${razorpayMode.toUpperCase()} keys — ` +
      `create the plan in ${razorpayMode.toUpperCase()} mode and paste that id instead.`
    );
  }

  const period = String(fetched?.period || "").toLowerCase();
  const interval = Number(fetched?.interval || 1);
  const wanted = billingCycle === "yearly" ? "yearly" : "monthly";
  if (period !== wanted || interval !== 1) {
    throw billingError(
      `Plan ${id} bills every ${interval} ${period || "?"}, but it was entered as the ${wanted} plan id. ` +
      `Paste it into the ${period === "yearly" ? "yearly" : period === "monthly" ? "monthly" : "matching"} field, or create a plan with the right period.`
    );
  }

  const amountPaise = Number(fetched?.item?.amount || 0);
  if (!amountPaise) throw billingError(`Plan ${id} has no amount at Razorpay.`);
  const currency = String(fetched?.item?.currency || "INR").toUpperCase();
  if (currency !== "INR") throw billingError(`Plan ${id} is priced in ${currency}. Scan2Plate bills in INR.`);
  return { planId: id, amountPaise };
}

/**
 * Returns the Razorpay plan id to bill this Scan2Plate plan against for one
 * billing cycle.
 *
 * Razorpay plans are immutable — a plan's amount cannot be edited — so a real
 * price change requires a new Razorpay plan. Editing a plan's NAME, features
 * or description must not create one. We therefore remember the amount each
 * stored Razorpay plan was created for, and only act when the amount actually
 * differs. Existing subscribers keep billing on the plan they signed up to,
 * which is the correct behaviour for a price change.
 *
 * There are two ways a plan id gets here, and they are treated differently on
 * a price change:
 *
 *   manual — a Super Admin created the plan in the Razorpay dashboard and
 *            pasted its id. We NEVER silently replace one of these: quietly
 *            creating a second plan behind someone who is managing plans by
 *            hand would leave two plans for the same price and no sign of it.
 *            The save is rejected and they are told to paste the new id.
 *   auto   — we created it, so we may create the replacement too.
 */
async function ensureRazorpayPlan(planDoc, billingCycle, { manualId = "", allowCreate = true } = {}) {
  const cycle = billingCycle === "yearly" ? "yearly" : "monthly";
  const fields = CYCLE_FIELDS[cycle];
  const amountPaise = planCycleAmountPaise(planDoc, cycle);
  const pasted = String(manualId || "").trim();
  const existingId = String(planDoc[fields.id] || "").trim();
  const existingAmount = Number(planDoc[fields.amount] || 0);
  const existingMode = String(planDoc[fields.mode] || "").trim();
  const existingSource = String(planDoc[fields.source] || "").trim();

  // A pasted id is authoritative: verify it and make the advertised price
  // match what Razorpay will actually charge, or refuse.
  if (pasted && pasted !== existingId) {
    const verified = await verifyRazorpayPlan(pasted, cycle);
    if (amountPaise && amountPaise !== verified.amountPaise) {
      throw billingError(
        `Plan ${pasted} charges ₹${(verified.amountPaise / 100).toLocaleString("en-IN")} per ${cycle === "yearly" ? "year" : "month"}, ` +
        `but this plan advertises ₹${(amountPaise / 100).toLocaleString("en-IN")}. ` +
        `Razorpay plan amounts cannot be edited, so set the ${cycle} price to ₹${(verified.amountPaise / 100).toLocaleString("en-IN")} or use a different plan id.`
      );
    }
    return { planId: verified.planId, amountPaise: verified.amountPaise, created: false, source: "manual", mode: razorpayMode };
  }

  if (!amountPaise) return { planId: "", amountPaise: 0, created: false, source: "", mode: "" };

  if (existingId) {
    // A stored id from the other mode must never be billed against. This is
    // what makes switching a deployment between test and live keys fail
    // loudly at save time instead of at a customer's checkout.
    if (existingMode && existingMode !== razorpayMode && razorpayMode !== "unset") {
      throw billingError(
        `The stored ${cycle} plan id ${existingId} was configured for ${existingMode.toUpperCase()} mode, but this server now uses ${razorpayMode.toUpperCase()} keys. ` +
        `Create the ${cycle} plan in ${razorpayMode.toUpperCase()} mode and paste its id.`
      );
    }
    if (existingAmount === amountPaise) {
      return { planId: existingId, amountPaise, created: false, source: existingSource || "auto", mode: existingMode || razorpayMode };
    }
    if (existingSource === "manual") {
      throw billingError(
        `The ${cycle} price changed, but ${existingId} was entered by hand and Razorpay plan amounts cannot be edited. ` +
        `Create a new ${cycle} plan in Razorpay at ₹${(amountPaise / 100).toLocaleString("en-IN")} and paste its id, or restore the previous price.`
      );
    }
  }

  if (!allowCreate) {
    throw billingError(`No Razorpay ${cycle} plan is configured for "${safeString(planDoc.name, 80) || "this plan"}". Enter its Razorpay ${cycle} plan id in Super Admin → Subscription Plans.`);
  }
  if (!razorpayReady) throw billingError("Razorpay is not configured on the server.", 503);

  const created = await razorpayClient.plans.create({
    period: cycle === "yearly" ? "yearly" : "monthly",
    interval: 1,
    item: {
      name: `${safeString(planDoc.name, 80)} (${cycle})`,
      amount: amountPaise,
      currency: "INR",
      description: safeString(planDoc.description, 200) || `${safeString(planDoc.name, 80)} ${cycle} plan`
    },
    notes: { businessType: safeString(planDoc.businessType, 40), billingCycle: cycle }
  });
  return { planId: created.id, amountPaise, created: true, source: "auto", mode: razorpayMode };
}

/* ---------- Super Admin: plan catalogue ---------- */
app.post("/api/admin/plans", verifySuperAdmin, async (req, res) => {
  try {
    const { planId = "", name = "", businessType = "restaurant", businessTypes = [], description = "",
      monthlyPrice = 0, yearlyPrice = 0, features = {}, limits = {}, trialDays = 0,
      active = true, featured = false, displayOrder = 0, badgeText = "", gracePeriodDays = 7,
      totalCountMonthly = 0, totalCountYearly = 0,
      // Plan ids a Super Admin created in the Razorpay dashboard and pasted
      // in. Blank means "leave whatever is stored alone", which is what an
      // ordinary edit (rename, feature change) sends.
      razorpayMonthlyPlanId = "", razorpayYearlyPlanId = "",
      // Default true so existing callers keep the behaviour they had. Set
      // false to manage plans entirely by hand in the Razorpay dashboard.
      autoCreateRazorpayPlans = true } = req.body || {};

    if (!String(name).trim()) return res.status(400).json({ ok: false, error: "Plan name is required." });
    const monthly = Number(monthlyPrice) || 0;
    const yearly = Number(yearlyPrice) || 0;
    // A pasted Razorpay plan id carries its own amount, so a price left blank
    // is filled in from Razorpay below rather than rejected here.
    const hasManualPlanId = Boolean(String(razorpayMonthlyPlanId || "").trim() || String(razorpayYearlyPlanId || "").trim());
    if (monthly <= 0 && yearly <= 0 && !hasManualPlanId) {
      return res.status(400).json({ ok: false, error: "Set a monthly or yearly price, or enter a Razorpay plan id." });
    }

    const db = getFirestore();
    const ref = String(planId).trim()
      ? db.collection("subscriptionPlans").doc(String(planId).trim())
      : db.collection("subscriptionPlans").doc();
    const existing = (await ref.get()).data() || {};

    const draft = {
      ...existing,
      name: safeString(name, 80),
      // "all" is a real value (a global plan offered to every type), so it is
      // kept as-is; anything else is resolved through the shared registry, so
      // a plan can never be filed under a business type that does not exist.
      businessType: String(businessType).trim().toLowerCase() === "all" ? "all" : normalizeBusinessType(businessType),
      businessTypes: Array.isArray(businessTypes) ? businessTypes.map(v => String(v).trim().toLowerCase()).filter(Boolean) : [],
      description: safeString(description, 300),
      monthlyPrice: monthly,
      yearlyPrice: yearly
    };

    // Sync each cycle independently: a plan may be monthly-only or yearly-only.
    const manualIds = { monthly: String(razorpayMonthlyPlanId || "").trim(), yearly: String(razorpayYearlyPlanId || "").trim() };
    const sync = {};
    for (const cycle of ["monthly", "yearly"]) {
      const fields = CYCLE_FIELDS[cycle];
      const result = await ensureRazorpayPlan(draft, cycle, {
        manualId: manualIds[cycle],
        // A pasted id is always honoured. Auto-creation is only the fallback
        // for a cycle with no id, and can be switched off entirely.
        allowCreate: autoCreateRazorpayPlans !== false
      });
      if (!result.planId) continue;
      sync[fields.id] = result.planId;
      sync[fields.amount] = result.amountPaise;
      sync[fields.mode] = result.mode;
      sync[fields.source] = result.source;
      if (result.created) sync[`${cycle}PlanCreatedAt`] = FieldValue.serverTimestamp();
      // A manually entered id may set the price, when the plan was saved with
      // that cycle's price left blank.
      if (!Number(draft[fields.price]) && result.source === "manual") draft[fields.price] = Math.round(result.amountPaise / 100);
    }

    const payload = {
      ...draft,
      ...sync,
      features: features && typeof features === "object" ? features : {},
      limits: limits && typeof limits === "object" ? limits : {},
      trialDays: Math.max(0, Number(trialDays) || 0),
      gracePeriodDays: Math.max(0, Number(gracePeriodDays) || 0),
      totalCountMonthly: Math.max(0, Number(totalCountMonthly) || 0),
      totalCountYearly: Math.max(0, Number(totalCountYearly) || 0),
      active: active !== false,
      featured: featured === true,
      displayOrder: Number(displayOrder) || 0,
      badgeText: safeString(badgeText, 40),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: req.user.email || req.user.uid
    };
    if (!existing.createdAt) payload.createdAt = FieldValue.serverTimestamp();

    await ref.set(payload, { merge: true });
    res.json({
      ok: true, success: true, planId: ref.id,
      razorpayMonthlyPlanId: payload.razorpayMonthlyPlanId || "",
      razorpayYearlyPlanId: payload.razorpayYearlyPlanId || "",
      razorpayMode,
      monthlyPrice: payload.monthlyPrice,
      yearlyPrice: payload.yearlyPrice,
      createdRazorpayPlans: Object.keys(sync).filter(k => k.endsWith("PlanCreatedAt")).length
    });
  } catch (error) {
    console.error("admin/plans failed:", error.message);
    res.status(error.status || 500).json({ ok: false, error: error.safe ? error.message : (error.message || "Could not save the plan.") });
  }
});

/* ---------- Business owner: start a subscription ---------- */
app.post("/api/subscriptions/create", verifyAdmin, async (req, res) => {
  try {
    if (!razorpayReady) return res.status(503).json({ ok: false, error: "Payments are temporarily unavailable." });
    const { restaurantId = "", planId = "", billingCycle = "monthly", offerId = "", couponCode = "" } = req.body || {};
    const cycle = billingCycle === "yearly" ? "yearly" : "monthly";
    if (!restaurantId || !planId) return res.status(400).json({ ok: false, error: "restaurantId and planId are required." });
    const business = await assertRestaurantAccess(req.user.uid, restaurantId, req.user);

    const db = getFirestore();
    const planSnap = await db.collection("subscriptionPlans").doc(String(planId)).get();
    if (!planSnap.exists) return res.status(404).json({ ok: false, error: "Plan not found." });
    const plan = planSnap.data();
    if (plan.active === false) return res.status(400).json({ ok: false, error: "This plan is no longer available." });

    // BUSINESS TYPE ISOLATION.
    //
    // The client sends a planId, and until this check it was trusted to send
    // one meant for its own business type — so a hostel could be billed on a
    // restaurant's Razorpay plan by passing the id, and a mistyped id in the
    // UI would go through silently. The plan's own businessType is the
    // authority, matched against the BUSINESS RECORD's type (never the type
    // in the request body, which the caller controls).
    const businessType = businessTypeOfDoc(business.data());
    if (!planAppliesToBusinessType(plan, businessType)) {
      return res.status(403).json({
        ok: false,
        error: "This plan is not available for your business type.",
        code: "plan_business_type_mismatch"
      });
    }

    // MODE ISOLATION. A plan id stored under test keys cannot be billed with
    // live keys, and vice versa. Caught here so the owner sees a clear
    // message rather than a failed checkout.
    const storedMode = String(plan[CYCLE_FIELDS[cycle].mode] || "").trim();
    if (storedMode && razorpayMode !== "unset" && storedMode !== razorpayMode) {
      console.warn(`plan ${planId} is configured for ${storedMode} mode but the server uses ${razorpayMode} keys`);
      return res.status(409).json({
        ok: false,
        error: "This plan is not available right now. Please contact support.",
        code: "razorpay_mode_mismatch"
      });
    }

    // The Razorpay plan is resolved here, server-side, from the stored
    // catalogue — the client never chooses which plan id gets billed. No new
    // Razorpay plan is ever created on a customer's checkout: a plan that is
    // not configured is a Super Admin problem, not something to paper over by
    // inventing a plan mid-payment.
    const { planId: razorpayPlanId, amountPaise } = await ensureRazorpayPlan(plan, cycle, { allowCreate: false });
    if (!razorpayPlanId) return res.status(400).json({ ok: false, error: `This plan has no ${cycle} price.` });

    // The offer is re-validated here. A discount or bonus the client claims is
    // never trusted; only a live, matching offer is applied.
    let offer = null;
    if (offerId) {
      const offerSnap = await db.collection("offers").doc(String(offerId)).get();
      const candidate = offerSnap.exists ? { id: offerSnap.id, ...offerSnap.data() } : null;
      if (candidate && candidate.active !== false && offerMatches(candidate, String(planId), cycle, businessType)) {
        offer = candidate;
      }
    }

    // A typed coupon is re-checked here, never trusted from the browser. It
    // REPLACES the automatic offer rather than stacking with it.
    let couponOfferId = "";
    let razorpayOfferId = "";
    if (couponCode) {
      const check = await resolveCoupon(db, couponCode, { businessType, planId: String(planId), billingCycle: cycle });
      if (!check.ok) return res.status(400).json({ ok: false, error: check.reason, code: "coupon_rejected" });
      const listPrice = Math.round(amountPaise / 100);
      const effect = couponEffect(check.offer, listPrice);
      if (effect.kind === "free") {
        return res.status(400).json({ ok: false, error: "This coupon covers the full price - redeem it instead of paying.", code: "coupon_is_free" });
      }
      if (effect.kind === "unbacked") {
        // Charging full price while the page shows a discount is the one
        // outcome that is never acceptable.
        console.warn(`coupon ${check.offer.id} promises a discount with no razorpayOfferId; refusing rather than overcharging`);
        return res.status(400).json({ ok: false, error: "That coupon cannot be applied to this plan. Please contact support.", code: "coupon_unbacked" });
      }
      offer = check.offer;
      couponOfferId = check.offer.id;
      if (effect.kind === "offer") razorpayOfferId = effect.razorpayOfferId;
    }

    const trialDays = Math.max(0, Number(plan.trialDays) || 0);
    const startAt = trialDays > 0 ? Math.floor(Date.now() / 1000) + trialDays * 86400 : undefined;
    const totalCount = Number(cycle === "yearly" ? plan.totalCountYearly : plan.totalCountMonthly) || DEFAULT_TOTAL_COUNT[cycle];

    const subscriptionRef = db.collection("subscriptions").doc();
    const razorpaySubscription = await razorpayClient.subscriptions.create({
      plan_id: razorpayPlanId,
      total_count: totalCount,
      customer_notify: 1,
      // Razorpay applies the discount itself. A plan's amount is immutable, so
      // this is the only way a percentage actually comes off the charge.
      ...(razorpayOfferId ? { offer_id: razorpayOfferId } : {}),
      ...(startAt ? { start_at: startAt } : {}),
      notes: {
        scan2plateSubscriptionId: subscriptionRef.id,
        businessId: String(restaurantId),
        planId: String(planId),
        billingCycle: cycle
      }
    });

    const bonusMonths = Math.max(0, Number(offer?.bonusMonths || 0));
    const paidMonths = cycle === "yearly" ? 12 : 1;
    const startDate = startAt ? new Date(startAt * 1000) : new Date();

    const businessData = business.data() || {};
    await subscriptionRef.set({
      businessId: String(restaurantId),
      businessType,
      planId: String(planId),
      planName: plan.name || "",
      razorpaySubscriptionId: razorpaySubscription.id,
      razorpayPlanId,
      // Which Razorpay universe this subscription belongs to. Without it an
      // audit of a live-mode ledger cannot tell a real subscription from one
      // created while the deployment was pointed at test keys.
      razorpayMode,
      // "created" means the mandate was never approved — the customer closed
      // the checkout. It is not the same as a failed charge, and keeping them
      // apart is what makes an unconverted subscription readable later.
      status: trialDays > 0 ? "trial" : "created",
      billingCycle: cycle,
      amount: Math.round(amountPaise / 100),
      currency: "INR",
      paidMonths,
      bonusMonths,
      offerId: offer?.id || null,
      offerName: offer?.name || "",
      couponCode: couponOfferId ? normalizeCouponCode(offer?.code) : "",
      razorpayOfferId: razorpayOfferId || "",
      gracePeriodDays: Math.max(0, Number(plan.gracePeriodDays ?? 7)),
      startDate,
      // The billing period Razorpay reports. Filled in by the webhook on the
      // first charge; kept separate from endDate, which includes any bonus
      // months the offer granted and is therefore an ACCESS date, not a
      // billing one.
      currentPeriodStart: null,
      currentPeriodEnd: null,
      nextBillingDate: null,
      endDate: null,
      expiryDate: null,
      paymentId: null,
      // Who this subscription belongs to, captured at creation so the record
      // is auditable even if the business record is later edited.
      customer: {
        businessName: safeString(businessData.restaurantName || businessData.businessName || "", 120),
        email: safeString(businessData.ownerEmail || businessData.email || req.user.email || "", 120),
        phone: safeString(businessData.phone || businessData.ownerPhone || "", 20),
        uid: String(req.user.uid || "")
      },
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: req.user.email || req.user.uid
    });

    res.json({
      ok: true, success: true,
      publicKeyId: razorpayKeyId,
      subscriptionId: subscriptionRef.id,
      razorpaySubscriptionId: razorpaySubscription.id,
      amount: amountPaise,
      currency: "INR",
      bonusMonths,
      trialDays
    });
  } catch (error) {
    // The detail stays in the server log. A business owner cannot act on
    // "no Razorpay plan id is configured" — that is a Super Admin's job — so
    // they get a message that tells them what to do instead.
    console.error("subscriptions/create failed:", error.message);
    const notConfigured = error.safe && /not configured|plan id/i.test(error.message);
    res.status(error.status || 500).json({
      ok: false,
      error: notConfigured
        ? "This plan is not ready for purchase yet. Please contact Scan2Plate support."
        : "Could not start the subscription. Please try again.",
      ...(notConfigured ? { code: "plan_not_configured" } : {})
    });
  }
});

function businessTypeOfDoc(data = {}) {
  // Resolved through the shared registry so every spelling in existing data
  // ("Restaurant", "Street Vendor", "RestaurantAdmin") lands on one id, and a
  // record with no businessType reads as restaurant — the product was
  // restaurant-only before the field existed.
  return normalizeBusinessType(data.businessType || data.restaurantType || "");
}

/**
 * Is this plan on sale to this business type?
 *
 * Mirrors planAppliesTo() in public/js/subscription-core.js, which decides
 * what the owner is SHOWN. This is the one that decides what they can be
 * CHARGED for, so it is enforced server-side regardless of what the browser
 * sent.
 */
function planAppliesToBusinessType(plan = {}, businessType = "") {
  const type = normalizeBusinessType(businessType);
  const planType = String(plan.businessType || "").trim().toLowerCase();
  const subset = Array.isArray(plan.businessTypes)
    ? plan.businessTypes.map(value => normalizeBusinessType(value)).filter(Boolean)
    : [];
  // A global plan may be narrowed to a named subset of types.
  if (planType === "all" || planType === "") return subset.length ? subset.includes(type) : true;
  if (normalizeBusinessType(planType) === type) return true;
  return subset.includes(type);
}

// Server-side re-validation of an offer. The client may claim any offerId;
// only a live offer that genuinely matches this plan, cycle and business type
// is honoured, so a discount or bonus month can never be self-granted.
function offerMatches(offer, planId, billingCycle, businessType) {
  const now = Date.now();
  const start = offer.startDate ? new Date(offer.startDate).getTime() : null;
  const end = offer.endDate ? new Date(`${String(offer.endDate).slice(0, 10)}T23:59:59.999`).getTime() : null;
  if (start && now < start) return false;
  if (end && now > end) return false;
  const max = Number(offer.maxRedemptions);
  if (Number.isFinite(max) && max > 0 && Number(offer.redemptions || 0) >= max) return false;
  const offerType = String(offer.businessType || "").trim().toLowerCase();
  if (offerType && offerType !== "all" && normalizeBusinessType(offerType) !== normalizeBusinessType(businessType)) return false;
  // An offer with no planId applies to every plan for its business type.
  if (offer.planId && String(offer.planId) !== String(planId)) return false;
  const offerCycle = String(offer.billingCycle || "").trim().toLowerCase();
  if (offerCycle && offerCycle !== "any" && offerCycle !== billingCycle) return false;
  return true;
}

/**
 * Finds a coupon by the code a customer typed and re-checks every rule.
 *
 * Read fresh from Firestore each time: a coupon's redemption count and active
 * flag change while people are checking out, and a cached copy is how a
 * "one use only" code gets used twice.
 */
async function resolveCoupon(db, code, context) {
  const wanted = normalizeCouponCode(code);
  if (!wanted) return { ok: false, offer: null, reason: "Enter a coupon code." };
  // Coupon codes are stored normalised, but older rows and hand-edited ones
  // may not be, so the whole (small) coupon set is matched in memory rather
  // than queried by an exact string.
  const snap = await db.collection("offers").get();
  const offers = snap.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(isCouponOffer);
  return findCouponOffer(offers, wanted, context, new Date());
}

/**
 * What a coupon can actually do at Razorpay.
 *
 * A Razorpay plan's amount is immutable and a subscription bills its plan, so
 * we CANNOT simply charge 50% of a plan. There are exactly three honest
 * outcomes, and silently charging full price while showing a discount is not
 * one of them:
 *
 *   free   100% off. Razorpay cannot create a zero-rupee subscription, so this
 *          is not a payment at all — it is a grant, handled by /redeem.
 *   offer  A discount backed by a Razorpay Offer the Super Admin created and
 *          pasted in. Razorpay applies it to the real charge.
 *   bonus  Extra free months. Costs nothing at Razorpay because it extends
 *          access rather than changing the price.
 *
 * Anything else is a coupon that promises money off with no way to deliver it.
 */
function couponEffect(offer, listPrice) {
  const discount = discountAmount(offer, listPrice);
  if (listPrice > 0 && discount >= listPrice) return { kind: "free", discount: listPrice };
  const razorpayOfferId = String(offer?.razorpayOfferId || "").trim();
  if (discount > 0 && razorpayOfferId) return { kind: "offer", discount, razorpayOfferId };
  if (discount > 0) return { kind: "unbacked", discount };
  if (Number(offer?.bonusMonths || 0) > 0) return { kind: "bonus", discount: 0 };
  return { kind: "none", discount: 0 };
}

/* ---------- Business owner: check a coupon before paying ---------- */
app.post("/api/coupons/validate", verifyAdmin, async (req, res) => {
  try {
    const { restaurantId = "", planId = "", billingCycle = "monthly", code = "" } = req.body || {};
    const cycle = billingCycle === "yearly" ? "yearly" : "monthly";
    if (!restaurantId || !planId) return res.status(400).json({ ok: false, error: "restaurantId and planId are required." });
    const business = await assertRestaurantAccess(req.user.uid, restaurantId, req.user);
    const db = getFirestore();
    const planSnap = await db.collection("subscriptionPlans").doc(String(planId)).get();
    if (!planSnap.exists) return res.status(404).json({ ok: false, error: "Plan not found." });
    const plan = planSnap.data();

    const result = await resolveCoupon(db, code, {
      businessType: businessTypeOfDoc(business.data()), planId: String(planId), billingCycle: cycle
    });
    if (!result.ok) return res.json({ ok: false, error: result.reason });

    const listPrice = Math.round((planCycleAmountPaise(plan, cycle) || 0) / 100);
    const effect = couponEffect(result.offer, listPrice);
    if (effect.kind === "unbacked") {
      // Refused rather than quietly charging full price. The Super Admin is
      // told the same thing when saving, so this should not reach a customer.
      console.warn(`coupon ${result.offer.id} offers a discount with no razorpayOfferId and cannot be honoured`);
      return res.json({ ok: false, error: "That coupon cannot be applied to this plan. Please contact support." });
    }
    if (effect.kind === "none") return res.json({ ok: false, error: "That coupon gives no discount on this plan." });

    res.json({
      ok: true,
      offerId: result.offer.id,
      code: normalizeCouponCode(result.offer.code),
      kind: effect.kind,
      discount: effect.discount,
      payable: Math.max(0, listPrice - effect.discount),
      listPrice,
      bonusMonths: Math.max(0, Number(result.offer.bonusMonths || 0)),
      offerText: safeString(result.offer.offerText || result.offer.name || "", 120),
      // A free coupon is redeemed, not paid for. The browser needs to know
      // which button to show.
      free: effect.kind === "free"
    });
  } catch (error) {
    console.error("coupons/validate failed:", error.message);
    res.status(error.status || 500).json({ ok: false, error: "Could not check that coupon." });
  }
});

/* ---------- Business owner: redeem a 100% coupon (no payment) ---------- */
app.post("/api/subscriptions/redeem", verifyAdmin, async (req, res) => {
  try {
    const { restaurantId = "", planId = "", billingCycle = "monthly", code = "" } = req.body || {};
    const cycle = billingCycle === "yearly" ? "yearly" : "monthly";
    if (!restaurantId || !planId || !code) return res.status(400).json({ ok: false, error: "restaurantId, planId and code are required." });
    const business = await assertRestaurantAccess(req.user.uid, restaurantId, req.user);
    const businessType = businessTypeOfDoc(business.data());

    const db = getFirestore();
    const planSnap = await db.collection("subscriptionPlans").doc(String(planId)).get();
    if (!planSnap.exists) return res.status(404).json({ ok: false, error: "Plan not found." });
    const plan = planSnap.data();
    if (plan.active === false) return res.status(400).json({ ok: false, error: "This plan is no longer available." });
    if (!planAppliesToBusinessType(plan, businessType)) {
      return res.status(403).json({ ok: false, error: "This plan is not available for your business type.", code: "plan_business_type_mismatch" });
    }

    const listPrice = Math.round((planCycleAmountPaise(plan, cycle) || 0) / 100);
    const check = await resolveCoupon(db, code, { businessType, planId: String(planId), billingCycle: cycle });
    if (!check.ok) return res.status(400).json({ ok: false, error: check.reason });
    const effect = couponEffect(check.offer, listPrice);
    // This route grants access for nothing, so it accepts ONLY a coupon that
    // genuinely covers the whole price. A partial discount must go through
    // Razorpay and actually be paid.
    if (effect.kind !== "free") {
      return res.status(400).json({ ok: false, error: "That coupon requires payment. Please use the payment option." });
    }

    const offerRef = db.collection("offers").doc(check.offer.id);
    const subscriptionRef = db.collection("subscriptions").doc();
    const paidMonths = cycle === "yearly" ? 12 : 1;
    const bonusMonths = Math.max(0, Number(check.offer.bonusMonths || 0));
    const startDate = new Date();
    const endDate = addMonthsUtc(addMonthsUtc(startDate, paidMonths), bonusMonths);
    const businessData = business.data() || {};

    // The redemption count is claimed in a transaction. Two people typing the
    // last use of a one-use code at the same moment must not both get it.
    await db.runTransaction(async tx => {
      const fresh = await tx.get(offerRef);
      if (!fresh.exists || fresh.data().active === false) throw billingError("That coupon is no longer active.");
      const data = fresh.data();
      const max = Number(data.maxRedemptions);
      const used = Number(data.redemptions || 0);
      if (Number.isFinite(max) && max > 0 && used >= max) throw billingError("That coupon has been fully claimed.");
      tx.update(offerRef, { redemptions: used + 1, updatedAt: FieldValue.serverTimestamp() });
      tx.set(subscriptionRef, {
        businessId: String(restaurantId),
        businessType,
        planId: String(planId),
        planName: plan.name || "",
        razorpaySubscriptionId: "",
        razorpayPlanId: "",
        razorpayMode,
        // No money moved, so this is never "charged". It is granted, and the
        // record says so plainly for anyone auditing revenue later.
        status: "active",
        grantedByCoupon: true,
        couponCode: normalizeCouponCode(check.offer.code),
        billingCycle: cycle,
        amount: 0,
        listPrice,
        currency: "INR",
        paidMonths,
        bonusMonths,
        offerId: check.offer.id,
        offerName: check.offer.name || "",
        gracePeriodDays: Math.max(0, Number(plan.gracePeriodDays ?? 7)),
        startDate,
        currentPeriodStart: startDate,
        currentPeriodEnd: endDate,
        nextBillingDate: null,
        endDate,
        expiryDate: endDate,
        paymentId: null,
        customer: {
          businessName: safeString(businessData.restaurantName || businessData.businessName || "", 120),
          email: safeString(businessData.ownerEmail || businessData.email || req.user.email || "", 120),
          phone: safeString(businessData.phone || businessData.ownerPhone || "", 20),
          uid: String(req.user.uid || "")
        },
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        createdBy: req.user.email || req.user.uid
      });
    });

    // No webhook is coming, so access is mirrored onto the business here —
    // the same fields the webhook writes, so both Super Admin screens and the
    // existing login checks read it identically.
    const iso = endDate.toISOString().slice(0, 10);
    await business.ref.set({
      subscriptionStatus: "active",
      subscriptionPlanId: String(planId),
      status: "active",
      planExpiryDate: iso,
      expiryDate: iso,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    console.log(`coupon ${check.offer.id} redeemed by ${restaurantId} for ${plan.name || planId} (${cycle})`);
    res.json({ ok: true, success: true, subscriptionId: subscriptionRef.id, status: "active", endDate: iso, months: paidMonths + bonusMonths });
  } catch (error) {
    console.error("subscriptions/redeem failed:", error.message);
    res.status(error.status || 500).json({ ok: false, error: error.safe ? error.message : "Could not redeem that coupon." });
  }
});

/* ---------- Business owner: cancel ---------- */
app.post("/api/subscriptions/:subscriptionId/cancel", verifyAdmin, async (req, res) => {
  try {
    if (!razorpayReady) return res.status(503).json({ ok: false, error: "Payments are temporarily unavailable." });
    const db = getFirestore();
    const ref = db.collection("subscriptions").doc(String(req.params.subscriptionId || ""));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ ok: false, error: "Subscription not found." });
    const subscription = snap.data();
    await assertRestaurantAccess(req.user.uid, subscription.businessId, req.user);

    const atCycleEnd = req.body?.immediate === true ? 0 : 1;
    if (subscription.razorpaySubscriptionId) {
      try {
        await razorpayClient.subscriptions.cancel(subscription.razorpaySubscriptionId, { cancel_at_cycle_end: atCycleEnd });
      } catch (error) {
        // Already cancelled at Razorpay is not a failure — fall through and
        // record it locally so the two sides agree.
        if (!/already|not.*active/i.test(error.message || "")) throw error;
      }
    }
    await ref.set({
      status: "cancelled",
      cancelAtCycleEnd: atCycleEnd === 1,
      cancelledAt: FieldValue.serverTimestamp(),
      cancelledBy: req.user.email || req.user.uid,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ ok: true, success: true, cancelAtCycleEnd: atCycleEnd === 1 });
  } catch (error) {
    console.error("subscriptions/cancel failed:", error.message);
    res.status(error.status || 500).json({ ok: false, error: "Could not cancel the subscription." });
  }
});

/* ---------- Razorpay webhook ---------- */
const RAZORPAY_EVENT_STATUS = {
  "subscription.activated": "active",
  "subscription.charged": "active",
  // The mandate was approved but nothing has been charged yet. Distinct from
  // "created" (checkout abandoned) and from "payment_failed" (a charge was
  // attempted and declined) — three very different things to find in an audit.
  "subscription.authenticated": "authenticated",
  "subscription.pending": "payment_failed",
  "subscription.halted": "halted",
  "subscription.cancelled": "cancelled",
  "subscription.paused": "paused",
  "subscription.resumed": "active",
  "subscription.completed": "expired"
};

// Out-of-order delivery guard: these states are only ever written to a
// subscription that has not already settled into one of the states below.
const PRE_ACTIVE = new Set(["created", "authenticated", "pending"]);
const SETTLED = new Set(["active", "cancelled", "expired", "halted", "paused", "payment_failed"]);

function addMonthsUtc(date, months) {
  const result = new Date(date.getTime());
  const day = result.getDate();
  result.setMonth(result.getMonth() + Number(months || 0));
  if (result.getDate() < day) result.setDate(0);
  return result;
}

app.post("/api/webhooks/razorpay", async (req, res) => {
  try {
    if (!razorpayWebhookSecret) {
      console.warn("Razorpay webhook received but RAZORPAY_WEBHOOK_SECRET is not set.");
      return res.status(503).json({ ok: false, error: "Webhook not configured." });
    }
    if (!adminReady) return res.status(503).json({ ok: false, error: firebaseAdminError });

    // Verify against the exact bytes Razorpay sent.
    const signature = String(req.headers["x-razorpay-signature"] || "");
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const expected = crypto.createHmac("sha256", razorpayWebhookSecret).update(raw).digest("hex");
    const valid = signature.length === expected.length
      && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    if (!valid) return res.status(400).json({ ok: false, error: "Invalid signature." });

    const event = req.body || {};
    const eventName = String(event.event || "");
    // Razorpay delivers at least once. The event id is the idempotency key:
    // a replayed delivery finds the marker and does nothing.
    const eventId = String(req.headers["x-razorpay-event-id"] || event.id || `${eventName}-${event.created_at || ""}`);

    const db = getFirestore();
    const eventRef = db.collection("subscriptionEvents").doc(eventId.replace(/[^\w.-]/g, "_"));
    const already = await eventRef.get();
    if (already.exists && already.data()?.processed === true) {
      return res.json({ ok: true, duplicate: true });
    }

    const entity = event.payload?.subscription?.entity || null;
    const payment = event.payload?.payment?.entity || null;
    const razorpaySubscriptionId = entity?.id || payment?.subscription_id || "";

    let subscriptionDocId = "", matchedSub = null;
    if (razorpaySubscriptionId) {
      const matches = await db.collection("subscriptions").where("razorpaySubscriptionId", "==", razorpaySubscriptionId).limit(1).get();
      if (!matches.empty) {
        const doc = matches.docs[0];
        subscriptionDocId = doc.id;
        const current = doc.data();
        matchedSub = current;
        const status = RAZORPAY_EVENT_STATUS[eventName] || null;
        const update = { updatedAt: FieldValue.serverTimestamp(), lastEvent: eventName, lastEventAt: FieldValue.serverTimestamp() };

        // Never let a late-arriving earlier event walk an active
        // subscription backwards. Razorpay delivers at least once and not
        // necessarily in order, so a delayed "authenticated" can land after
        // "activated"; applying it would blank out a paid subscription.
        if (status && !(PRE_ACTIVE.has(status) && SETTLED.has(String(current.status || "")))) {
          update.status = status;
        }
        if (eventName === "subscription.charged" || eventName === "subscription.activated") {
          const startedAt = entity?.current_start ? new Date(entity.current_start * 1000) : new Date();
          const nextAt = entity?.current_end ? new Date(entity.current_end * 1000) : null;
          update.startDate = current.startDate || startedAt;
          if (nextAt) update.nextBillingDate = nextAt;
          update.paymentFailedAt = null;
          // The billing period exactly as Razorpay reports it. Kept separate
          // from endDate below, which is an ACCESS date.
          update.currentPeriodStart = startedAt;
          if (nextAt) update.currentPeriodEnd = nextAt;
          // Access runs to the end of the paid period plus any bonus months
          // the offer granted. The bonus never changes the billing date above.
          const base = nextAt || addMonthsUtc(startedAt, Number(current.paidMonths || 1));
          update.endDate = addMonthsUtc(base, Number(current.bonusMonths || 0));
          update.expiryDate = update.endDate;
          if (eventName === "subscription.charged" && payment?.amount) {
            update.lastPaymentAmount = Math.round(Number(payment.amount) / 100);
            update.lastPaymentId = payment.id || "";
            update.paymentId = payment.id || "";
            update.lastPaidAt = FieldValue.serverTimestamp();
          }
        }
        if (eventName === "subscription.pending" || eventName === "payment.failed") {
          update.status = "payment_failed";
          if (!current.paymentFailedAt) update.paymentFailedAt = FieldValue.serverTimestamp();
        }
        if (eventName === "subscription.cancelled") update.cancelledAt = FieldValue.serverTimestamp();

        await doc.ref.set(update, { merge: true });

        // Mirror the status onto the business record so existing access checks
        // (admin.js / login.js read subscriptionStatus + planExpiryDate) keep
        // working unchanged.
        if (current.businessId) {
          const businessSnap = await findRestaurantDocByBusinessId(current.businessId);
          if (businessSnap) {
            const effective = update.status || current.status;
            const mirror = {
              subscriptionStatus: ["active", "trial"].includes(effective) ? "active" : effective,
              subscriptionPlanId: current.planId || "",
              updatedAt: FieldValue.serverTimestamp()
            };
            const endDate = update.endDate || null;
            if (endDate) {
              const iso = endDate.toISOString().slice(0, 10);
              mirror.planExpiryDate = iso;
              mirror.expiryDate = iso;
            }
            if (["active", "trial"].includes(effective)) mirror.status = "active";
            await businessSnap.ref.set(mirror, { merge: true });
          }
        }
      }
    }

    // A recurring charge is real money: record it for a GST invoice. Throwing here is deliberate: a non-2xx makes Razorpay retry the event.
    if (eventName === "subscription.charged" && payment?.id && Number(payment.amount) > 0) {
      const day = ms => (ms ? invoiceTodayIST(new Date(ms)) : "");
      await queuePayment(db, FieldValue, {
        paymentId: payment.id, source: "subscription", amountPaise: Number(payment.amount), businessId: matchedSub?.businessId || "", subscriptionId: subscriptionDocId,
        billingCycle: matchedSub?.billingCycle || "", periodStart: day(entity?.current_start * 1000), periodEnd: day(entity?.current_end * 1000), paymentDate: day((payment.created_at || 0) * 1000) || invoiceTodayIST(),
        recipient: { name: payment.notes?.restaurantName || "", email: payment.email || "", phone: payment.contact || "" }
      });
    }

    await eventRef.set({
      eventId,
      event: eventName,
      razorpaySubscriptionId,
      subscriptionId: subscriptionDocId,
      matched: Boolean(subscriptionDocId),
      processed: true,
      receivedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    // 2xx tells Razorpay the event is handled and must not be retried.
    res.json({ ok: true, event: eventName, matched: Boolean(subscriptionDocId) });
  } catch (error) {
    console.error("razorpay webhook failed:", error.message);
    // A non-2xx asks Razorpay to retry, which is what we want on a real fault.
    res.status(500).json({ ok: false, error: "Webhook processing failed." });
  }
});

/* =========================================================
   RAZORPAY — SUBSCRIPTION CHECKOUT
   Frontend only ever sees the public key ID. Amount is always
   recomputed server-side from SUBSCRIPTION_PLANS, never trusted
   from the client. Payment success is decided by server-side
   signature verification, not the Razorpay checkout callback alone.
========================================================= */
app.post("/api/subscriptions/create-order", rateLimit({ name: "sub-create-order", max: 10 }), async (req, res) => {
  try {
    if (!razorpayReady) return res.status(503).json({ success: false, error: "Payments are temporarily unavailable. Please try again shortly." });
    if (!adminReady) return res.status(503).json({ success: false, error: firebaseAdminError });

    const { restaurantName = "", ownerName = "", phone = "", email = "", city = "", planId = "scan2plate-complete", billingCycle = "monthly" } = req.body || {};
    const cleanEmail = lowerEmail(email);
    const cleanPhone = String(phone || "").replace(/\D/g, "");
    if (!String(restaurantName).trim() || !String(ownerName).trim() || !cleanEmail || cleanPhone.length < 10 || !String(city).trim()) {
      return res.status(400).json({ success: false, error: "Please fill in every field with a valid phone number and email address." });
    }
    const amount = subscriptionAmountPaise(planId, billingCycle);
    if (!amount) return res.status(400).json({ success: false, error: "Invalid plan selected." });

    const db = getFirestore();
    const signupRef = db.collection("subscriptionSignups").doc();
    const razorpayOrder = await razorpayClient.orders.create({
      amount,
      currency: "INR",
      receipt: signupRef.id,
      notes: { restaurantName: safeString(restaurantName, 120), city: safeString(city, 80), planId, billingCycle }
    });

    await signupRef.set({
      restaurantName: safeString(restaurantName, 120),
      ownerName: safeString(ownerName, 120),
      phone: cleanPhone,
      email: cleanEmail,
      city: safeString(city, 80),
      planId,
      billingCycle,
      orderSource: "subscription",
      amount,
      currency: "INR",
      razorpayOrderId: razorpayOrder.id,
      razorpayPaymentId: null,
      status: "pending_payment",
      signatureVerified: false,
      createdAt: FieldValue.serverTimestamp(),
      paidAt: null,
      failedAt: null
    });

    res.json({ success: true, publicKeyId: razorpayKeyId, amount, currency: "INR", razorpayOrderId: razorpayOrder.id });
  } catch (error) {
    // Razorpay answers 401 when the key id or secret on this server is wrong (or from the other mode). That is a server
    // configuration fault, not something the customer can fix, so say so plainly and log it for the operator.
    if (Number(error?.statusCode) === 401) {
      console.error("subscriptions/create-order: Razorpay rejected this server's key id/secret. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.");
      return res.status(401).json({ success: false, error: "Payments are not set up correctly on our side. Please contact support." });
    }
    console.error("subscriptions/create-order failed:", error.message);
    res.status(500).json({ success: false, error: "Could not start checkout. Please try again." });
  }
});

app.post("/api/subscriptions/verify-payment", rateLimit({ name: "sub-verify", max: 20 }), async (req, res) => {
  try {
    if (!razorpayReady) return res.status(503).json({ success: false, error: "Payments are temporarily unavailable." });
    if (!adminReady) return res.status(503).json({ success: false, error: firebaseAdminError });

    const { razorpay_order_id = "", razorpay_payment_id = "", razorpay_signature = "" } = req.body || {};
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, error: "Missing payment verification fields." });
    }

    const db = getFirestore();
    const signupSnap = await db.collection("subscriptionSignups").where("razorpayOrderId", "==", razorpay_order_id).limit(1).get();
    if (signupSnap.empty) return res.status(404).json({ success: false, error: "Order not found." });
    const signupDoc = signupSnap.docs[0];
    const signup = signupDoc.data();

    // Idempotency: a repeated/duplicate callback for an already-verified payment is a no-op.
    const queueSignupInvoice = async () => {
      try {
        await queuePayment(db, FieldValue, { paymentId: razorpay_payment_id, source: "signup", amountPaise: Number(signup.amount), billingCycle: signup.billingCycle || "monthly", recipient: { name: signup.restaurantName, email: signup.email, phone: signup.phone, city: signup.city } });
      } catch (error) { console.error("could not record the payment for invoicing:", razorpay_payment_id, error.message); }
    };
    if (signup.status === "paid" && signup.razorpayPaymentId === razorpay_payment_id) {
      await queueSignupInvoice();                    // idempotent: heals a first attempt that failed
      return res.json({ success: true, alreadyProcessed: true });
    }

    const expectedSignature = crypto.createHmac("sha256", razorpayKeySecret).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest("hex");
    const signatureValid = expectedSignature.length === String(razorpay_signature).length
      && crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(String(razorpay_signature)));
    if (!signatureValid) {
      await signupDoc.ref.set({ status: "payment_failed", signatureVerified: false, failedAt: FieldValue.serverTimestamp() }, { merge: true });
      return res.status(400).json({ success: false, error: "Payment verification failed." });
    }

    await signupDoc.ref.set({
      status: "paid",
      signatureVerified: true,
      razorpayPaymentId: razorpay_payment_id,
      paidAt: FieldValue.serverTimestamp()
    }, { merge: true });
    await queueSignupInvoice();

    res.json({ success: true });
  } catch (error) {
    console.error("subscriptions/verify-payment failed:", error.message);
    res.status(500).json({ success: false, error: "Could not verify payment." });
  }
});

app.get("/api/ocr/status", (_, res) => {
  const ocrConfigured = Boolean(ocrKey());
  const ready = adminReady && ocrConfigured;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    endpointReachable: true,
    validResponse: true,
    status: ready ? "ready" : "unavailable",
    ocrConfigured,
    reason: !adminReady
      ? firebaseAdminError
      : !ocrConfigured
        ? missingOcrKeyMessage()
        : ""
  });
});
app.get("/api/ocr/test", async (_, res) => {
  const key = String(process.env.OCR_SPACE_API_KEY || "").trim();
  if (!key) return res.json({ connected: false, error: "OCR_SPACE_API_KEY missing" });
  try {
    const response = await testOcrSpaceConnection();
    const bodyText = await response.text();
    let result = null;
    try { result = bodyText ? JSON.parse(bodyText) : {}; } catch {
      return res.json({
        connected: false,
        error: "OCR provider HTTP error",
        status: response.status,
        bodyPreview: bodyText.slice(0, 300)
      });
    }
    if (!response.ok) {
      return res.json({
        connected: false,
        error: "OCR provider HTTP error",
        status: response.status,
        bodyPreview: bodyText.slice(0, 300)
      });
    }
    if (result.IsErroredOnProcessing || result.OCRExitCode !== 1 || !Array.isArray(result.ParsedResults)) {
      return res.json({
        connected: false,
        error: "OCR Space test failed",
        ocrExitCode: result.OCRExitCode || null,
        errorMessage: result.ErrorMessage || result.ErrorDetails || result.error || null,
        raw: result
      });
    }
    res.json({ connected: true, message: "OCR Space connected", ocrExitCode: result.OCRExitCode });
  } catch (error) {
    res.json({
      connected: false,
      error: "OCR provider HTTP error",
      status: error.status || null,
      bodyPreview: error.message || "OCR provider request failed"
    });
  }
});
app.post("/api/ocr/parse", verifyAdmin, express.json({ limit: "1mb" }), async (req, res) => {
  const { restaurantId, rawText = "" } = req.body || {};
  try {
    if (!restaurantId) return res.status(400).json({ error: "restaurantId is required." });
    await assertRestaurantAccess(req.user.uid, restaurantId, req.user);
    if (!String(rawText).trim()) return res.status(422).json({ error: "Raw OCR text is empty." });
    const parsed = parseBillText(rawText);
    debugOcr("parse", { rawTextLength: rawText.length, parsedItemCount: parsed.items.length, parseWarnings: parsed.parseWarnings.length });
    res.json({ ...parsed, billNo: parsed.billNumber, date: parsed.billDate, total: parsed.grandTotal });
  } catch (error) { res.status(422).json({ error: error.message || "OCR parse failed." }); }
});
app.post("/notify-order", rateLimit({ name: "notify-order", max: 30 }), async (req, res) => {
  try {
    if (!adminReady) return res.status(503).json({ success: false, error: firebaseAdminError });
    const { orderId, status, etaMinutes, billUrl } = req.body || {};
    const cleanOrderId = String(orderId || "").trim();
    if (!cleanOrderId) return res.status(400).json({ success: false, error: "orderId is required." });

    // Recipients come from the stored order and the restaurant's own settings,
    // never from the request body. Otherwise this endpoint is a free WhatsApp
    // relay to any number, billed to the platform's Twilio account.
    const db = getFirestore();
    const orderSnap = await db.collection("orders").where("orderId", "==", cleanOrderId).limit(1).get();
    if (orderSnap.empty) return res.status(404).json({ success: false, error: "Order not found." });
    const order = orderSnap.docs[0].data();
    const restaurantId = String(order.restaurantId || "");
    const settingsSnap = restaurantId ? await db.doc(`restaurants/${restaurantId}/settings/general`).get() : null;
    const settings = settingsSnap?.exists ? settingsSnap.data() : {};
    const items = Array.isArray(order.items) ? order.items : [];
    const itemLine = items.map(item => `${safeString(item.name, 60)} x ${Number(item.qty || item.quantity || 0)}`).join(", ");
    const location = order.tokenNumber ? `Token: #${order.tokenNumber}` : `Table: ${order.tableNo || "-"}`;
    const restaurantName = settings.restaurantName || order.restaurantName || "";
    const body = ["🍽️ Order Update", restaurantName && `Restaurant: ${restaurantName}`, `Order: ${cleanOrderId}`, location, `Customer: ${order.customerName || "Guest"}`, itemLine && `Items: ${itemLine}`, order.grandTotal != null && `Total: ₹${order.grandTotal}`, status && `Status: ${safeString(status, 40)}`, etaMinutes && `ETA: ${Number(etaMinutes) || 0} min`, billUrl && /^https:\/\/scan2plate\.com\//.test(String(billUrl)) && `Bill: ${billUrl}`].filter(Boolean).join("\n");
    res.json({ success: true, results: { kitchen: await sendMessage(settings.kitchenWhatsApp, body), customer: order.whatsappConsent === false ? { skipped: true, reason: "No consent" } : await sendMessage(order.customerPhone, body) } });
  } catch (error) { console.error("notify-order failed:", error.message); res.status(500).json({ success: false, error: "Could not send the notification." }); }
});
app.post("/api/restaurants/:restaurantId/logo", verifyAdmin, (req, res, next) => {
  logoUpload.fields([{ name: "logo", maxCount: 1 }, { name: "file", maxCount: 1 }, { name: "image", maxCount: 1 }])(req, res, error => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") return res.status(413).json({ success: false, ok: false, error: "Logo image must be 5MB or smaller." });
    return res.status(400).json({ ok: false, error: error.message || "Logo upload failed." });
  });
}, async (req, res) => {
  try {
    const restaurantIdParam = String(req.params.restaurantId || "").trim();
    const uploadedLogo = req.file || req.files?.logo?.[0] || req.files?.file?.[0] || req.files?.image?.[0] || null;
    console.info("[Logo Upload]", {
      restaurantId: restaurantIdParam,
      fileMimetype: uploadedLogo?.mimetype || "",
      fileSize: uploadedLogo?.size || 0
    });
    if (!restaurantIdParam) return res.status(400).json({ success: false, ok: false, error: "restaurantId missing" });
    if (!uploadedLogo) return res.status(400).json({ success: false, ok: false, error: "Logo file is required. Use form-data field logo, file, or image." });
    if (!String(uploadedLogo.mimetype || "").startsWith("image/")) return res.status(415).json({ success: false, ok: false, error: "Use an image logo file." });
    if (uploadedLogo.size > 5 * 1024 * 1024) return res.status(413).json({ success: false, ok: false, error: "Logo image must be 5MB or smaller." });
    if (!adminReady) return res.status(503).json({ success: false, ok: false, error: "FIREBASE_SERVICE_ACCOUNT missing on backend" });
    if (!storageBucketName) return res.status(503).json({ success: false, ok: false, error: "FIREBASE_STORAGE_BUCKET missing on backend" });

    const restaurantSnap = await findRestaurantDocByBusinessId(restaurantIdParam);
    if (!restaurantSnap) return res.status(404).json({ success: false, ok: false, error: "Restaurant not found", restaurantId: restaurantIdParam });
    console.info("[Logo Upload] restaurant found", { restaurantId: restaurantIdParam, documentId: restaurantSnap.id });

    const extensionFromName = String(uploadedLogo.originalname || "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
    const extension = ({ "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/svg+xml": "svg" })[String(uploadedLogo.mimetype || "").toLowerCase()] || extensionFromName || "jpg";
    const storagePath = `restaurants/${restaurantIdParam}/logo/logo-${Date.now()}.${extension}`;
    const bucket = getStorage().bucket(storageBucketName);
    const file = bucket.file(storagePath);
    let token = "";
    try {
      token = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
      await file.save(uploadedLogo.buffer, {
        metadata: {
          contentType: uploadedLogo.mimetype || "image/jpeg",
          metadata: {
            firebaseStorageDownloadTokens: token
          }
        },
        resumable: false
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        ok: false,
        error: "Firebase Storage logo upload failed",
        bucket: storageBucketName,
        details: error.message || "Storage upload failed",
        code: error.code || null
      });
    }
    const logoUrl = `https://firebasestorage.googleapis.com/v0/b/${storageBucketName}/o/${encodeURIComponent(storagePath)}?alt=media&token=${token}`;
    await restaurantSnap.ref.set({
      restaurantLogoUrl: logoUrl,
      restaurantLogoStoragePath: storagePath,
      logoUrl,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, ok: true, restaurantId: restaurantIdParam, logoUrl, storagePath });
  } catch (error) {
    res.status(500).json({ success: false, ok: false, error: error.message || "Logo upload failed." });
  }
});
app.all("/api/restaurants/:restaurantId/logo", (_, res) => {
  res.status(405).json({ success: false, ok: false, error: "Use POST multipart/form-data with field logo, file, or image." });
});

async function scanSupplierBill(req, res) {
  let uploadedFile = null;
  let filetype = "";
  try {
    const { restaurantId, ocrText = "" } = req.body || {};
    uploadedFile = req.file || req.files?.file?.[0] || req.files?.bill?.[0] || req.files?.image?.[0] || req.files?.pdf?.[0];
    if (!restaurantId || !uploadedFile) return res.status(400).json({ success: false, error: "restaurantId and a bill image or PDF are required." });
    if (!allowedMimeTypes.has(uploadedFile.mimetype)) return res.status(415).json({ success: false, error: "Use a JPG, PNG, WEBP, or PDF bill.", filename: uploadedFile.originalname || "", mimetype: uploadedFile.mimetype || "" });
    await assertRestaurantAccess(req.user.uid, restaurantId, req.user);
    let text = ocrText;
    let rawOcr = null;
    if (!text && !ocrKey()) return res.status(503).json({ success: false, error: missingOcrKeyMessage() });
    if (!text) {
      filetype = getOcrFileType(uploadedFile);
      debugOcr("scan", { endpoint: "https://api.ocr.space/parse/image", fileName: uploadedFile.originalname, fileSize: uploadedFile.size, mimeType: uploadedFile.mimetype, filetype });
      const form = new FormData();
      form.append("apikey", ocrKey());
      form.append("language", "eng");
      form.append("isOverlayRequired", "false");
      form.append("detectOrientation", "true");
      form.append("scale", "true");
      form.append("OCREngine", "2");
      form.append("isTable", "true");
      form.append("filetype", filetype);
      form.append("file", new Blob([uploadedFile.buffer], { type: uploadedFile.mimetype || "image/jpeg" }), uploadedFile.originalname || "supplier_bill.jpg");
      rawOcr = await requestOcrSpace(form, "https://api.ocr.space/parse/image", { filetype, filename: uploadedFile.originalname, mimetype: uploadedFile.mimetype });
      text = (rawOcr.ParsedResults || []).map(row => row.ParsedText || "").join("\n");
    }
    if (!String(text).trim()) return res.status(422).json({ success: false, error: "OCR returned empty text. The bill may be too small, blurred, rotated, or unreadable.", filetype, filename: uploadedFile.originalname || "", mimetype: uploadedFile.mimetype || "" });
    let fileUrl = "";
    if (process.env.FIREBASE_STORAGE_BUCKET) {
      const objectName = `purchase-bills/${restaurantId}/${Date.now()}-${uploadedFile.originalname.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const file = getStorage().bucket(process.env.FIREBASE_STORAGE_BUCKET).file(objectName);
      await file.save(uploadedFile.buffer, { contentType: uploadedFile.mimetype, metadata: { firebaseStorageDownloadTokens: crypto.randomUUID() } });
      const token = (await file.getMetadata())[0].metadata.firebaseStorageDownloadTokens;
      fileUrl = `https://firebasestorage.googleapis.com/v0/b/${process.env.FIREBASE_STORAGE_BUCKET}/o/${encodeURIComponent(objectName)}?alt=media&token=${token}`;
    }
    const parsed = parseBillText(text);
    debugOcr("parsed", { rawTextLength: text.length, parsedItemCount: parsed.items.length, parseWarnings: parsed.parseWarnings.length });
    res.json({ success: true, file: { name: uploadedFile.originalname, mimeType: uploadedFile.mimetype, size: uploadedFile.size, fileUrl }, parsedText: text, parsedBill: parsed, rawOcr, ...parsed, billNo: parsed.billNumber, date: parsed.billDate, total: parsed.grandTotal, ocrConfigured: true });
  } catch (error) {
    const payload = {
      success: false,
      ...(error.ocr || {}),
      error: error.ocr?.error || error.message || "OCR scan failed",
      ocrExitCode: error.ocr?.OCRExitCode || error.ocr?.ocrExitCode || null,
      errorMessage: error.ocr?.ErrorMessage || error.ocr?.errorMessage || error.message || "OCR scan failed",
      filetype,
      filename: uploadedFile?.originalname || "",
      mimetype: uploadedFile?.mimetype || "",
      debug: error.debug || undefined
    };
    res.status(error.status || 422).json(payload);
  }
}
const uploadPurchaseBill = upload.fields([{ name: "file", maxCount: 1 }, { name: "bill", maxCount: 1 }, { name: "image", maxCount: 1 }, { name: "pdf", maxCount: 1 }]);
app.post("/api/ocr/scan", verifyAdmin, uploadPurchaseBill, scanSupplierBill);
// Keep this endpoint for already-deployed panels while all current panels use /api/ocr/scan.
app.post("/api/inventory/upload-bill", verifyAdmin, uploadPurchaseBill, scanSupplierBill);

async function saveReviewedPurchase(req, res) {
  try {
    const { restaurantId, supplierName = "", billNumber = "", billDate = "", taxAmount, gstTax, grandTotal, total, fileUrl = "", inventoryCollection = "inventory", items = [] } = req.body || {};
    if (!restaurantId) return res.status(400).json({ ok: false, error: "restaurantId is required." });
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ ok: false, error: "items must have at least 1 valid item." });
    await assertRestaurantAccess(req.user.uid, restaurantId, req.user);
    const safeInventoryCollection = inventoryCollection === "inventory_items" ? "inventory_items" : "inventory";
    const db = getFirestore();
    const preparedMap = new Map();

    for (const raw of items) {
      const itemName = String(raw.itemName || "").trim();
      const quantityRaw = Number(raw.quantity || 0);
      if (!itemName) throw new Error("itemName required for every reviewed item.");
      if (!Number.isFinite(quantityRaw) || quantityRaw <= 0) throw new Error(`quantity must be number > 0 for ${itemName}.`);
      const normalized = normalizeUnit(quantityRaw, raw.unit);
      const rate = Number(raw.rate ?? raw.unitPrice ?? 0);
      const amountRaw = Number(raw.amount ?? raw.totalPrice ?? 0);
      const amount = Number.isFinite(amountRaw) && amountRaw > 0 ? amountRaw : Number(normalized.quantity) * (Number.isFinite(rate) ? rate : 0);
      const key = `${normalizedName(itemName)}__${normalized.unit}`;
      const existing = preparedMap.get(key);
      const item = {
        itemName,
        normalizedName: normalizedName(itemName),
        quantity: Number(normalized.quantity),
        unit: normalized.unit,
        rate: Number.isFinite(rate) ? rate : 0,
        amount: Number.isFinite(amount) ? amount : 0,
        category: String(raw.category || "").trim(),
        supplierName: String(raw.supplierName || supplierName || "").trim()
      };
      if (existing) {
        existing.quantity += item.quantity;
        existing.amount += item.amount;
        existing.rate = item.rate || existing.rate;
      } else {
        preparedMap.set(key, item);
      }
    }

    const prepared = [...preparedMap.values()].filter(item => item.itemName && item.quantity > 0);
    if (!prepared.length) return res.status(400).json({ ok: false, error: "items must have at least 1 valid item." });

    const inventoryPath = `restaurants/${restaurantId}/${safeInventoryCollection}`;
    const matches = await Promise.all(prepared.map(async item => {
      let existing = await db.collection(inventoryPath).where("normalizedName", "==", item.normalizedName).where("unit", "==", item.unit).limit(1).get();
      if (existing.empty) {
        const sameName = await db.collection(inventoryPath).where("itemName", "==", item.itemName).limit(10).get();
        const sameUnit = sameName.docs.find(candidate => normalizeUnit(1, candidate.data().unit).unit === item.unit);
        existing = sameUnit ? { empty: false, docs: [sameUnit] } : { empty: true, docs: [] };
      }
      return { item, inventoryRef: existing.empty ? db.collection(inventoryPath).doc() : existing.docs[0].ref };
    }));

    const billRef = db.collection(`restaurants/${restaurantId}/purchase_bills`).doc();
    const publicBillRef = db.collection("inventoryPurchases").doc(billRef.id);
    const subtotal = prepared.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const taxValue = Number(gstTax ?? taxAmount ?? 0);
    const totalValue = Number(grandTotal ?? total ?? (subtotal + taxValue));

    await db.runTransaction(async transaction => {
      const freshSnaps = await Promise.all(matches.map(({ inventoryRef }) => transaction.get(inventoryRef)));
      for (let index = 0; index < matches.length; index++) {
        const { item, inventoryRef } = matches[index];
        const old = freshSnaps[index].exists ? freshSnaps[index].data() : {};
        const movement = {
          restaurantId,
          inventoryItemId: inventoryRef.id,
          itemName: item.itemName,
          type: "purchase",
          direction: "stock_in",
          quantity: Number(item.quantity),
          unit: item.unit,
          rate: Number(item.rate || 0),
          amount: Number(item.amount || 0),
          source: "purchase_bill_ocr",
          supplierName: item.supplierName || supplierName || "",
          billNumber,
          purchaseBillId: billRef.id,
          reason: "Purchase bill",
          createdAt: FieldValue.serverTimestamp(),
          createdBy: req.user.email || req.user.uid
        };
        transaction.set(inventoryRef, { restaurantId, itemName: item.itemName, normalizedName: item.normalizedName, currentStock: Number(old.currentStock || 0) + Number(item.quantity), unit: item.unit, category: item.category || old.category || "", lastPurchaseRate: Number(item.rate || 0), lastPurchasePrice: Number(item.rate || 0), purchasePrice: Number(item.rate || 0), supplierName: item.supplierName || supplierName || old.supplierName || "", lowStockLimit: Number(old.lowStockLimit || old.minStockAlert || 0), minStockAlert: Number(old.minStockAlert || 0), updatedAt: FieldValue.serverTimestamp(), lastUpdated: FieldValue.serverTimestamp() }, { merge: true });
        transaction.set(db.collection(`restaurants/${restaurantId}/inventory_logs`).doc(), movement);
        transaction.set(db.collection("stockMovements").doc(), movement);
        transaction.set(billRef.collection("purchase_bill_items").doc(), { billId: billRef.id, inventoryItemId: inventoryRef.id, itemName: item.itemName, quantity: Number(item.quantity), unit: item.unit, rate: Number(item.rate || 0), amount: Number(item.amount || 0), unitPrice: Number(item.rate || 0), totalPrice: Number(item.amount || 0) });
      }
      const billPayload = { restaurantId, supplierName, billNumber, billDate, gstTax: taxValue, taxAmount: taxValue, items: prepared, subtotal, total: totalValue, grandTotal: totalValue, source: "ocr", fileUrl, uploadedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), uploadedBy: req.user.email || req.user.uid, status: "saved" };
      transaction.set(billRef, billPayload);
      transaction.set(publicBillRef, billPayload);
    });
    res.json({ ok: true, success: true, message: "Purchase saved and inventory updated", purchaseBillId: billRef.id, billId: billRef.id, itemsSaved: prepared.length });
  } catch (error) {
    res.status(error.status || 400).json({ ok: false, success: false, error: error.message || "Could not save purchase.", debug: error.debug || undefined });
  }
}

app.post("/api/inventory/save-purchase", verifyAdmin, saveReviewedPurchase);
app.post("/api/inventory/purchase-review/save", verifyAdmin, saveReviewedPurchase);

/* =========================================================
   OFFLINE POS (Scan2Plate Billing app)
   ---------------------------------------------------------
   Device-key authenticated backup and restore. Mounted before
   the listener so the router owns everything under its base
   path, including its own 404s and error shape.
========================================================= */
app.use("/api/v1/restaurants/:restaurantCode", createOfflinePosRouter());

/* Dashboard side: the owner issues, lists and revokes the keys their
   devices use. These are Firebase-ID-token routes like the rest of the
   dashboard, NOT device-key routes. A key is returned in full exactly
   once, at creation; afterwards only its masked form is available. */
app.get("/api/offline-pos/:restaurantId/keys", verifyAdmin, async (req, res) => {
  try {
    const restaurant = await assertRestaurantAccess(req.user.uid, req.params.restaurantId, req.user);
    const db = getFirestore();
    const [keys, devices] = await Promise.all([
      listApiKeys(db, restaurant.id),
      listDevices(db, restaurant.id)
    ]);
    res.json({ ok: true, restaurantCode: restaurant.id, keys, devices });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message });
  }
});

app.post("/api/offline-pos/:restaurantId/keys", verifyAdmin, async (req, res) => {
  try {
    const restaurant = await assertRestaurantAccess(req.user.uid, req.params.restaurantId, req.user);
    const issued = await issueApiKey(getFirestore(), restaurant.id, {
      label: req.body?.label || "",
      createdBy: req.user.email || req.user.uid || ""
    });
    // The only time the full key leaves the server. It is not logged.
    res.json({
      ok: true,
      restaurantCode: restaurant.id,
      apiKey: issued.key,
      masked: issued.masked,
      hash: issued.hash,
      notice: "Copy this key now. It is stored hashed and cannot be shown again."
    });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message });
  }
});

app.delete("/api/offline-pos/:restaurantId/keys/:hash", verifyAdmin, async (req, res) => {
  try {
    const restaurant = await assertRestaurantAccess(req.user.uid, req.params.restaurantId, req.user);
    await revokeApiKey(getFirestore(), restaurant.id, req.params.hash);
    res.json({ ok: true, revoked: req.params.hash });
  } catch (error) {
    res.status(error.status || 500).json({ ok: false, error: error.message });
  }
});

app.listen(process.env.PORT || 5000, () => console.log(`Scan2Plate backend running on port ${process.env.PORT || 5000}`));
