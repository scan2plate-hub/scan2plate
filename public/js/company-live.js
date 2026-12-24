/* Keeps the company details on public pages in step with what the Super Admin
   saved. The page already contains the details it was built with (so search
   engines and visitors without JavaScript see them); this only replaces the
   text if a newer saved version exists. It never writes HTML: textContent and
   href only. If anything fails, the built text stays. */
(function () {
  var API = "https://scan2plate.onrender.com/api/platform/company";
  var KEY = "s2p_company_live";
  var FIELD = /^[a-zA-Z]+$/;

  function apply(company) {
    if (!company || !(company.version > 0)) return;
    var nodes = document.querySelectorAll("[data-co]");
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i], key = node.getAttribute("data-co");
      if (!FIELD.test(key) || typeof company[key] !== "string" || !company[key]) continue;
      node.textContent = company[key];
      if (node.hasAttribute("data-co-mail")) node.setAttribute("href", "mailto:" + encodeURIComponent(company[key]).replace(/%40/g, "@"));
      if (node.hasAttribute("data-co-tel")) node.setAttribute("href", "tel:" + company[key].replace(/[^+\d]/g, ""));
    }
  }

  try {
    var cached = JSON.parse(sessionStorage.getItem(KEY) || "null");
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return apply(cached.company);
  } catch (e) { /* ignore a bad cache */ }

  fetch(API, { headers: { Accept: "application/json" } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (!data || !data.company) return;
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), company: data.company })); } catch (e) { /* storage may be off */ }
      apply(data.company);
    })
    .catch(function () { /* keep the built text */ });
})();
