/* =========================================================
   ASSEMBLE THE GITHUB PAGES SITE

   Pages used to publish the whole repository. Two things followed:

   - backend code and internal security notes were readable at
     scan2plate.com/backend/ and scan2plate.com/docs/
   - the site itself lived under /public/, so every link written for
     the root (/pricing, /contact, /js/checkout.js, the sitemap) was a
     404, including the script behind the homepage's payment button

   So: publish the site at the root, where its links and canonical
   URLs already point, AND keep a copy under /public/, because printed
   QR codes, installed apps and saved bookmarks use those addresses.
========================================================= */
import { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

export function buildPages(out = join(ROOT, "_site"), root = ROOT) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const noHidden = source => !source.split("/").pop().startsWith(".");
  // Old addresses first, then the real pages over the top of the redirects.
  for (const name of readdirSync(root)) {
    if (/\.html$/.test(name) && statSync(join(root, name)).isFile()) copyFileSync(join(root, name), join(out, name));
  }
  for (const name of ["assets", "app"]) if (existsSync(join(root, name))) cpSync(join(root, name), join(out, name), { recursive: true, filter: noHidden });
  if (existsSync(join(root, "logo.PNG"))) copyFileSync(join(root, "logo.PNG"), join(out, "logo.PNG"));
  cpSync(join(root, "public"), out, { recursive: true, filter: noHidden });
  cpSync(join(root, "public"), join(out, "public"), { recursive: true, filter: noHidden });
  copyFileSync(join(root, "CNAME"), join(out, "CNAME"));
  writeFileSync(join(out, ".nojekyll"), "");
  return out;
}

if (process.argv[1]?.endsWith("build-pages.mjs")) console.log(`Site assembled in ${buildPages()}`);
