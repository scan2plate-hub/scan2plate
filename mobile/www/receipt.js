"use strict";
/* Shared offline receipt builder. Layout matches the Scan2Plate thermal bill:
   logo, name, address, Ph, GSTIN, Order No + Table, ITEM/RATE/QTY/T.VALUE grid,
   Sub Total, CGST/SGST, Grand Total, Payable Amount, Paid by, FSSAI, footer.
   Plain UMD (no build step) so desktop and mobile load the identical file. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Scan2PlateReceipt = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function money(v) { return (Number(v) || 0).toFixed(2); }
  function pct(v) { return (Number(v) || 0).toFixed(2); }
  function pad2(n) { return String(n).padStart(2, "0"); }

  // 27-10-2026 01:49 PM
  function formatDate(iso) {
    var d = new Date(iso || Date.now());
    var h = d.getHours(), ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return pad2(d.getDate()) + "-" + pad2(d.getMonth() + 1) + "-" + d.getFullYear() + " " + pad2(h) + ":" + pad2(d.getMinutes()) + " " + ampm;
  }

  function tableLabel(tableNo) {
    var t = String(tableNo == null ? "" : tableNo).trim();
    if (!t) return "";
    return /^(takeaway|parcel|delivery|table)/i.test(t) ? t : "Table " + t;
  }

  function buildReceiptHtml(order, totals, restaurant) {
    var r = restaurant || {};
    var taxPercent = Number(r.taxPercent || 0);
    var half = taxPercent / 2;
    var items = (order.items || []).map(function (item) {
      var qty = Number(item.qty || item.quantity || 0), price = Number(item.price || 0);
      var variant = item.variant || item.variantName || item.size || "";
      return '<div class="r-row"><span class="r-name">' + esc(item.name) + '</span><span class="r-num">' + money(price) +
        '</span><span class="r-qty">' + qty + '</span><span class="r-num">' + money(price * qty) + "</span></div>" +
        (variant ? '<div class="r-variant">(' + esc(variant) + ")</div>" : "");
    }).join("");
    var method = String(order.paymentMethod || "cash");
    var paidBy = method.charAt(0).toUpperCase() + method.slice(1).toLowerCase();
    var total = (totals && totals.grandTotal) || 0;
    var kv = function (label, value, cls) {
      return '<div class="r-kv ' + (cls || "") + '"><span>' + label + "</span><span>" + value + "</span></div>";
    };
    return (
      '<div class="r-wrap">' +
      (r.logoDataUrl ? '<div class="r-center"><img class="r-logo" src="' + esc(r.logoDataUrl) + '" alt=""></div>' : "") +
      '<div class="r-center r-title">' + esc(r.name || "Restaurant") + "</div>" +
      (r.address ? '<div class="r-center r-small">' + esc(r.address) + "</div>" : "") +
      (r.phone ? '<div class="r-center r-small">Ph: ' + esc(r.phone) + "</div>" : "") +
      (r.gstNumber ? '<div class="r-center r-small">GSTIN: ' + esc(r.gstNumber) + "</div>" : "") +
      '<hr><div class="r-center">Order No: ' + esc(order.localOrderNo) + (order.tableNo ? "&nbsp;&nbsp;" + esc(tableLabel(order.tableNo)) : "") + "</div>" +
      '<div class="r-center">' + formatDate(order.createdAt) + "</div><hr>" +
      '<div class="r-row r-head"><span class="r-name">ITEM</span><span class="r-num">RATE</span><span class="r-qty">QTY</span><span class="r-num">T.VALUE</span></div><hr>' +
      items + "<hr>" +
      kv("Sub Total:", money(totals.itemsTotal)) +
      (totals.discountAmount ? kv("Discount:", "-" + money(totals.discountAmount)) : "") +
      (taxPercent ? kv("CGST " + pct(half) + "%:", money(totals.tax / 2)) + kv("SGST " + pct(half) + "%:", money(totals.tax / 2)) : "") +
      kv("Grand Total:", money(total)) + "<hr>" +
      kv("Payable Amount:", money(total), "r-bold") + "<hr>" +
      '<div class="r-center">Paid by: ' + esc(paidBy) + "</div>" +
      (method.toLowerCase() !== "cash" ? '<div class="r-center">*** PAYMENT CONFIRMATION PENDING ***</div>' : "") +
      (r.fssaiNumber ? '<div class="r-center">FSSAI: ' + esc(r.fssaiNumber) + "</div>" : "") +
      '<div class="r-center r-gap">Thank you, visit again!</div>' +
      '<div class="r-center">Powered by Scan2Plate POS</div></div>'
    );
  }

  // Print CSS: 80mm paper, fixed columns so RATE / QTY / T.VALUE line up,
  // item names wrap instead of pushing numbers off the edge.
  var RECEIPT_CSS =
    "#printArea{font:12px/1.35 monospace;color:#000;width:72mm}" +
    "#printArea .r-center{text-align:center}#printArea .r-small{font-size:11px}" +
    "#printArea .r-title{font-size:20px;font-weight:700;margin:2px 0}" +
    "#printArea .r-logo{max-width:60mm;max-height:22mm;margin-bottom:4px}" +
    "#printArea .r-row{display:grid;grid-template-columns:1fr 14mm 8mm 17mm;column-gap:2px;margin:1px 0}" +
    "#printArea .r-name{word-break:break-word}#printArea .r-num{text-align:right}#printArea .r-qty{text-align:center}" +
    "#printArea .r-head{font-weight:700}#printArea .r-variant{padding-left:4px;font-size:11px}" +
    "#printArea .r-kv{display:flex;justify-content:flex-end;gap:10px}" +
    "#printArea .r-kv span:last-child{min-width:20mm;text-align:right}#printArea .r-bold{font-weight:700;font-size:14px}" +
    "#printArea .r-gap{margin-top:8px}#printArea hr{border:none;border-top:1px dashed #000;margin:4px 0}";

  return { buildReceiptHtml: buildReceiptHtml, RECEIPT_CSS: RECEIPT_CSS, formatDate: formatDate };
});
