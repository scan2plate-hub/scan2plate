/* Assembles the folder GitHub Pages publishes.

   WHY: the pages live in public/, but Pages used to publish the repository
   root. The site's own links are absolute (/products, /pricing, /js/..., /css/...),
   so on the live site they all returned 404, and the old copies of a few pages
   that sit at the repository root were served instead of the real ones.

   The output has:
     - everything in public/ at the root         (/products, /pricing, /js/..., /css/...)
     - the same files again under /public/       (old links, printed QR codes and bookmarks keep working)
     - app/ (installers and latest.json)          (/app/...)
     - CNAME, so the custom domain stays attached
     - .nojekyll, so files are published as they are

   Run: node scripts/assemble-site.mjs [outputDir]   (default: _site) */
import { cpSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const out = resolve(process.argv[2] || "_site");
if (out === root || root.startsWith(`${out}/`)) throw new Error("Refusing to use the repository itself as the output folder.");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const skip = src => !/(^|\/)(\.DS_Store|node_modules)(\/|$)/.test(src);
cpSync(resolve(root, "public"), out, { recursive: true, filter: skip });
cpSync(resolve(root, "public"), resolve(out, "public"), { recursive: true, filter: skip });
if (existsSync(resolve(root, "app"))) cpSync(resolve(root, "app"), resolve(out, "app"), { recursive: true });
cpSync(resolve(root, "CNAME"), resolve(out, "CNAME"));
writeFileSync(resolve(out, ".nojekyll"), "");
console.log(`site assembled in ${out}`);
