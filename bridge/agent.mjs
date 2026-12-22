#!/usr/bin/env node
/* SCAN2PLATE Bridge: command line.

   node bridge/agent.mjs pair <CODE> [--name "Counter PC"] [--api https://scan2plate.onrender.com]
   node bridge/agent.mjs add-printer <id> tcp <host> [port] [--paper 58|80]
   node bridge/agent.mjs add-printer <id> file <path>          (writes the bytes to a file: a dry run)
   node bridge/agent.mjs test <id>                              print a test slip LOCALLY, no server needed
   node bridge/agent.mjs run                                    stay connected and print queued jobs

   Settings (including this computer's secret token) live in
   bridge/bridge-config.json, which is git-ignored. Never share or commit it. */
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { pair, createAgent, sendToPrinter } from "./agent-core.mjs";
import { render } from "./escpos.mjs";
import { testReceiptLines } from "../public/js/bridge-core.js";

const CONFIG = process.env.BRIDGE_CONFIG || new URL("./bridge-config.json", import.meta.url);
const load = () => (existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : { apiBase: "https://scan2plate.onrender.com", printers: [] });
const save = config => { writeFileSync(CONFIG, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 }); try { chmodSync(CONFIG, 0o600); } catch { /* not supported everywhere */ } };
const [command, ...rest] = process.argv.slice(2);
const flag = name => { const i = rest.indexOf(`--${name}`); if (i < 0) return ""; const v = rest[i + 1]; rest.splice(i, 2); return v || ""; };
const log = message => console.log(`[${new Date().toLocaleTimeString()}] ${message}`);

async function main() {
  const config = load();
  if (command === "pair") {
    const api = flag("api"), name = flag("name") || "Computer", code = rest[0];
    if (!code) throw new Error("Usage: pair <CODE> [--name NAME] [--api URL]");
    const result = await pair({ apiBase: api || config.apiBase, code, name });
    save({ ...config, apiBase: api || config.apiBase, deviceToken: result.deviceToken, deviceId: result.deviceId, businessId: result.businessId });
    return console.log("Paired. This computer is now connected. Next: add a printer, then run.");
  }
  if (command === "add-printer") {
    const paper = Number(flag("paper")) === 58 ? 58 : 80, [id, type, target, port] = rest;
    if (!id || !["tcp", "file"].includes(type) || !target) throw new Error("Usage: add-printer <id> tcp <host> [port]   or   add-printer <id> file <path>");
    const printer = type === "tcp" ? { id, name: id, type, host: target, port: Number(port) || 9100, paper } : { id, name: id, type, path: target, paper };
    save({ ...config, printers: [...(config.printers || []).filter(p => p.id !== id), printer] });
    return console.log(`Printer "${id}" saved. Check it with:  node bridge/agent.mjs test ${id}`);
  }
  if (command === "test") {
    const printer = (config.printers || []).find(p => p.id === rest[0]);
    if (!printer) throw new Error(`No printer "${rest[0]}". Add it first.`);
    await sendToPrinter(printer, render(testReceiptLines("Bridge test"), { paper: printer.paper }));
    return console.log("Sent a test slip. Look at the printer: it only counts as working if paper came out.");
  }
  if (command === "run") {
    if (!config.deviceToken) throw new Error("Not paired yet. Run: pair <CODE>");
    const agent = createAgent({ apiBase: config.apiBase, deviceToken: config.deviceToken, printers: config.printers || [], log });
    log(`Bridge running with ${config.printers?.length || 0} printer(s). Press Ctrl+C to stop.`);
    let lastBeat = 0, failures = 0;
    for (;;) {
      try {
        if (Date.now() - lastBeat > 30_000) { await agent.heartbeat(); lastBeat = Date.now(); }
        await agent.processJobs(); failures = 0;
      } catch (error) {
        if ([401, 402].includes(error.status)) { log(`Stopping: ${error.message}`); process.exit(1); }
        failures += 1; log(`Problem talking to the server (${error.message}). Retrying.`);
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(3000 * 2 ** Math.min(failures, 4), 48_000)));
    }
  }
  console.log("Commands: pair, add-printer, test, run. See the comment at the top of this file.");
}
main().catch(error => { console.error(`Error: ${error.message}`); process.exit(1); });
