/* SCAN2PLATE home page behaviour: menus, tabs, the pricing illustration and the demo form.
   No framework and no third-party code. The customer ordering screen that shares index.html
   has its own scripts and is not touched here. */
const PRICE_FALLBACK = 499;
const API = "https://scan2plate.onrender.com";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const inr = n => `\u20B9${n.toLocaleString("en-IN")}`;

/* ---- navigation: dropdowns and the mobile menu ---- */
const nav = $("#hNav"), menuBtn = $(".h-menu-btn");
function closeMenus(except) {
  $$(".h-dd-btn").forEach(b => { if (b !== except) { b.setAttribute("aria-expanded", "false"); $("#" + b.getAttribute("aria-controls")).hidden = true; } });
}
$$(".h-dd-btn").forEach(btn => btn.addEventListener("click", () => {
  const open = btn.getAttribute("aria-expanded") === "true";
  closeMenus(btn);
  btn.setAttribute("aria-expanded", String(!open)); $("#" + btn.getAttribute("aria-controls")).hidden = open;
}));
document.addEventListener("click", e => { if (!e.target.closest(".h-dd")) closeMenus(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") { const b = $(".h-dd-btn[aria-expanded=true]"); closeMenus(); b?.focus(); if (nav?.classList.contains("open")) { nav.classList.remove("open"); menuBtn.setAttribute("aria-expanded", "false"); menuBtn.focus(); } } });
menuBtn?.addEventListener("click", () => { const open = nav.classList.toggle("open"); menuBtn.setAttribute("aria-expanded", String(open)); });
nav?.addEventListener("click", e => { if (e.target.closest("a") && nav.classList.contains("open")) { nav.classList.remove("open"); menuBtn.setAttribute("aria-expanded", "false"); } });

/* ---- industry tabs (arrow keys, Home, End) ---- */
const tabs = $$("[data-tabs] [role=tab]");
function selectTab(tab, focus) {
  tabs.forEach(t => { const on = t === tab; t.setAttribute("aria-selected", String(on)); t.tabIndex = on ? 0 : -1; $("#" + t.getAttribute("aria-controls")).hidden = !on; });
  if (focus) tab.focus();
}
tabs.forEach((t, i) => {
  t.addEventListener("click", () => selectTab(t));
  t.addEventListener("keydown", e => {
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault(); selectTab(tabs[(next + tabs.length) % tabs.length], true);
  });
});

/* ---- pricing illustration: price x the businesses ticked ---- */
const eq = $(".h-eq");
if (eq) {
  const price = Number(eq.dataset.price) || PRICE_FALLBACK;
  const row = $("#eqRow"), total = $("#eqTotal"), note = $("#eqNote");
  const render = () => {
    const picked = $$("input[name=calc]:checked");
    row.innerHTML = picked.map((c, i) => {
      const label = $("b", c.parentElement).textContent, icon = $(".h-i", c.parentElement).outerHTML;
      return `${i ? '<span class="h-eq-op" aria-hidden="true">+</span>' : ""}<div class="h-eq-item">${icon}<strong>${label}</strong><span>${inr(price)}/month</span></div>`;
    }).join("") || '<div class="h-eq-item"><span>Tick a business below</span></div>';
    total.textContent = `${inr(price * picked.length)}/month`;
    const soon = picked.filter(c => $(".h-chip", c.parentElement).classList.contains("soon")).length;
    note.textContent = `Example: ${picked.length} ${picked.length === 1 ? "business" : "businesses"} at ${inr(price)} each, inclusive of GST.` + (soon ? ` ${soon} of these ${soon === 1 ? "is" : "are"} Coming soon and cannot be subscribed to yet.` : "");
  };
  $$("input[name=calc]").forEach(c => c.addEventListener("change", render));
}

/* ---- "Request a demo" on a card preselects that software ---- */
$$("[data-software]").forEach(a => a.addEventListener("click", () => {
  const sel = $("#demoForm select[name=software]"), cat = $("#demoForm select[name=category]");
  if (sel) sel.value = a.dataset.software;
  if (cat && !cat.value) cat.value = a.dataset.software;
}));

/* ---- demo form: checked here, checked again and stored by the backend (POST /api/leads) ---- */
const form = $("#demoForm"), statusEl = $("#demoStatus");
const say = (msg, ok) => { statusEl.textContent = msg; statusEl.className = `h-form-status ${ok ? "ok" : "err"}`; };
form?.addEventListener("submit", async e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const phone = String(data.phone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  const bad = [];
  if (String(data.name || "").trim().length < 2) bad.push("name");
  if (String(data.business || "").trim().length < 2) bad.push("business");
  if (!data.category) bad.push("category");
  if (!/^[6-9]\d{9}$/.test(phone)) bad.push("phone");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(data.email || "").trim())) bad.push("email");
  if (String(data.city || "").trim().length < 2) bad.push("city");
  $$("input,select,textarea", form).forEach(f => f.removeAttribute("aria-invalid"));
  if (bad.length) {
    bad.forEach(n => $(`[name=${n}]`, form)?.setAttribute("aria-invalid", "true"));
    $(`[name=${bad[0]}]`, form).focus();
    return say("Please check the highlighted fields. We need your name, business, category, a 10-digit mobile number, a valid email and your city.", false);
  }
  const button = $("button[type=submit]", form); button.disabled = true; say("Sending…", true);
  try {
    const res = await fetch(`${API}/api/leads`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.success === false) throw new Error(out.error || "Request failed");
    form.reset(); say("Thank you. We have your enquiry and will contact you soon.", true);
  } catch (error) {
    say(`${error.message === "Failed to fetch" ? "We could not reach our server." : error.message} You can also call +91 9142579601 or email info@scan2plate.com.`, false);
  } finally { button.disabled = false; }
});
