/* =========================================================
   READ-ONLY CHECK, to run before deploying firestore.rules.

   The new rules decide who may see a business's orders from two
   records: restaurants/{id}.adminUid, and restaurants/{id}/users/*.
   A login missing from both would open an empty dashboard the moment
   the rules go live. This lists those logins first.

   It never writes. It prints ids and what is wrong, not emails.

     export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
     cd backend && node ../scripts/check-rules-readiness.mjs
========================================================= */
import { createRequire } from "node:module";

const INACTIVE = ["disabled", "suspended", "inactive", "removed"];

/** Problems for one business. Pure, so it is tested without a database. */
export function findProblems(restaurant, users) {
  const problems = [];
  if (!restaurant.adminUid) problems.push("adminUid is missing: the owner login cannot save settings");
  for (const user of users) {
    if (INACTIVE.includes(String(user.status || "active"))) continue;
    if (user.uid && user.uid === restaurant.adminUid) continue;
    const email = String(user.email || "").toLowerCase();
    if (!user.uid) problems.push(`users/${user.id}: uid is missing, this login would see no orders`);
    else if (!email) problems.push(`users/${user.id}: email is missing, cannot confirm its document id`);
    else if (user.id !== email.replaceAll("@", "_").replaceAll(".", "_")) problems.push(`users/${user.id}: document id does not match its email, this login would see no orders`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const require = createRequire(`${process.cwd()}/package.json`);
  const { initializeApp, applicationDefault } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({ credential: applicationDefault() });
  const db = getFirestore();
  const restaurants = await db.collection("restaurants").get();
  let bad = 0;
  for (const snap of restaurants.docs) {
    const users = await snap.ref.collection("users").get();
    const problems = findProblems(snap.data(), users.docs.map(d => ({ ...d.data(), id: d.id })));
    if (problems.length) { bad += 1; console.log(`\n${snap.id}`); problems.forEach(p => console.log(`  - ${p}`)); }
  }
  console.log(`\n${restaurants.size} businesses checked, ${bad} need attention. Nothing was changed.`);
  process.exit(bad ? 1 : 0);
}
