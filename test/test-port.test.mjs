import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { testPort, BLOCKED_PORTS } from "./stubs/test-port.mjs";

test("testPort never returns a port that fetch refuses, even when the range is full of them", () => {
  for (let i = 0; i < 5000; i++) assert.equal(BLOCKED_PORTS.has(Number(testPort(6660, 12))), false);
});

test("every blocked port in the list really is refused by fetch", async () => {
  const net = await import("node:net");
  for (const port of [6666, 6000, 5060]) {
    const server = net.createServer(socket => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"));
    await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
    await assert.rejects(() => fetch(`http://127.0.0.1:${port}`), /fetch failed/);
    server.close();
  }
});

test("no test file picks its server port by hand any more", () => {
  const bad = readdirSync(new URL(".", import.meta.url)).filter(f => f.endsWith(".test.mjs") && f !== "test-port.test.mjs")
    .filter(f => /process\.env\.PORT\s*=\s*String\(\s*\d+\s*\+\s*Math\.floor/.test(readFileSync(new URL(f, import.meta.url), "utf8")));
  assert.deepEqual(bad, []);
});
