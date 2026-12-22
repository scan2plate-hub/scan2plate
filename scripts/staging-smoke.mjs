#!/usr/bin/env node
/* Smoke test for a DEPLOYED backend (staging or production). Read-only.

   BACKEND_URL=https://scan2plate.onrender.com node scripts/staging-smoke.mjs
   BACKEND_URL=... ID_TOKEN=<Firebase ID token of an owner> BUSINESS_ID=<id> node scripts/staging-smoke.mjs

   Without a token it checks what an anonymous visitor can and cannot do.
   With one it also checks the signed-in basics. It never writes data and
   never prints the token. The token is a short-lived secret: paste it in the
   shell for one run, do not save it in a file. */
const base = (process.env.BACKEND_URL || "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(base)) { console.error("Set BACKEND_URL, e.g. BACKEND_URL=https://scan2plate.onrender.com"); process.exit(2); }
const token = process.env.ID_TOKEN || "", business = process.env.BUSINESS_ID || "";

const results = [];
const check = async (name, fn) => {
  try { const note = await fn(); results.push({ name, ok: true, note: note || "" }); }
  catch (error) { results.push({ name, ok: false, note: error.message }); }
};
const get = async (path, headers = {}, method = "GET") => {
  const response = await fetch(base + path, { method, headers: { ...(method === "POST" ? { "Content-Type": "application/json" } : {}), ...headers }, body: method === "POST" ? "{}" : undefined, signal: AbortSignal.timeout(30_000) });
  return { status: response.status, body: await response.json().catch(() => ({})), headers: response.headers };
};
const expect = (cond, message) => { if (!cond) throw new Error(message); };

await check("backend is up (/health)", async () => { const r = await get("/health"); expect(r.status === 200 && r.body.ok, `status ${r.status}`); return r.body.inventoryBackendReady === false ? "WARNING: Firebase Admin not ready" : ""; });
await check("public company details are served and cacheable", async () => {
  const r = await get("/api/platform/company"); expect(r.status === 200, `status ${r.status}`);
  const c = r.body.company || {}; expect(/^\d{2}[A-Z]{5}\d{4}[A-Z]/.test(c.gstin || ""), "no valid GSTIN in response");
  expect(!("updatedBy" in c) && !("email_owner" in c), "unexpected private fields exposed");
  expect(/max-age/.test(r.headers.get("cache-control") || ""), "no cache header");
});
const refused = [["GET", "/api/platform/me/businesses"], ["GET", "/api/superadmin/overview"], ["GET", "/api/bridge/X/devices"], ["POST", "/api/bridge/X/pairing"],
  ["POST", "/api/pharmacy/X/medicines"], ["POST", "/api/retail/X/products"], ["POST", "/api/salon/X/settings"], ["POST", "/api/gym/X/plans"],
  ["POST", "/api/school/X/classes"], ["POST", "/api/photography/X/packages"], ["POST", "/api/hospital/X/doctors"], ["POST", "/api/lab/X/tests"]];
for (const [method, path] of refused) {
  // A 404 here means the route does not exist on this deployment (old backend?), which is a failure too.
  await check(`anonymous is refused: ${method} ${path}`, async () => { const r = await get(path, {}, method); expect([401, 403].includes(r.status), `expected 401/403, got ${r.status}`); });
}
await check("a made-up token is refused", async () => { const r = await get("/api/platform/me/businesses", { Authorization: "Bearer not-a-real-token" }); expect([401, 403].includes(r.status), `got ${r.status}`); });
await check("CORS does not echo an unknown origin", async () => {
  const response = await fetch(base + "/api/platform/me/businesses", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
  const allow = response.headers.get("access-control-allow-origin") || "";
  expect(allow !== "https://evil.example" && allow !== "*" || process.env.ALLOW_OPEN_CORS === "1", `allows ${allow || "(none)"}: set CORS_STRICT on the backend`);
});

if (token) {
  const auth = { Authorization: `Bearer ${token}` };
  await check("signed in: my businesses loads", async () => { const r = await get("/api/platform/me/businesses", auth); expect(r.status === 200 && Array.isArray(r.body.businesses), `status ${r.status}`); return `${r.body.businesses.length} business(es)`; });
  await check("signed in as an ordinary owner: the Super Admin API is refused", async () => { const r = await get("/api/superadmin/overview", auth); expect(r.status === 403, `expected 403 for a non-super-admin, got ${r.status} (fine only if this token IS the super admin)`); });
  if (business) await check("signed in: bridge devices list loads for this business", async () => { const r = await get(`/api/bridge/${encodeURIComponent(business)}/devices`, auth); expect(r.status === 200, `status ${r.status}`); return `${r.body.devices?.length ?? 0} device(s)`; });
}

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.note ? `  (${r.note})` : ""}`);
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed${token ? "" : " (anonymous checks only: set ID_TOKEN for the signed-in ones)"}`);
process.exit(failed ? 1 : 0);
