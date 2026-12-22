/* Brings content/company.json (the build-time copy used for static pages,
   JSON-LD schema and SEO) in line with what the Super Admin saved.

     npm run sync:company                     fetch from the live API
     node scripts/sync-company.mjs --from-file saved.json

   It validates before writing and never writes when nothing was saved there
   yet (version 0). Afterwards run `npm run predeploy` and deploy. */
import { readFileSync, writeFileSync } from "node:fs";
import { validateCompany, companyChanges, COMPANY_FIELDS } from "../public/js/company-core.js";

const target = new URL("../content/company.json", import.meta.url);
const args = process.argv.slice(2);
const fileIndex = args.indexOf("--from-file");
const API = process.env.COMPANY_API || "https://scan2plate.onrender.com/api/platform/company";

const payload = fileIndex >= 0
  ? JSON.parse(readFileSync(args[fileIndex + 1], "utf8"))
  : await fetch(API, { headers: { Accept: "application/json" } }).then(r => { if (!r.ok) throw new Error(`The API answered ${r.status}`); return r.json(); });

const saved = payload.company || payload;
if (!(Number(saved.version) > 0)) { console.log("Nothing has been saved in the Super Admin console yet; content/company.json is unchanged."); process.exit(0); }

const checked = validateCompany(saved);
if (!checked.ok) { console.error("Refusing to write invalid company details:\n - " + checked.errors.join("\n - ")); process.exit(1); }

const current = JSON.parse(readFileSync(target, "utf8"));
const changed = companyChanges(current, checked.value);
if (!changed.length) { console.log(`content/company.json already matches version ${saved.version}.`); process.exit(0); }

const next = { ...current, ...Object.fromEntries(COMPANY_FIELDS.map(key => [key, checked.value[key]])) };
writeFileSync(target, JSON.stringify(next, null, 2) + "\n");
console.log(`Updated content/company.json to version ${saved.version}. Changed: ${changed.join(", ")}.\nNow run: npm run predeploy`);
