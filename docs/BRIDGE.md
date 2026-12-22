# SCAN2PLATE Bridge (Phase 6)

A small Node program that runs on the shop computer, connects to the platform
with its own device token, and sends receipts to a printer. Today it supports
**network receipt printers that accept ESC/POS on a TCP port (usually 9100)**,
plus a "file" printer that writes the bytes to a file for dry runs.

## Honest status
| Piece | Verified how |
|---|---|
| Pairing, device tokens, job queue, revoke, audit | 18 tests against the real backend (in-memory Firestore stub) |
| ESC/POS command bytes | byte-for-byte tests on 58 mm and 80 mm layouts |
| Agent over real TCP | end-to-end test sends a job to a **simulated** TCP printer and checks the bytes received |
| **A physical printer** | **NOT tested.** Nothing here claims any printer brand or model works |
| USB, Bluetooth, serial printers | **Not supported** |
| Barcode scanners, weighing scales, cash drawers, biometric devices, card machines, CCTV | **Not built** |
| Non-English text (Hindi etc.) | Printed as `?`; ASCII only, `₹` becomes `Rs.` |
| Windows service / installer / auto-update | Not built: run it from a terminal for now |

Do not tell customers a specific printer is supported until the staging
checklist below passes for that model.

## How it works
1. **Owner** opens *Devices & printers* (from My Businesses) and presses *Connect a computer*: a one-time 8-character code, valid 10 minutes, stored only as a hash.
2. **Shop computer** (Node 20+ and this repository): `node bridge/agent.mjs pair CODE --name "Counter PC"`. The device token is shown once and saved in `bridge/bridge-config.json` (mode 600, git-ignored). The server keeps only its hash.
3. `node bridge/agent.mjs add-printer counter tcp 192.168.1.50 --paper 80` (or `file /tmp/slip.bin`).
4. `node bridge/agent.mjs test counter` prints a slip **locally**, with no server involved: confirms the cable/network and printer before anything else.
5. `node bridge/agent.mjs run` stays connected: a heartbeat every 30 s, polls for jobs, retries with backoff, stops on 401/402 (revoked, unsubscribed).
6. The Devices page shows each computer online/offline (seen within 90 s) and a *Print test slip* button per printer.

## Safety rules in the design
- Jobs carry **structured lines**, never raw printer bytes: the server cannot be used to push arbitrary commands at a printer. Markup and control characters are stripped; at most 80 lines of 64 characters.
- A job is handed to an agent **once**. It is never retried automatically: if the computer took it but never confirmed (2 min), it becomes **unconfirmed** and a person decides whether to reprint, because a duplicate receipt is worse than a visible question. Jobs not collected within 10 minutes expire.
- Device tokens are per computer and revocable: *Disconnect* deletes the secret, so the token stops working immediately. A suspended or unpaid business's devices get 402.
- Printer addresses (IPs) stay on the shop computer; only printer names are uploaded.
- Roles: owner/admin/manager can pair and disconnect (`bridge.manage`); cashiers can queue prints (`bridge.print`); waiters have no access.
- Pairing, queueing and revoking are audited; logs never contain tokens or codes.

## Not done yet
- **Billing screens do not send receipts to the Bridge yet.** Today only test slips are queued. Wiring each app's "Print" button is a separate, small change per app once a printer has passed staging.
- Kitchen tickets, barcode/QR label printing, scanner input, scales, cash drawer pulse.
- Packaging for non-technical owners (installer, tray icon, auto-start, auto-update).
- Rate limits are per server process, like the rest of the backend.

## Staging checklist (needs a real printer; not done)
1. Deploy backend and rules. Pair a computer; confirm it shows Online and goes Offline ~90 s after stopping the agent.
2. `test <printer>` locally on each printer model: paper comes out, columns line up on 58 mm and 80 mm, cut works, `Rs.` prints.
3. Queue a test slip from the Devices page: prints once. Pull the network cable, queue another: shows Failed with a readable reason and does not print later.
4. Kill the agent mid-job: the job shows Unconfirmed, not Printed.
5. Disconnect the computer: its agent exits with an authorization error.
6. Record the model, paper size and result per printer; only then list that model as supported.
