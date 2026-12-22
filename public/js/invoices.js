import { auth } from "./firebase.js?v=s2p-1eeb456a3343";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getBackendBaseUrl } from "./common.js?v=s2p-1eeb456a3343";
import { $, esc, notify } from "./counter-ui.js?v=s2p-1eeb456a3343";
import { STATE_CODES } from "./invoice-core.js?v=s2p-1eeb456a3343";

const state = { busy: false, businesses: [] };
const rupees = paise => `₹${(Number(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dmy = iso => (iso ? iso.split("-").reverse().join("-") : "");

async function api(method, path, body) {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/invoices${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function renderInvoice(i) {
  const split = i.intraState
    ? `<tr><td>CGST @ ${i.ratePercent / 2}%</td><td class="n">${rupees(i.cgstPaise)}</td></tr><tr><td>SGST @ ${i.ratePercent / 2}%</td><td class="n">${rupees(i.sgstPaise)}</td></tr>`
    : `<tr><td>IGST @ ${i.ratePercent}%</td><td class="n">${rupees(i.igstPaise)}</td></tr>`;
  $("invDoc").innerHTML = `
    <h1>Tax Invoice</h1><div class="ph-muted">Original for recipient</div>
    <div class="cols">
      <div><h3>Invoice</h3><div><b>${esc(i.number)}</b></div><div>Date: ${esc(dmy(i.date))}</div><div>Payment date: ${esc(dmy(i.paymentDate))}</div><div>Payment reference: ${esc(i.paymentId)}</div></div>
      <div><h3>Supplier</h3><div><b>${esc(i.supplier.legalName)}</b></div><div>${esc(i.supplier.address)}</div><div>GSTIN: ${esc(i.supplier.gstin)}</div><div>PAN: ${esc(i.supplier.pan)}</div>${i.supplier.cin ? `<div>CIN: ${esc(i.supplier.cin)}</div>` : ""}</div>
    </div>
    <div class="cols">
      <div><h3>Billed to</h3><div><b>${esc(i.recipient.name)}</b></div>${i.recipient.address ? `<div>${esc(i.recipient.address)}</div>` : ""}${i.recipient.gstin ? `<div>GSTIN: ${esc(i.recipient.gstin)}</div>` : "<div>GSTIN: not provided (unregistered)</div>"}</div>
      <div><h3>Place of supply</h3><div>${esc(i.placeOfSupply.name)}${i.placeOfSupply.code ? ` (${esc(i.placeOfSupply.code)})` : ""}</div><div>SAC: ${esc(i.sac)}</div></div>
    </div>
    <table>
      <thead><tr><th>Description</th><th class="n">Amount</th></tr></thead>
      <tbody>
        <tr><td>${esc(i.description)}</td><td class="n">${rupees(i.taxablePaise)}</td></tr>
        <tr><td><b>Taxable value</b></td><td class="n"><b>${rupees(i.taxablePaise)}</b></td></tr>
        ${split}
        <tr><td><b>Total (inclusive of GST)</b></td><td class="n"><b>${rupees(i.totalPaise)}</b></td></tr>
      </tbody>
    </table>
    <div class="words">${esc(i.totalInWords)}</div>
    <p class="fine">This is a computer-generated invoice for a payment already received, so it needs no signature. The amount shown is the amount you paid. Tax has been calculated out of it at ${esc(i.ratePercent)}%.</p>`;
  $("listView").hidden = true; $("viewView").hidden = false;
  document.title = `Invoice ${i.number} · Scan2Plate`;
}

async function loadList() {
  const { invoices } = await api("GET", "/mine");
  $("invEmpty").hidden = invoices.length > 0;
  $("invRows").innerHTML = invoices.map(i => `<tr><td>${esc(i.number)}</td><td>${esc(dmy(i.date))}</td><td>${esc(i.recipient.name)}</td><td>${rupees(i.totalPaise)}</td><td><a class="ph-btn small" href="./invoices.html?id=${encodeURIComponent(i.id)}">View</a></td></tr>`).join("");
}

async function loadBilling() {
  const token = await auth.currentUser.getIdToken();
  const me = await fetch(`${getBackendBaseUrl()}/api/platform/me/businesses`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => ({}));
  state.businesses = (me.businesses || []).filter(b => b.role === "owner");
  $("bdBusiness").innerHTML = state.businesses.map(b => `<option value="${esc(b.id)}">${esc(b.name || b.id)}</option>`).join("");
  $("bdState").innerHTML = `<option value="">Not sure / not applicable</option>` + Object.values(STATE_CODES).map(n => `<option>${esc(n)}</option>`).join("");
  $("bdForm").hidden = state.businesses.length === 0;
  if (state.businesses.length) await fillForm();
}
async function fillForm() {
  const { billingDetails: d = {} } = await api("GET", `/business/${encodeURIComponent($("bdBusiness").value)}/billing-details`);
  $("bdName").value = d.legalName || ""; $("bdGstin").value = d.gstin || ""; $("bdState").value = d.state || ""; $("bdAddress").value = d.address || "";
}
$("bdBusiness").addEventListener("change", () => fillForm().catch(e => notify(e.message)));
$("bdForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (state.busy) return; state.busy = true;
  try {
    await api("POST", `/business/${encodeURIComponent($("bdBusiness").value)}/billing-details`, { legalName: $("bdName").value, gstin: $("bdGstin").value, state: $("bdState").value, address: $("bdAddress").value });
    notify("Billing details saved. They will appear on your next invoice.", true);
  } catch (error) { notify(error.message); } finally { state.busy = false; }
});
$("printBtn").addEventListener("click", () => window.print());

onAuthStateChanged(auth, async user => {
  if (!user) return window.location.assign("./login.html");
  const id = new URLSearchParams(location.search).get("id");
  try {
    if (id) { renderInvoice((await api("GET", `/${encodeURIComponent(id)}`)).invoice); return; }
    await loadList(); await loadBilling();
  } catch (error) { notify(error.message); }
});
