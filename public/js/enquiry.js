/* The enquiry form on /contact, /demo and /pricing. */
document.querySelectorAll("[data-seo-form]").forEach(form => {
  const wanted = new URLSearchParams(location.search).get("product");
  if (wanted && form.elements.product && [...form.elements.product.options].some(o => o.value === wanted)) form.elements.product.value = wanted;
  form.addEventListener("submit", event => {
    event.preventDefault();
    const status = form.querySelector(".seo-form-status");
    const data = new FormData(form);
    const email = String(data.get("email") || "");
    const phone = String(data.get("phone") || "");
    if (!form.checkValidity() || !email.includes("@") || phone.replace(/\D/g, "").length < 8) {
      status.textContent = "Please enter your name, valid email, phone, business name, and message.";
      status.className = "seo-form-status error";
      form.reportValidity();
      return;
    }
    // This form has no server behind it, so it must not claim to have sent
    // anything. It writes the message, and the visitor presses send.
    const chosen = form.elements.product?.selectedOptions[0];
    const text = ["Enquiry from scan2plate.com", `Name: ${data.get("name")}`, `Business: ${data.get("business")}`, `Phone: ${phone}`, `Email: ${email}`, chosen?.value && `About: ${chosen.textContent}`, "", data.get("message")].filter(line => line !== undefined && line !== false && line !== "" || line === "").join("\n");
    window.open(`https://wa.me/919142579601?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    status.innerHTML = "WhatsApp has opened with your message. Press send there to reach us. Prefer email? <a>Send it by email instead</a>.";
    status.querySelector("a").href = `mailto:info@scan2plate.com?subject=${encodeURIComponent("Enquiry from " + data.get("business"))}&body=${encodeURIComponent(text)}`;
    status.className = "seo-form-status success";
  });
});
