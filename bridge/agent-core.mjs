/* SCAN2PLATE Bridge agent: the logic, without the command line.
   Talks to the platform over HTTPS with a device token, takes print jobs and
   sends them to printers on this computer's network.

   Verified against: the real backend and a simulated TCP printer
   (test/bridge-agent.test.mjs). NOT yet verified against any physical printer. */
import net from "node:net";
import { appendFileSync } from "node:fs";
import { render } from "./escpos.mjs";

export const VERSION = "0.1.0";
const TIMEOUT_MS = 8000;

async function call(apiBase, path, { token, body } = {}) {
  const response = await fetch(`${apiBase.replace(/\/+$/, "")}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}), signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw Object.assign(new Error(data.error || `Request failed (${response.status})`), { status: response.status });
  return data;
}

/** Exchange the one-time pairing code (from the Devices page) for this computer's token. */
export async function pair({ apiBase, code, name }) {
  const data = await call(apiBase, "/api/bridge/agent/pair", { body: { code, name } });
  return { deviceToken: data.deviceToken, deviceId: data.deviceId, businessId: data.businessId };
}

/** Send bytes to one printer. tcp: a network printer (usually port 9100). file: append to a file (dry run). */
export function sendToPrinter(printer, bytes) {
  if (printer.type === "file") { appendFileSync(printer.path, bytes); return Promise.resolve(); }
  if (printer.type !== "tcp" || !printer.host) return Promise.reject(new Error("This printer is not configured (needs type tcp with a host, or type file)."));
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: printer.host, port: Number(printer.port) || 9100 });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("The printer did not answer in time.")); }, TIMEOUT_MS);
    socket.on("error", error => { clearTimeout(timer); reject(new Error(`Could not reach the printer: ${error.code || error.message}`)); });
    socket.on("connect", () => socket.end(Buffer.from(bytes), () => { clearTimeout(timer); resolve(); }));
  });
}

export function createAgent({ apiBase, deviceToken, printers = [], send = sendToPrinter, log = () => {} }) {
  const describe = () => printers.map(p => ({ id: p.id, name: p.name || p.id, type: p.type }));
  return {
    heartbeat: () => call(apiBase, "/api/bridge/agent/heartbeat", { token: deviceToken, body: { version: VERSION, printers: describe() } }),

    /** Claim queued jobs, print each, report the outcome. Returns what happened. */
    async processJobs() {
      const { jobs } = await call(apiBase, "/api/bridge/agent/jobs/claim", { token: deviceToken });
      const results = [];
      for (const job of jobs) {
        let ok = false, error = "";
        try {
          const printer = printers.find(p => p.id === job.printerId);
          if (!printer) throw new Error(`No printer named "${job.printerId}" is set up on this computer.`);
          await send(printer, render(job.lines, { paper: printer.paper || job.paper || 80 }));
          ok = true;
        } catch (e) { error = e.message; }
        try { await call(apiBase, `/api/bridge/agent/jobs/${encodeURIComponent(job.id)}/result`, { token: deviceToken, body: { ok, error } }); }
        catch (e) { log(`Could not report job ${job.id}: ${e.message}`); }
        results.push({ id: job.id, ok, error });
        log(ok ? `Printed job ${job.id}` : `Job ${job.id} failed: ${error}`);
      }
      return results;
    }
  };
}
