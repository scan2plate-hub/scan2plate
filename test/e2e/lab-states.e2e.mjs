#!/usr/bin/env node
/* Browser check of the laboratory screen in every subscription state, at phone width. Not part of `npm test` (it needs a browser).

     npm run test:e2e:lab          (Playwright must be installed: `npm i -g playwright` then `npx playwright install chromium`)

   It runs the REAL backend code against the in-memory Firebase stub and a local static server, and answers the page's
   Firebase SDK and backend URL from those. It touches no real Firebase project, Render service or payment. */
import { register, createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import { join, extname } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PORT = 19100 + Math.floor(Math.random() * 400), WEB = PORT + 500, BASE = `http://127.0.0.1:${PORT}`, B = "RST_E2E_LAB";
Object.assign(process.env, { RATE_LIMIT_SCALE: "50", PORT: String(PORT), RAZORPAY_KEY_ID: "x", RAZORPAY_KEY_SECRET: "x", RAZORPAY_WEBHOOK_SECRET: "x", FIREBASE_STORAGE_BUCKET: "stub.appspot.com",
  FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" }) });
register(join(root, "test/stubs/backend-loader.mjs"), pathToFileURL(join(root, "test/")));
const admin = await import(join(root, "test/stubs/firebase-admin-stub.mjs"));
await import(join(root, "backend/server.js"));
const globalRoot = execSync("npm root -g").toString().trim();
const { chromium } = createRequire(import.meta.url)(join(globalRoot, "playwright"));

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const web = createServer(async (req, res) => { try { const p = new URL(req.url, "http://x").pathname; const file = join(root, "public", p === "/" ? "index.html" : p); if (!file.startsWith(join(root, "public"))) throw 0; const body = await readFile(file); res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" }); res.end(body); } catch { res.writeHead(404); res.end(); } }).listen(WEB);

const iso = n => new Date(Date.now() + 330 * 60_000 + n * 864e5).toISOString().slice(0, 10);
const setLab = patch => admin.store.set(`restaurants/${B}`, { restaurantName: "Demo Lab", businessType: "laboratory", productId: "laboratory", adminUid: "u-owner", status: "active", subscriptionStatus: "active", planExpiryDate: iso(40), ...patch });
admin.resetStore(); admin.authUsers.set("t-owner", { uid: "u-owner", email: "owner@example.com" });
const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
const errors = [];
await ctx.addInitScript(() => localStorage.setItem("scan2plate_last_restaurant_id", "RST_E2E_LAB"));
await ctx.route("**/www.gstatic.com/firebasejs/**", r => { const u = r.request().url(); const body = u.includes("firebase-app") ? "export const initializeApp=()=>({});"
  : u.includes("firebase-auth") ? 'export const getAuth=()=>({currentUser:{uid:"u-owner",email:"owner@example.com",getIdToken:async()=>"t-owner"}});export const onAuthStateChanged=(a,cb)=>{setTimeout(()=>cb(a.currentUser),0);return()=>{}};export const signOut=async()=>{};'
  : "export const getFirestore=()=>({});export const collection=()=>({});export const onSnapshot=(c,cb)=>{cb({docs:[]});return()=>{}};export const doc=()=>({});export const getDoc=async()=>({exists:()=>false,data:()=>({})});"; r.fulfill({ contentType: "text/javascript", body }); });
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
await ctx.route("https://scan2plate.onrender.com/**", async r => { const q = r.request(), url = new URL(q.url()); if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
  if (url.pathname === "/api/platform/me/businesses") return r.fulfill({ contentType: "application/json", headers: cors, body: JSON.stringify({ success: true, businesses: [{ id: B, name: "Demo Lab", role: "owner", labRole: "", businessType: "laboratory" }] }) });
  const res = await fetch(BASE + url.pathname + url.search, { method: q.method(), headers: { "Content-Type": "application/json", Authorization: q.headers().authorization || "" }, body: q.method() === "GET" ? undefined : q.postData() });
  r.fulfill({ status: res.status, contentType: "application/json", headers: cors, body: await res.text() }); });

const cases = [
  ["active", {}, { banner: false, tabs: ["dashboard", "new", "collection"] }],
  ["renewal due", { planExpiryDate: iso(4) }, { banner: /ends in 4 days/, renew: true, tabs: ["dashboard"] }],
  ["grace", { planExpiryDate: iso(-2) }, { banner: /keep working until/, renew: true, tabs: ["dashboard", "new"] }],
  ["lapsed (read-only)", { planExpiryDate: iso(-20) }, { banner: /has ended/, renew: true, tabs: ["orders", "patients"], notTabs: ["new", "dashboard", "collection"] }],
  ["suspended", { status: "suspended" }, { banner: /suspended/, renew: false, tabs: [], notTabs: ["orders", "new", "dashboard"] }]
];
let failed = 0;
for (const [name, patch, want] of cases) {
  setLab(patch);
  const page = await ctx.newPage(); page.on("pageerror", e => errors.push(`${name}: ${e.message}`));
  await page.goto(`http://127.0.0.1:${WEB}/lab.html`); await page.waitForTimeout(1500);
  const shown = await page.$eval("#subBanner", e => !e.hidden), text = shown ? (await page.textContent("#subBanner")).replace(/\s+/g, " ") : "";
  const tabs = await page.$$eval("#phTabs button:not([hidden])", els => els.map(e => e.dataset.tab));
  const problems = [];
  if (want.banner === false ? shown : !(shown && want.banner.test(text))) problems.push(`banner: ${JSON.stringify(text)}`);
  if (want.renew !== undefined && !!(await page.$("#subRenew")) !== want.renew) problems.push("renew button");
  for (const t of want.tabs) if (!tabs.includes(t)) problems.push(`missing tab ${t}`);
  for (const t of want.notTabs || []) if (tabs.includes(t)) problems.push(`tab ${t} should be hidden`);
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) problems.push("horizontal scroll at 390px");
  console.log(`${problems.length ? "FAIL" : "ok  "} ${name}${problems.length ? " - " + problems.join("; ") : ""}`); failed += problems.length ? 1 : 0; await page.close();
}
if (errors.length) { console.log("page errors:", errors); failed++; }
await browser.close(); web.close(); process.exit(failed ? 1 : 0);
