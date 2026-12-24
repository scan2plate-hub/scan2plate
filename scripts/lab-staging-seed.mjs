#!/usr/bin/env node
/* Creates three FICTIONAL laboratories (and their staff sign-ins) in YOUR OWN staging Firebase project, so every laboratory
   screen, role and subscription state can be tried before launch.

     GOOGLE_APPLICATION_CREDENTIALS=/path/to/staging-service-account.json \
       node scripts/lab-staging-seed.mjs --project <staging-project-id> --confirm-staging

   Safe by design: refuses the production project; never overwrites an existing business, sign-in or membership; creates no
   patients, orders or reports (register those through the app); generates every password at run time, prints it once and
   writes it nowhere. Keep the service-account file outside this repository. */
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { assertSafeTarget, runSeed } from "./lib/lab-seed-core.mjs";

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i < 0 ? "" : args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true; };
try {
  const project = flag("--project"), confirm = args.includes("--confirm-staging");
  assertSafeTarget({ project: typeof project === "string" ? project : "", confirm });
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error("Set GOOGLE_APPLICATION_CREDENTIALS to the path of your STAGING project's service-account file.");
  const require = createRequire(new URL("../backend/", import.meta.url));
  const { initializeApp, cert } = require("firebase-admin/app"), { getFirestore } = require("firebase-admin/firestore"), { getAuth } = require("firebase-admin/auth");
  const { readFileSync } = await import("node:fs");
  const account = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8"));
  if (account.project_id !== project) throw new Error(`The service-account file belongs to project "${account.project_id}", not "${project}". Nothing was written.`);
  initializeApp({ credential: cert(account), projectId: project });
  const makePassword = () => randomBytes(15).toString("base64url") + "9aA";
  const { created, skipped } = await runSeed({ db: getFirestore(), auth: getAuth(), makePassword });
  console.log(`\nStaging project: ${project}\n`);
  for (const { lab, members } of created) {
    console.log(`${lab.name}  [${lab.id}]  ${lab.note}`);
    for (const m of members) console.log(`  ${m.staff.label.padEnd(12)} ${m.email.padEnd(34)} ${m.password || "(already existed: password unchanged)"}`);
  }
  for (const line of skipped) console.log(`skipped: ${line}`);
  if (created.length) console.log("\nThese passwords are shown once and stored nowhere. Copy them now; delete the users when testing ends.");
} catch (error) { console.error("Seed stopped:", error.message); process.exit(1); }
