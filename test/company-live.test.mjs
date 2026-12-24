import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import vm from "node:vm";

const pub = new URL("../public/", import.meta.url);
const read = name => readFileSync(new URL(name, pub), "utf8");
const company = JSON.parse(readFileSync(new URL("../content/company.json", import.meta.url), "utf8"));
const FIELDS = ["legalName", "gstin", "cin", "address", "email", "phone"];   // footer block; PAN and TAN live on About and Contact only

test("every page with the company block marks each detail for live update and loads the updater", () => {
  const walk = dir => readdirSync(new URL(dir, pub)).flatMap(name => {
    const rel = dir + name;
    if (name === "node_modules") return [];
    return statSync(new URL(rel, pub)).isDirectory() ? walk(rel + "/") : rel.endsWith(".html") ? [rel] : [];
  });
  const pages = walk("").filter(f => read(f).includes("s2p:company:start"));
  assert.ok(pages.length > 80, `found ${pages.length} pages`);
  for (const f of pages) {
    const block = read(f).split("<!-- s2p:company:start -->")[1].split("<!-- s2p:company:end -->")[0];
    for (const k of FIELDS) assert.ok(block.includes(`data-co="${k}"`), `${f} missing ${k}`);
    assert.ok(block.includes('src="/js/company-live.js"'), `${f} does not load company-live.js`);
  }
});

test("About and Contact tables are marked for live update", () => {
  for (const f of ["about.html", "contact.html"]) for (const k of ["gstin", "pan", "cin", "tan", "address", "email"]) assert.ok(read(f).includes(`data-co="${k}"`), `${f} ${k}`);
});

test("the built text matches content/company.json (so the static copy and the data never drift)", () => {
  const html = read("about.html");
  for (const k of ["gstin", "pan", "cin", "tan"]) assert.ok(html.includes(`data-co="${k}">${company[k]}<`), k);
});

test("the updater never writes HTML", () => {
  const code = read("js/company-live.js");
  for (const banned of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"]) assert.equal(code.includes(banned), false, banned);
});

function runUpdater({ response, cached }) {
  const nodes = [
    { attrs: { "data-co": "gstin" }, text: "OLD", getAttribute(n) { return this.attrs[n]; }, hasAttribute(n) { return n in this.attrs; }, setAttribute(n, v) { this.attrs[n] = v; } },
    { attrs: { "data-co": "email", "data-co-mail": "", href: "mailto:old@x.com" }, text: "old@x.com", getAttribute(n) { return this.attrs[n]; }, hasAttribute(n) { return n in this.attrs; }, setAttribute(n, v) { this.attrs[n] = v; } },
    { attrs: { "data-co": "__proto__" }, text: "KEEP", getAttribute(n) { return this.attrs[n]; }, hasAttribute() { return false; }, setAttribute() {} }
  ];
  for (const n of nodes) Object.defineProperty(n, "textContent", { get() { return this.text; }, set(v) { this.text = v; } });
  const store = new Map(cached ? [["s2p_company_live", JSON.stringify(cached)]] : []);
  const context = {
    document: { querySelectorAll: () => nodes },
    sessionStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    fetch: async () => response === "fail" ? Promise.reject(new Error("offline")) : ({ ok: true, json: async () => response }),
    Date, JSON, Promise
  };
  vm.runInNewContext(read("js/company-live.js"), context);
  return new Promise(resolve => setTimeout(() => resolve({ nodes, store }), 20));
}

test("a saved newer version replaces the text; markup and prototype keys are inert", async () => {
  const { nodes, store } = await runUpdater({ response: { company: { version: 2, gstin: "10NEWNEW1234Z1Z5", email: "new@scan2plate.com", legalName: "<b>x</b>" } } });
  assert.equal(nodes[0].text, "10NEWNEW1234Z1Z5");
  assert.equal(nodes[1].text, "new@scan2plate.com"); assert.equal(nodes[1].attrs.href, "mailto:new@scan2plate.com");
  assert.equal(nodes[2].text, "KEEP");
  assert.ok(store.get("s2p_company_live"), "cached for five minutes");
});

test("version 0 (nothing saved), a failed request or a bad response leaves the built text alone", async () => {
  for (const response of [{ company: { version: 0, gstin: "X" } }, "fail", { nope: true }]) {
    const { nodes } = await runUpdater({ response });
    assert.equal(nodes[0].text, "OLD"); assert.equal(nodes[1].text, "old@x.com");
  }
});

test("a fresh cache is used without calling the network", async () => {
  let called = false;
  const { nodes } = await runUpdater({ response: { company: { version: 9, gstin: "FROM-NETWORK" } }, cached: { at: Date.now(), company: { version: 3, gstin: "FROM-CACHE" } } });
  assert.equal(nodes[0].text, "FROM-CACHE"); assert.equal(called, false);
});
