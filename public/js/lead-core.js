/* =========================================================
   LEAD (DEMO ENQUIRY) RULES, no I/O. Shared by the home-page form and the backend,
   so both enforce the same limits. The backend is the one that matters.
========================================================= */
import { PRODUCTS } from "./products-catalog.js?v=s2p-93757c271fbd";

export const LEAD_CATEGORIES = [...PRODUCTS.map(p => p.id), "other"];
export const LEAD_SOFTWARE = [...PRODUCTS.map(p => p.id), "not-sure"];

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateLead(input = {}) {
  const errors = [];
  const name = text(input.name, 80), business = text(input.business, 100), city = text(input.city, 60);
  const phone = String(input.phone || "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  const email = text(input.email, 120).toLowerCase();
  const category = String(input.category || "").toLowerCase(), software = String(input.software || "not-sure").toLowerCase();
  const message = text(input.message, 600);
  if (name.length < 2) errors.push("Enter your full name.");
  if (business.length < 2) errors.push("Enter your business name.");
  if (!LEAD_CATEGORIES.includes(category)) errors.push("Choose your business category.");
  if (!/^[6-9]\d{9}$/.test(phone)) errors.push("Enter a valid 10-digit Indian mobile number.");
  if (!EMAIL.test(email)) errors.push("Enter a valid email address.");
  if (city.length < 2) errors.push("Enter your city.");
  if (!LEAD_SOFTWARE.includes(software)) errors.push("Choose the software you are interested in.");
  return { ok: !errors.length, errors, value: { name, business, category, phone, email, city, software, message } };
}
