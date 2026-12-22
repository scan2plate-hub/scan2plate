/* Small helpers shared by the counter-style industry screens (retail, ...). */
export const $ = id => document.getElementById(id);
export const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
export const inr = n => { const v = Number(n || 0); return `${v < 0 ? "−" : ""}₹${Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
export const dmy = iso => { const [y, m, d] = String(iso || "").split("-"); return y ? `${d}/${m}/${y}` : "—"; };

let timer;
export function notify(message, ok = false) {
  const box = $("phNotice");
  box.textContent = message;
  box.classList.toggle("ok", ok);
  box.hidden = !message;
  clearTimeout(timer);
  if (message) timer = setTimeout(() => { box.hidden = true; }, ok ? 4000 : 9000);
}

export function sessionBusinessId() {
  try {
    const s = JSON.parse(localStorage.getItem("scan2plate_user") || localStorage.getItem("scan2serve_user") || "{}");
    return String(s.restaurantId || localStorage.getItem("scan2plate_last_restaurant_id") || "");
  } catch { return ""; }
}
