import { app, db, auth } from "./firebase.js?v=s2p-4b00a4bc9340";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  onSnapshot,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { signOut, reauthenticateWithCredential, EmailAuthProvider } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { mountSafeReset } from "./safe-reset.js?v=s2p-4b00a4bc9340";
import { extractTextFromPdf, parseSupplierBillText, renderPdfFirstPage } from "./bill-import-service.js?v=s2p-4b00a4bc9340";
import { canAccessModule, resolveAllowedModules, getBackendBaseUrl, calculateOrderTotals, taxPercentFromSettings, getBusinessDate, normalizeResetTime, installAppSafety, registerCleanup, guardedAction, closeStaleOverlays, readValidatedLocal, debounce, setHtmlIfChanged, formatBillSerial, billDisplayNumber, allocateFromCounter, currencyFormatter, takeWindow, resetWindow, openWindowFully, showMoreMarkup, bindShowMore, reconcileKeyedList, resetKeyedList, resolveActiveRestaurantId } from "./common.js?v=s2p-4b00a4bc9340";
import { subscribeOrders, refreshOrders, getLoadedOrders } from "./orders-store.js?v=s2p-4b00a4bc9340";
import { applyBusinessTypeUi, typeSpecificSettingFields } from "./business-type-ui.js?v=s2p-4b00a4bc9340";
import { resolveBusinessType } from "./business-types.js?v=s2p-4b00a4bc9340";
import { loadPlanLimits, checkLimit, checkLimitFor } from "./plan-limits.js?v=s2p-4b00a4bc9340";
import { normalizeOrderType, orderTypeLabel, orderTypeOf, needsTable, needsDeliveryAddress, deliveryFeeFor, formatDeliveryAddress, orderDestinationText, validateOrderTypeDetails } from "./order-types.js?v=s2p-4b00a4bc9340";
import { CLOSED_WORKFLOW_STATUSES, openBillForTable, tableSelectionPlan } from "./table-bills.js?v=s2p-4b00a4bc9340";
import { ALL_CATEGORIES, categoryListModel, resolveSelectedCategory, itemMatches } from "./menu-categories.js?v=s2p-4b00a4bc9340";
import { PAYMENT_METHODS, billActionState, paymentMethodLabel } from "./billing-actions.js?v=s2p-4b00a4bc9340";

installAppSafety({ pageName: "Admin Dashboard", stuckTimeoutMs: 18000 });

/* =========================================================
   LOGIN / USER
========================================================= */
const rawUser =
  localStorage.getItem("scan2plate_user") ||
  localStorage.getItem("scan2serve_user");

if (!rawUser) {
  alert("Please login first.");
  window.location.href = "./admin-login.html";
  throw new Error("No login data");
}

let currentUser = readValidatedLocal(localStorage.getItem("scan2plate_user") ? "scan2plate_user" : "scan2serve_user", null, value => value && typeof value === "object");
if (!currentUser) {
  localStorage.removeItem("scan2plate_user");
  localStorage.removeItem("scan2serve_user");
  alert("Login session invalid. Please login again.");
  window.location.href = "./admin-login.html";
  throw new Error("Invalid login data");
}

// A super admin opening this from the console has no business of their own,
// so the id rides in the link. An owner or staff member stays pinned to
// theirs; see resolveActiveRestaurantId in common.js.
const { restaurantId, fromSuperAdminLink } = resolveActiveRestaurantId(currentUser.restaurantId);

if (!restaurantId) {
  alert("Restaurant ID not found. Please login again.");
  window.location.href = "./admin-login.html";
  throw new Error("Restaurant ID missing");
}
// Remembering a business a SUPER ADMIN was inspecting would leave the owner
// of this browser pointed at it on their next sign-in, which is the fault
// this whole change exists to fix.
if (!fromSuperAdminLink) {
  localStorage.setItem("restaurantId", restaurantId);
  localStorage.setItem("scan2plate_last_restaurant_id", restaurantId);
}

const isDevHost = ["localhost", "127.0.0.1"].includes(location.hostname);
const devLog = (...args) => { if (isDevHost) console.log("[Scan2Plate Admin]", ...args); };
const devError = (...args) => console.error("[Scan2Plate Admin]", ...args);
let adminInitialLoadDone = false;
let adminLoadTimeout = null;

function ensureLoadingNotice() {
  let notice = document.getElementById("adminLoadingNotice");
  if (notice) return notice;
  notice = document.createElement("div");
  notice.id = "adminLoadingNotice";
  notice.style.cssText = "position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:99999;display:none;max-width:min(92vw,520px);padding:14px 16px;border-radius:12px;background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;box-shadow:0 14px 45px rgba(0,0,0,.12);font-size:13px;font-weight:700;";
  notice.innerHTML = `<div id="adminLoadingNoticeText">Taking longer than expected. Please check internet and retry.</div><div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;"><button id="adminRetryLoadBtn" class="btn btn-sm btn-primary" type="button">Retry</button><button id="adminLoginAgainBtn" class="btn btn-sm btn-outline" type="button">Logout/Login Again</button></div>`;
  document.body.appendChild(notice);
  document.getElementById("adminRetryLoadBtn")?.addEventListener("click", async event => {
    const button = event.currentTarget;
    if (button.dataset.busy === "true") return; // prevent duplicate retry clicks
    button.dataset.busy = "true";
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Retrying...";
    try {
      // Refresh the ID token first: a stale/expired token is a common cause of
      // permission-denied that a page reload would also fix, but this is faster
      // and re-runs only the failed data load instead of the whole app.
      if (auth.currentUser) {
        try { await auth.currentUser.getIdToken(true); } catch (refreshErr) { console.error("Retry token refresh failed", refreshErr); }
      }
      await withTimeout(loadOrders(), 20000, "Retry timed out. Please refresh the page.");
      hideLoadingNotice();
    } catch (retryErr) {
      devError("Manual retry failed", retryErr);
      markInitialLoadFailed("Retry failed. Please refresh the page.", retryErr);
    } finally {
      button.disabled = false;
      button.textContent = originalText;
      button.dataset.busy = "false";
    }
  });
  document.getElementById("adminLoginAgainBtn")?.addEventListener("click", () => {
    localStorage.removeItem("scan2plate_user");
    localStorage.removeItem("scan2serve_user");
    location.href = "./admin-login.html";
  });
  return notice;
}

// Staff never see a raw Firebase error. The technical detail goes to the
// console (for support/diagnosis); the panel only shows a plain-language
// message plus the two things a user can actually do about it.
function showLoadingNotice(message = "Taking longer than expected. Please check internet and retry.", error = null) {
  const notice = ensureLoadingNotice();
  const text = document.getElementById("adminLoadingNoticeText");
  if (text) text.textContent = message;
  if (error) devError("Admin Dashboard load problem", { detail: String(error?.message || error), restaurantId });
  notice.style.display = "block";
}

function hideLoadingNotice() {
  const notice = document.getElementById("adminLoadingNotice");
  if (notice) notice.style.display = "none";
}

function startInitialLoadTimeout(pageName = "Admin Dashboard") {
  clearTimeout(adminLoadTimeout);
  safeSetLoading(true);
  adminLoadTimeout = setTimeout(() => {
    if (!adminInitialLoadDone) showLoadingNotice("Taking longer than expected. Please check internet and retry.", `${pageName} load exceeded 8 seconds. restaurantId=${restaurantId || "missing"}`);
  }, 8000);
}

function markInitialLoadDone() {
  adminInitialLoadDone = true;
  clearTimeout(adminLoadTimeout);
  safeSetLoading(false);
  hideLoadingNotice();
}

// A failed load must still clear the loading state (so installAppSafety's
// generic stuck-page fallback doesn't ALSO pop up a second, redundant
// "still loading" box on top of this one) while keeping the specific
// error + Retry panel visible.
function markInitialLoadFailed(message, error = null) {
  adminInitialLoadDone = true;
  clearTimeout(adminLoadTimeout);
  safeSetLoading(false);
  showLoadingNotice(message, error);
}

function safeSetLoading(isLoading, target = document.body) {
  if (!target?.classList) return;
  target.classList.toggle("is-loading", Boolean(isLoading));
}

// Unsubscribes ONLY the listeners handed to it.
//
// This used to finish with cleanupRegisteredListeners(), which tears down every
// listener registered anywhere in the app. startInventoryListeners() calls this
// during boot, so it was silently killing the listeners created before it — the
// menu and the staff-accounts list — leaving both permanently stale: a menu
// edit or a staff edit would not appear until a full page reload. Page-level
// teardown still happens via the pagehide/beforeunload handlers in common.js.
function cleanupFirestoreListeners(...listeners) {
  listeners.forEach(unsubscribe => {
    try {
      if (typeof unsubscribe === "function") unsubscribe();
    } catch (error) {
      devError("Firestore listener cleanup failed", error);
    }
  });
}

/* =========================================================
   SUBSCRIPTION PROTECTION
========================================================= */
const subscriptionLockEl = document.getElementById("subscriptionLock");
const subscriptionRestaurantNameEl = document.getElementById("subscriptionRestaurantName");
const subscriptionPlanNameEl = document.getElementById("subscriptionPlanName");
const subscriptionExpiryDateEl = document.getElementById("subscriptionExpiryDate");
const subscriptionSupportEl = document.getElementById("subscriptionSupport");
const renewSubscriptionBtn = document.getElementById("renewSubscriptionBtn");
const contactSuperAdminBtn = document.getElementById("contactSuperAdminBtn");
const subscriptionLogoutBtn = document.getElementById("subscriptionLogoutBtn");
let isSubscriptionLocked = false;
let currentRestaurantPlan = "advance";
let canUseOrdering = true;

function subscriptionDate(value) {
  if (!value) return null;
  if (value.toDate) return value.toDate();
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isRestaurantExpired(restaurantData = {}) {
  const status = String(restaurantData.status || "").toLowerCase();
  const subscriptionStatus = String(restaurantData.subscriptionStatus || "").toLowerCase();
  if (["expired", "suspended"].includes(status) || subscriptionStatus === "expired") return true;
  const expiry = subscriptionDate(restaurantData.planExpiryDate || restaurantData.expiryDate);
  if (!expiry) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  expiry.setHours(0, 0, 0, 0);
  return expiry < today;
}

function getRestaurantPlan(restaurantData = {}) { return String(restaurantData.plan || "advance").toLowerCase(); }
function isBasicPlan(restaurantData = {}) { return getRestaurantPlan(restaurantData) === "basic"; }
function applyPlanAccess(restaurantData = {}) {
  currentRestaurantPlan = getRestaurantPlan(restaurantData);
  canUseOrdering = !isBasicPlan(restaurantData) && !isRestaurantExpired(restaurantData);
  const basic = isBasicPlan(restaurantData);
  document.getElementById("basicPlanNotice")?.classList.toggle("hidden", !basic);
  ["orders", "billing", "kot"].forEach(section => {
    document.getElementById(`section-${section}`)?.classList.toggle("hidden", basic);
    document.querySelector(`.nav-item[data-section="${section}"]`)?.classList.toggle("hidden", basic);
  });
  document.querySelectorAll('[data-action="new-order"],[data-action="print-kot"],[data-action="print-bill"]').forEach(button => button.classList.toggle("hidden", basic));
}

function clearAdminSession() {
  localStorage.removeItem("scan2plate_user");
  localStorage.removeItem("scan2serve_user");
  localStorage.removeItem("scan2plate_last_restaurant_id");
}

function showSubscriptionLock(restaurantData = {}) {
  isSubscriptionLocked = true;
  document.body.classList.add("subscription-locked");
  subscriptionRestaurantNameEl.textContent = restaurantData.restaurantName || restaurantData.name || restaurantId;
  subscriptionPlanNameEl.textContent = String(restaurantData.plan || "Basic").replace(/^./, char => char.toUpperCase());
  const expiry = subscriptionDate(restaurantData.planExpiryDate || restaurantData.expiryDate);
  subscriptionExpiryDateEl.textContent = expiry ? expiry.toLocaleDateString("en-IN") : "Subscription inactive";
  try {
    const support = JSON.parse(localStorage.getItem("scan2plate_super_settings") || "{}");
    const contact = [support.supportPhone, support.supportEmail].filter(Boolean).join(" · ");
    // Renewal is self-service now, so support is an alternative rather than
    // the only route.
    if (contact) subscriptionSupportEl.textContent = `Renew below, or contact Scan2Plate Support: ${contact}`;
  } catch {}
  subscriptionLockEl?.classList.add("show");
}

async function checkRestaurantSubscription() {
  try {
    const restaurantSnap = await getDoc(doc(db, "restaurants", restaurantId));
    if (restaurantSnap.exists() && isRestaurantExpired(restaurantSnap.data())) {
      applyPlanAccess(restaurantSnap.data());
      showSubscriptionLock(restaurantSnap.data());
      return true;
    }
    if (restaurantSnap.exists()) applyPlanAccess(restaurantSnap.data());
    // A renewed subscription used to hard-reload the page. The lock is just an
    // overlay, so releasing it in place restores the dashboard instantly and
    // keeps every live listener (and any half-typed bill) intact.
    if (isSubscriptionLocked) {
      isSubscriptionLocked = false;
      document.body.classList.remove("subscription-locked");
    }
    subscriptionLockEl?.classList.remove("show");
    return false;
  } catch (error) {
    devError("Subscription check failed", error);
    return false;
  }
}

renewSubscriptionBtn?.addEventListener("click", () => {
  // This used to open a mailto, or tell the owner to contact their Super
  // Admin — a dead end for someone who is trying to pay. It now goes to the
  // renewal page, which sells the plans for this business type and takes the
  // payment. "Contact Super Admin" beside it is still there for anyone who
  // would rather ask a human.
  window.location.assign("./renew.html");
});
contactSuperAdminBtn?.addEventListener("click", () => {
  const support = (() => { try { return JSON.parse(localStorage.getItem("scan2plate_super_settings") || "{}"); } catch { return {}; } })();
  if (support.supportPhone) window.location.href = `tel:${String(support.supportPhone).replace(/[^+\d]/g, "")}`;
  else if (support.supportEmail) window.location.href = `mailto:${encodeURIComponent(support.supportEmail)}`;
  else alert("Please contact your Super Admin for renewal assistance.");
});
subscriptionLogoutBtn?.addEventListener("click", async () => {
  clearAdminSession();
  try { await signOut(auth); } catch (error) { console.warn("Logout error", error); }
  window.location.href = "./admin-login.html";
});

/* =========================================================
   DOM REFS
========================================================= */
const todayOrdersEl = document.getElementById("todayOrders");
const pendingOrdersEl = document.getElementById("pendingOrders");
const todayRevenueEl = document.getElementById("todayRevenue");
const completedOrdersEl = document.getElementById("completedOrders");
const todayCashCollectionEl = document.getElementById("todayCashCollection");
const todayUpiCollectionEl = document.getElementById("todayUpiCollection");
const todayRazorpayCollectionEl = document.getElementById("todayRazorpayCollection");
const pendingOrdersBadgeEl = document.getElementById("pendingOrdersBadge");

const orderListEl = document.getElementById("orderList");
const allOrdersListEl = document.getElementById("allOrdersList");
const pendingKotListEl = document.getElementById("pendingKotList");
const kotHistoryListEl = document.getElementById("kotHistoryList");

const menuListEl = document.getElementById("menuList");
const bestSellingListEl = document.getElementById("bestSellingList");
const reportRowsEl = document.getElementById("reportRows");
const reportSummaryEl = document.getElementById("reportSummary");
const reportDateEl = document.getElementById("reportDate");
const reportMonthEl = document.getElementById("reportMonth");
const reportYearEl = document.getElementById("reportYear");
const reportStartDateEl = document.getElementById("reportStartDate");
const reportEndDateEl = document.getElementById("reportEndDate");
const applyReportRangeBtn = document.getElementById("applyReportRangeBtn");
const reportPaymentBreakdownEl = document.getElementById("reportPaymentBreakdown");
const reportBestSellingEl = document.getElementById("reportBestSelling");
const reportTableWiseEl = document.getElementById("reportTableWise");
const exportReportBtn = document.getElementById("exportReportBtn");
const printReportBtn = document.getElementById("printReportBtn");
const kotHistoryDateEl = document.getElementById("kotHistoryDate");

const tablesGridEl = document.getElementById("tablesGrid");
const tableSummaryEl = document.getElementById("tableSummary");
const tableSearchEl = document.getElementById("tableSearch");
const addTablesCountEl = document.getElementById("addTablesCount");
const addTablesBtn = document.getElementById("addTablesBtn");
const downloadAllTableQrsBtn = document.getElementById("downloadAllTableQrsBtn");
let managedTables = [];

const logoutBtn = document.getElementById("logoutBtn");
const refreshBtn = document.getElementById("refreshBtn");

const itemNameEl = document.getElementById("itemName");
const itemCategoryEl = document.getElementById("itemCategory");
const itemCategoryQuickPickEl = document.getElementById("itemCategoryQuickPick");
const itemCategoryStatusEl = document.getElementById("itemCategoryStatus");
const itemCategorySuggestionsEl = document.getElementById("itemCategorySuggestions");
const itemPriceEl = document.getElementById("itemPrice");
const itemHasVariantsEl = document.getElementById("itemHasVariants");
const itemVariantPriceFieldsEl = document.getElementById("itemVariantPriceFields");
const itemHalfPriceEl = document.getElementById("itemHalfPrice");
const itemFullPriceEl = document.getElementById("itemFullPrice");
const itemAvailableEl = document.getElementById("itemAvailable");
const itemFoodTypeEl = document.getElementById("itemFoodType");
const itemImageEl = document.getElementById("itemImage");
const itemSortOrderEl = document.getElementById("itemSortOrder");
const itemCategorySortEl = document.getElementById("itemCategorySort");
const itemInCategorySortEl = document.getElementById("itemInCategorySort");
const itemDescriptionEl = document.getElementById("itemDescription");
const menuDocIdEl = document.getElementById("menuDocId");
const saveMenuBtn = document.getElementById("saveMenuBtn");
const deleteMenuBtn = document.getElementById("deleteMenuBtn");
const clearMenuFormBtn = document.getElementById("clearMenuForm");
const menuSearchEl = document.getElementById("menuSearch");
const clearMenuSearchBtn = document.getElementById("clearMenuSearchBtn");
const downloadMenuExcelFormatBtn = document.getElementById("downloadMenuExcelFormatBtn");
const uploadMenuExcelBtn = document.getElementById("uploadMenuExcelBtn");
const menuExcelInput = document.getElementById("menuExcelInput");
const menuImportPreviewBtn = document.getElementById("menuImportPreviewBtn");
const menuFoodTypeFilterEl = document.getElementById("menuFoodTypeFilter");
const menuPriceFilterEl = document.getElementById("menuPriceFilter");
const menuMinPriceFilterEl = document.getElementById("menuMinPriceFilter");
const menuMaxPriceFilterEl = document.getElementById("menuMaxPriceFilter");
const menuSortFilterEl = document.getElementById("menuSortFilter");
const uploadMenuPdfBtn = document.getElementById("uploadMenuPdfBtn");
const menuPdfInput = document.getElementById("menuPdfInput");
const uploadMenuImageBtn = document.getElementById("uploadMenuImageBtn");
const menuImageInput = document.getElementById("menuImageInput");
const downloadMenuPdfSampleBtn = document.getElementById("downloadMenuPdfSampleBtn");
const menuImportCard = document.getElementById("menuImportCard");
const menuImportRowsEl = document.getElementById("menuImportRows");
const menuImportStatusEl = document.getElementById("menuImportStatus");
const menuImportUpdateDuplicatesEl = document.getElementById("menuImportUpdateDuplicates");
const menuImportModeEl = document.getElementById("menuImportMode");
const importMenuBtn = document.getElementById("importMenuBtn");
const cancelMenuImportBtn = document.getElementById("cancelMenuImportBtn");
let menuImportItems = [];
let menuImportInvalidCount = 0;
let menuImportWarning = "";
const inventoryUsageRowsEl = document.getElementById("inventoryUsageRows");
const addInventoryUsageBtn = document.getElementById("addInventoryUsageBtn");
const inventoryItemNameEl = document.getElementById("inventoryItemName");
const inventoryUnitEl = document.getElementById("inventoryUnit");
const inventoryCurrentStockEl = document.getElementById("inventoryCurrentStock");
const inventoryMinStockEl = document.getElementById("inventoryMinStock");
const inventoryPurchasePriceEl = document.getElementById("inventoryPurchasePrice");
const inventorySupplierNameEl = document.getElementById("inventorySupplierName");
const inventoryDocIdEl = document.getElementById("inventoryDocId");
const saveInventoryBtn = document.getElementById("saveInventoryBtn");
const clearInventoryBtn = document.getElementById("clearInventoryBtn");
const inventoryRowsEl = document.getElementById("inventoryRows");
const adjustmentItemEl = document.getElementById("adjustmentItem");
const adjustmentTypeEl = document.getElementById("adjustmentType");
const adjustmentQuantityEl = document.getElementById("adjustmentQuantity");
const adjustmentReasonEl = document.getElementById("adjustmentReason");
const saveAdjustmentBtn = document.getElementById("saveAdjustmentBtn");
const inventoryHistoryRowsEl = document.getElementById("inventoryHistoryRows");
const inventoryReportEl = document.getElementById("inventoryReport");
const inventoryMostUsedEl = document.getElementById("inventoryMostUsed");
const lowStockAlertEl = document.getElementById("lowStockAlert");
const purchaseBillFileEl = document.getElementById("purchaseBillFile");
const purchaseSupplierNameEl = document.getElementById("purchaseSupplierName");
const purchaseBillPreviewEl = document.getElementById("purchaseBillPreview");
const scanPurchaseBillBtn = document.getElementById("scanPurchaseBillBtn");
const rescanPurchaseBillBtn = document.getElementById("rescanPurchaseBillBtn");
const uploadInventoryExcelBtn = document.getElementById("uploadInventoryExcelBtn");
const inventoryExcelInput = document.getElementById("inventoryExcelInput");
const purchaseReviewEl = document.getElementById("purchaseReview");
const purchaseReviewRowsEl = document.getElementById("purchaseReviewRows");
const addPurchaseReviewRowBtn = document.getElementById("addPurchaseReviewRowBtn");
const purchaseBillNumberEl = document.getElementById("purchaseBillNumber");
const purchaseBillDateEl = document.getElementById("purchaseBillDate");
const purchaseTaxAmountEl = document.getElementById("purchaseTaxAmount");
const purchaseGrandTotalEl = document.getElementById("purchaseGrandTotal");
const savePurchaseBillBtn = document.getElementById("savePurchaseBillBtn");
const purchaseHistoryRowsEl = document.getElementById("purchaseHistoryRows");

const restaurantFieldEl = document.getElementById("restaurantField");
const businessModeFieldEl = document.getElementById("businessModeField");
const orderModeFieldEl = document.getElementById("orderModeField");
const upiFieldEl = document.getElementById("upiField");
const taxFieldEl = document.getElementById("taxField");
const phoneFieldEl = document.getElementById("phoneField");
const addressFieldEl = document.getElementById("addressField");
const logoFieldEl = document.getElementById("logoField");
const restaurantLogoUploadEl = document.getElementById("restaurantLogoUpload");
const restaurantLogoPreviewEl = document.getElementById("restaurantLogoPreview");
const removeRestaurantLogoBtn = document.getElementById("removeRestaurantLogoBtn");
const restaurantHelpNumberFieldEl = document.getElementById("restaurantHelpNumberField");
const restaurantSignatureMessageFieldEl = document.getElementById("restaurantSignatureMessageField");
const billFooterMessageFieldEl = document.getElementById("billFooterMessageField");
const dailyOrderResetTimeFieldEl = document.getElementById("dailyOrderResetTimeField");
const showQrOnPaidBillsFieldEl = document.getElementById("showQrOnPaidBillsField");
const kitchenWhatsAppFieldEl = document.getElementById("kitchenWhatsAppField");
const backendUrlFieldEl = document.getElementById("backendUrlField");
const gstFieldEl = document.getElementById("gstField");
const restaurantLatFieldEl = document.getElementById("restaurantLatField");
const restaurantLngFieldEl = document.getElementById("restaurantLngField");
const allowedOrderRadiusFieldEl = document.getElementById("allowedOrderRadiusField");
const printModeFieldEl = document.getElementById("printModeField");
const autoClosePrintWindowFieldEl = document.getElementById("autoClosePrintWindowField");
const useCurrentLocationBtn = document.getElementById("useCurrentLocationBtn");
const saveSettingsBtn = document.getElementById("saveSettingsBtn");

const manualCustomerNameEl = document.getElementById("manualCustomerName");
const manualCustomerPhoneEl = document.getElementById("manualCustomerPhone");
const manualTableNoEl = document.getElementById("manualTableNo");
const manualOrderTypeTabsEl = document.getElementById("manualOrderTypeTabs");
const tableDecBtn = document.getElementById("tableDecBtn");
const tableIncBtn = document.getElementById("tableIncBtn");
const tablePickBtnEl = document.getElementById("tablePickBtn");
const tablePickLabelEl = document.getElementById("tablePickLabel");
const tablePickPanelEl = document.getElementById("tablePickPanel");
const tablePickGridEl = document.getElementById("tablePickGrid");
const manualTableGroupEl = document.getElementById("manualTableGroup");
const manualDeliveryDetailsEl = document.getElementById("manualDeliveryDetails");
const manualTakeawayDetailsEl = document.getElementById("manualTakeawayDetails");
const manualDeliveryAddressEl = document.getElementById("manualDeliveryAddress");
const manualDeliveryLandmarkEl = document.getElementById("manualDeliveryLandmark");
const manualDeliveryPincodeEl = document.getElementById("manualDeliveryPincode");
const manualDeliveryFeeEl = document.getElementById("manualDeliveryFee");
const manualDeliveryRiderEl = document.getElementById("manualDeliveryRider");
const manualDeliveryNoteEl = document.getElementById("manualDeliveryNote");
const manualPickupTimeEl = document.getElementById("manualPickupTime");
const manualDeliveryFeeRowEl = document.getElementById("manualDeliveryFeeRow");
const manualDeliveryFeeTextEl = document.getElementById("manualDeliveryFeeText");
const manualPaymentMethodEl = document.getElementById("manualPaymentMethod");
const manualPaymentStatusEl = document.getElementById("manualPaymentStatus");
const createManualBillBtn = document.getElementById("createManualBillBtn");
const printKotFromBillingBtn = document.getElementById("printKotFromBilling");
const printKotNewItemsBtn = document.getElementById("printKotNewItemsBtn");
const printKotAllItemsBtn = document.getElementById("printKotAllItemsBtn");
const manualUpiBtn = document.getElementById("manualUpiBtn");
const clearCartBtn = document.getElementById("clearCartBtn");

const manualBillMsgEl = document.getElementById("manualBillMsg");
const manualUpiQrWrap = document.getElementById("manualUpiQrWrap");
const manualUpiQrImg = document.getElementById("manualUpiQrImg");
const manualMenuPickerEl = document.getElementById("manualMenuPicker");
const manualMenuSearchEl = document.getElementById("manualMenuSearch");
const clearManualMenuSearchBtn = document.getElementById("clearManualMenuSearchBtn");
const manualCartListEl = document.getElementById("manualCartList");
const manualItemsTotalEl = document.getElementById("manualItemsTotal");
const manualTaxTotalEl = document.getElementById("manualTaxTotal");
const manualGrandTotalTextEl = document.getElementById("manualGrandTotalText");
const manualCategoryTabsEl = document.getElementById("manualCategoryTabs");
const manualSettleRowEl = document.getElementById("manualSettleRow");
const manualMarkPaidBtn = document.getElementById("manualMarkPaidBtn");
const manualMarkUnpaidBtn = document.getElementById("manualMarkUnpaidBtn");
const manualPrintBillBtn = document.getElementById("manualPrintBillBtn");
const menuCategoryTabsEl = document.getElementById("menuCategoryTabs");

const printAllKotBtn = document.getElementById("printAllKotBtn");
const kotModal = document.getElementById("kotModal");
const billModal = document.getElementById("billModal");
const staffDeleteModal = document.getElementById("staffDeleteModal");
const staffDeleteStepPasswordEl = document.getElementById("staffDeleteStepPassword");
const staffDeleteStepConfirmEl = document.getElementById("staffDeleteStepConfirm");
const staffDeletePasswordField = document.getElementById("staffDeletePasswordField");
const staffDeleteTargetNameEl = document.getElementById("staffDeleteTargetName");
const staffDeleteErrorEl = document.getElementById("staffDeleteError");
const staffDeleteActionBtn = document.getElementById("staffDeleteActionBtn");

const kotRestaurantNameEl = document.getElementById("kotRestaurantName");
const kotNumberEl = document.getElementById("kotNumber");
const kotTableEl = document.getElementById("kotTable");
const kotDateEl = document.getElementById("kotDate");
const kotTimeEl = document.getElementById("kotTime");
const kotServerEl = document.getElementById("kotServer");
const kotItemsEl = document.getElementById("kotItems");
const kotNotesEl = document.getElementById("kotNotes");

const billRestaurantNameEl = document.getElementById("billRestaurantName");
const billLogoEl = document.getElementById("billLogo");
const billAddressEl = document.getElementById("billAddress");
const billPhoneEl = document.getElementById("billPhone");
const billGstNumberEl = document.getElementById("billGstNumber");
const billSignatureMessageEl = document.getElementById("billSignatureMessage");
const billFooterMessageEl = document.getElementById("billFooterMessage");
const billNumberEl = document.getElementById("billNumber");
const billTableEl = document.getElementById("billTable");
const billDateEl = document.getElementById("billDate");
const billCustomerEl = document.getElementById("billCustomer");
const billContactEl = document.getElementById("billContact");
const billItemsEl = document.getElementById("billItems");
const billSubtotalEl = document.getElementById("billSubtotal");
const billTaxEl = document.getElementById("billTax");
const billTotalEl = document.getElementById("billTotal");
const billPaymentMethodEl = document.getElementById("billPaymentMethod");
const billUpiQrSectionEl = document.getElementById("billUpiQrSection");
const billUpiQrImgEl = document.getElementById("billUpiQrImg");
const billQrUpiIdEl = document.getElementById("billQrUpiId");
const billQrAmountEl = document.getElementById("billQrAmount");
const billQrRestaurantEl = document.getElementById("billQrRestaurant");
const billUpiMissingEl = document.getElementById("billUpiMissing");

const userNameEl = document.getElementById("userName");
const userRoleEl = document.getElementById("userRole");
const userAvatarEl = document.getElementById("userAvatar");

/* =========================================================
   STATE
========================================================= */
let restaurantSettings = {};
let allMenuItems = [];
let manualMenuItems = [];
let allOrders = [];
let manualCart = [];
let manualOrderType = "dine_in";
let allInventoryItems = [];
let inventoryLogs = [];
let purchaseBills = [];
let reviewedPurchaseFileUrl = "";
let restaurantLogoMarkedForRemoval = false;
let currentBillOrder = null;
let selectedRestaurantLogoFile = null;
let restaurantLogoPreviewObjectUrl = "";
window.scan2plateSelectedRestaurantLogoFile = null;

let editingOrderDocId = null;
let editingOrderPublicId = null;

let selectedManualCategory = "all";
let selectedMenuCategory = "all";
let selectedOrderFilter = "active";
let selectedReportType = "daily";
let manualDiscount = { discountType: "", discountValue: 0, discountReason: "" };

let inventoryUnsubscribe = null;
let inventoryLogsUnsubscribe = null;
const adminAcceptedSnapshots = new Map();
const seenSnapshotMap = new Map();
const paymentUpdateLocks = new Set();

function currentRole() {
  return String(currentUser.role || "owner").toLowerCase();
}

function isOwnerLike() {
  return ["owner", "admin", "restaurant admin", ""].includes(currentRole());
}

async function auditLog(action, details = {}) {
  try {
    await addDoc(collection(db, "auditLogs"), {
      restaurantId,
      action,
      performedBy: currentUser.email || currentUser.name || currentUser.uid || "unknown",
      role: currentRole() || "owner",
      details,
      createdAt: serverTimestamp()
    });
  } catch (error) {
    console.warn("audit log failed", action, error);
  }
}

// A staff document may carry an explicit `permissions` list that overrides the
// role default. When it is absent (every account created before per-staff
// permissions existed) this falls back to exactly the previous role-based
// behaviour, so no existing login loses or gains access.
function currentPermissions() {
  return Array.isArray(currentUser.permissions) && currentUser.permissions.length ? currentUser.permissions : null;
}

function applyStaffPermissions() {
  const role = currentRole() || "owner";
  const moduleMap = { dashboard: "dashboard", orders: "orders", billing: "billing", kot: "kot", tables: "tables", menu: "menu", inventory: "inventory", settings: "settings", reports: "reports", staff: "staff", "offline-pos": "settings" };
  Object.entries(moduleMap).forEach(([section, moduleName]) => {
    const allowed = canAccessModule(role, moduleName, currentPermissions()) || isOwnerLike();
    document.querySelector(`.nav-item[data-section="${section}"]`)?.classList.toggle("hidden", !allowed);
    const sectionEl = document.getElementById(`section-${section}`);
    if (sectionEl && !allowed) sectionEl.innerHTML = `<div class="card"><div class="card-body" style="padding:28px;text-align:center;"><h3>Owner Only</h3><p class="muted">Owner access required. Please login with owner account.</p></div></div>`;
  });
  if (!canAccessModule(role, "dashboard", currentPermissions()) && !isOwnerLike()) {
    document.querySelector(".nav-item:not(.hidden)")?.click();
  }
  const quickActionModules = { "new-order": "billing", "print-kot": "kot", "print-bill": "billing", reports: "reports", settings: "settings" };
  Object.entries(quickActionModules).forEach(([action, moduleName]) => {
    document.querySelectorAll(`.quick-action[data-action="${action}"]`).forEach(button => {
      button.classList.toggle("hidden", !(isOwnerLike() || canAccessModule(role, moduleName, currentPermissions())));
    });
  });
  if (!isOwnerLike()) document.getElementById("quickResetDataBtn")?.remove();
}
window.scan2plateCanOpenSection = section => {
  const role = currentRole() || "owner";
  const allowed = isOwnerLike() || canAccessModule(role, section, currentPermissions());
  if (!allowed) auditLog("owner_only_access_blocked", { section });
  return allowed;
};

function ensureStaffManagementUi() {
  if (!isOwnerLike()) return;
  if (!document.querySelector('.nav-item[data-section="staff"]')) {
    document.querySelector('.nav-item[data-section="reports"]')?.insertAdjacentHTML("beforebegin", `<a class="nav-item" data-section="staff"><span class="nav-icon"><i class="fas fa-users-gear"></i></span><span>Staff</span></a>`);
  }
  if (!document.getElementById("section-staff")) {
    document.querySelector("main.main-content")?.insertAdjacentHTML("beforeend", `
      <section class="content-section" id="section-staff">
        <div class="grid-40-60">
          <div class="card">
            <div class="card-header"><h3 class="card-title"><i class="fas fa-user-plus"></i> Add Staff</h3></div>
            <div class="card-body">
              <div class="form-group"><label class="form-label">Staff Name</label><input class="form-input" id="staffNameField" /></div>
              <div class="form-group"><label class="form-label">Email ID</label><input class="form-input" id="staffEmailField" type="email" /></div>
              <div class="form-group"><label class="form-label">Password</label><input class="form-input" id="staffPasswordField" type="password" autocomplete="new-password" /></div>
              <div class="form-group"><label class="form-label">Phone optional</label><input class="form-input" id="staffPhoneField" /></div>
              <div class="form-group"><label class="form-label">Role</label><select class="form-select" id="staffRoleField"><option value="manager">Manager</option><option value="cashier">Cashier</option><option value="kitchen">Kitchen</option><option value="waiter">Waiter</option></select></div>
              <button class="btn btn-primary" id="createStaffBtn" type="button"><i class="fas fa-user-plus"></i> Create Staff</button>
              <div id="staffMessage" class="notice-box info hidden" style="margin-top:12px;"><i class="fas fa-info-circle"></i><span></span></div>
            </div>
          </div>
          <div class="card">
            <div class="card-header"><h3 class="card-title"><i class="fas fa-users"></i> Staff Accounts</h3></div>
            <div class="card-body"><div id="staffList"><div class="empty-state"><i class="fas fa-users"></i><h4>No staff loaded</h4></div></div></div>
          </div>
        </div>
      </section>
    `);
  }
  document.getElementById("createStaffBtn")?.addEventListener("click", createStaffUser);
  ensureStaffEditorUi();
  loadStaffUsers();
}

function ensureOnlineOrdersUi() {
  if (!document.querySelector('.nav-item[data-section="online-orders"]')) {
    document.querySelector('.nav-item[data-section="billing"]')?.insertAdjacentHTML("afterend", `<a class="nav-item" data-section="online-orders"><span class="nav-icon"><i class="fas fa-globe"></i></span><span>Online Orders</span></a>`);
  }
  document.querySelector('.nav-item[data-section="online-orders"]')?.addEventListener("click", event => {
    event.preventDefault();
    // switchSection flushes this section if an order changed while it was
    // hidden. Calling renderOnlineOrders() here as well re-filtered the whole
    // order history and rebuilt the page on every single visit, even when
    // nothing had changed.
    if (typeof window.switchSection === "function") window.switchSection("online-orders");
    document.getElementById("pageTitle").textContent = "Online Orders";
    document.getElementById("pageSubtitle").textContent = "Pre-orders, delivery and takeaway";
  });
  if (!document.getElementById("section-online-orders")) {
    document.querySelector("main.main-content")?.insertAdjacentHTML("beforeend", `
      <section class="content-section" id="section-online-orders">
        <div class="card">
          <div class="card-header" style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;">
            <h3 class="card-title"><i class="fas fa-globe"></i> Online Orders</h3>
            <div class="order-filters">
              <button class="filter-btn active" data-online-tab="dine_in" type="button">Dine-in Orders</button>
              <button class="filter-btn" data-online-tab="preorder" type="button">Pre-Orders</button>
              <button class="filter-btn" data-online-tab="delivery" type="button">Delivery Orders</button>
              <button class="filter-btn" data-online-tab="takeaway" type="button">Takeaway Orders</button>
            </div>
          </div>
          <div class="card-body"><div id="onlineOrdersList"></div></div>
        </div>
      </section>
    `);
  }
  document.querySelectorAll("[data-online-tab]").forEach(button => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-online-tab]").forEach(item => item.classList.remove("active"));
      button.classList.add("active");
      resetWindow(document.getElementById("onlineOrdersList"));
      renderOnlineOrders();
    });
  });
}

function ensureOnlineOrderSettingsUi() {
  if (document.getElementById("onlineOrderSettingsCard")) return;
  document.getElementById("section-settings")?.querySelector(".settings-grid")?.insertAdjacentHTML("beforeend", `
    <div class="card" id="onlineOrderSettingsCard">
      <div class="card-header"><h3 class="card-title"><i class="fas fa-calendar-check"></i> Pre-Order Settings</h3></div>
      <div class="card-body">
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;margin-bottom:12px;"><input id="preorderEnabledField" type="checkbox" /> Enable pre-order</label>
        <div class="form-row">
          <div class="form-group"><label class="form-label">Minimum advance %</label><input class="form-input" id="preorderAdvancePercentageField" type="number" min="0" max="100" value="25" /></div>
          <div class="form-group"><label class="form-label">Max booking days</label><input class="form-input" id="maxAdvanceBookingDaysField" type="number" min="0" value="7" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label class="form-label">Minimum lead time minutes</label><input class="form-input" id="minimumPreparationLeadTimeField" type="number" min="0" value="30" /></div>
          <div class="form-group"><label class="form-label">Cancellation window minutes</label><input class="form-input" id="cancellationWindowMinutesField" type="number" min="0" value="30" /></div>
        </div>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;margin-bottom:10px;"><input id="allowFullPaymentField" type="checkbox" checked /> Allow full payment</label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;margin-bottom:10px;"><input id="allowPayAtRestaurantField" type="checkbox" /> Allow pay-at-restaurant</label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;margin-bottom:10px;"><input id="enableTableReservationField" type="checkbox" checked /> Enable table reservation</label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;"><input id="automaticAcceptanceField" type="checkbox" /> Automatic acceptance</label>
      </div>
    </div>
    <div class="card" id="deliverySettingsCard">
      <div class="card-header"><h3 class="card-title"><i class="fas fa-motorcycle"></i> Delivery Settings</h3></div>
      <div class="card-body">
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;margin-bottom:12px;"><input id="deliveryEnabledField" type="checkbox" /> Enable delivery</label>
        <div class="form-row">
          <div class="form-group"><label class="form-label">Delivery radius km</label><input class="form-input" id="deliveryRadiusKmField" type="number" min="0" step="0.1" value="3" /></div>
          <div class="form-group"><label class="form-label">Minimum order value</label><input class="form-input" id="minimumOrderValueField" type="number" min="0" value="0" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label class="form-label">Delivery fee</label><input class="form-input" id="deliveryFeeField" type="number" min="0" value="0" /></div>
          <div class="form-group"><label class="form-label">Free delivery threshold</label><input class="form-input" id="freeDeliveryThresholdField" type="number" min="0" value="0" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label class="form-label">Delivery time estimate minutes</label><input class="form-input" id="estimatedDeliveryTimeField" type="number" min="0" value="45" /></div>
          <div class="form-group"><label class="form-label">Delivery hours</label><input class="form-input" id="deliveryOperatingHoursField" placeholder="10:00-22:00" /></div>
        </div>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;margin-bottom:10px;"><input id="onlinePaymentEnabledField" type="checkbox" checked /> Enable online payment</label>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;"><input id="cashOnDeliveryEnabledField" type="checkbox" /> Enable cash on delivery</label>
      </div>
    </div>
  `);
}

function onlineOrderTab() {
  return document.querySelector("[data-online-tab].active")?.dataset.onlineTab || "dine_in";
}

function orderTypeGroup(order = {}) {
  const type = String(order.orderType || order.orderMode || "").toLowerCase();
  if (type === "delivery") return "delivery";
  if (type === "takeaway") return "takeaway";
  if (type === "preorder_dine_in") return "preorder";
  return "dine_in";
}

function renderOnlineOrders() {
  const list = document.getElementById("onlineOrdersList");
  if (!list) return;
  const tab = onlineOrderTab();
  const rows = allOrders.filter(order => orderTypeGroup(order) === tab);
  // Only the first page is built. The default "Dine-in" tab matches any order
  // without an explicit orderType, so this was rendering the restaurant's
  // entire order history — the single most expensive render in the dashboard.
  const windowed = takeWindow(list, rows);
  const html = rows.length ? windowed.visible.map(order => {
    const effective = withEffectiveOrderTotals(order);
    return `<div class="order-card">
      <div class="order-header">
        <div><div class="order-id">${escapeHtml(order.orderId || order.id)}</div><div class="order-time">${escapeHtml(formatDateTime(order.createdAt))}</div></div>
        <div class="order-status ${getStatusClass(order.status)}">${escapeHtml(String(order.restaurantConfirmationStatus || order.status || "pending").replaceAll("_", " "))}</div>
      </div>
      <div class="order-customer">
        <div class="customer-avatar">${escapeHtml(String(displayCustomerName(order) || "C").charAt(0).toUpperCase())}</div>
        <div class="customer-details"><h4>${escapeHtml(displayCustomerName(order))}</h4><span>${escapeHtml(displayCustomerPhone(order) || "-")}</span></div>
        <div class="table-badge">${escapeHtml(order.orderType || order.orderMode || "dine_in")}${order.tableNumber || order.tableNo ? ` · Table ${escapeHtml(order.tableNumber || order.tableNo)}` : ""}</div>
      </div>
      ${order.deliveryAddress ? `<div style="margin:10px 0;font-size:13px;color:#555;"><strong>Address:</strong> ${escapeHtml(order.deliveryAddress)} ${order.landmark ? `· ${escapeHtml(order.landmark)}` : ""}</div>` : ""}
      ${order.expectedArrivalTime ? `<div style="margin:10px 0;font-size:13px;color:#555;"><strong>Expected:</strong> ${escapeHtml(order.expectedArrivalTime)}</div>` : ""}
      <div class="order-items">${(order.items || []).map(item => `<div class="order-item"><span><span class="qty">${Number(item.qty || item.quantity || 0)}</span>${escapeHtml(itemDisplayName(item))}</span><span>${money(Number(item.price || 0) * Number(item.qty || item.quantity || 0))}</span></div>`).join("")}</div>
      <div class="order-total"><span>${getPaymentMethodPill(order)}</span><span>${money(effective.grandTotal)}</span></div>
      <div style="font-size:13px;color:#555;margin-top:8px;">Paid: <strong>${money(order.amountPaid || order.paidAmount || 0)}</strong> · Remaining: <strong>${money(order.remainingAmount || 0)}</strong> · Payment: <strong>${escapeHtml(order.paymentStatus || "unpaid")}</strong></div>
      <div class="order-actions">
        <button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="accept">Accept</button>
        <button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="suggesttime">Suggest New Time</button>
        <button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="preparing">Preparing</button>
        ${tab === "delivery" ? `<button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="dispatch">Out for Delivery</button><button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="delivered">Delivered</button>` : ""}
        ${tab === "takeaway" ? `<button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="readyforpickup">Ready for Pickup</button>` : ""}
        <button class="btn btn-outline admin-order-action" data-id="${order.id}" data-action="add10">+10 min</button>
        <button class="btn btn-danger admin-order-action" data-id="${order.id}" data-action="reject">Reject</button>
      </div>
    </div>`;
  }).join("") + showMoreMarkup(windowed.hidden, windowed.total, "orders") : `<div class="empty-state"><i class="fas fa-inbox"></i><h4>No ${escapeHtml(tab.replace("_", " "))} orders</h4><p>Orders appear here when customers use public workflows.</p></div>`;
  setHtmlIfChanged(list, html);
  bindOnlineOrderActions(list);
}

// One delegated handler instead of an addEventListener per button on every
// render (seven per card, on every card, on every order write).
function bindOnlineOrderActions(list) {
  if (!list || list.dataset.s2pActionsBound === "true") return;
  list.dataset.s2pActionsBound = "true";
  bindShowMore(list, renderOnlineOrders);
  list.addEventListener("click", event => {
    const button = event.target.closest(".admin-order-action");
    if (button) handleAdminOrderAction(button.dataset.id || "", button.dataset.action || "");
  });
}

function setStaffMessage(message = "", type = "info") {
  const el = document.getElementById("staffMessage");
  if (!el) return;
  el.className = `notice-box ${type}${message ? "" : " hidden"}`;
  el.querySelector("span").textContent = message;
}

async function createStaffUser() {
  if (!isOwnerLike()) return alert("Owner access required. Please login with owner account.");
  const button = document.getElementById("createStaffBtn");
  const payload = {
    name: document.getElementById("staffNameField")?.value.trim() || "",
    email: document.getElementById("staffEmailField")?.value.trim().toLowerCase() || "",
    password: document.getElementById("staffPasswordField")?.value || "",
    phone: document.getElementById("staffPhoneField")?.value.trim() || "",
    role: document.getElementById("staffRoleField")?.value || "waiter"
  };
  if (!payload.name || !payload.email || !payload.password) return setStaffMessage("Name, email, and password are required.", "warning");
  const staffGate = checkLimit("maxStaff", staffUsers.length);
  if (!staffGate.allowed) return setStaffMessage(staffGate.message, "warning");
  try {
    if (button) button.disabled = true;
    const response = await fetch(`${purchaseBackendUrl()}/api/restaurants/${encodeURIComponent(restaurantId)}/staff`, {
      method: "POST",
      headers: { ...(await purchaseAuthHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) throw new Error(result.error || "Staff creation failed.");
    setStaffMessage("Staff user created successfully.", "success");
    ["staffNameField", "staffEmailField", "staffPasswordField", "staffPhoneField"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
    auditLog("staff_created", { email: payload.email, role: payload.role });
  } catch (error) {
    setStaffMessage(error.message || "Could not create staff.", "danger");
  } finally {
    if (button) button.disabled = false;
  }
}

function isStaffInactive(user = {}) {
  return String(user.status || "").toLowerCase() === "inactive" || user.isActive === false;
}

/* =========================================================
   STAFF ACCOUNTS — live list + full edit

   The list is a single onSnapshot on restaurants/<id>/users, so
   editing one staff member updates only that row, immediately,
   with no re-read of the whole collection.

   Every edit goes through the backend's PATCH route, which
   writes to the SAME existing Firestore document (matched by
   uid) — editing can never create a second staff record.
========================================================= */
const STAFF_ROLE_OPTIONS = [
  { value: "manager", label: "Manager" },
  { value: "cashier", label: "Cashier" },
  { value: "kitchen", label: "Kitchen" },
  { value: "waiter", label: "Waiter" }
];

// Modules an owner can grant/revoke per staff member, labelled the way they
// appear in the dashboard's own navigation.
const STAFF_PERMISSION_OPTIONS = [
  { value: "liveOrders", label: "Live Orders" },
  { value: "orders", label: "Orders" },
  { value: "quickBilling", label: "Quick Billing" },
  { value: "billing", label: "Billing" },
  { value: "printBills", label: "Print Bills" },
  { value: "kot", label: "KOT" },
  { value: "kotManagement", label: "KOT Management" },
  { value: "kitchenDisplay", label: "Kitchen Display" },
  { value: "tables", label: "Tables" },
  { value: "menu", label: "Menu" },
  { value: "inventory", label: "Inventory" },
  { value: "reports", label: "Reports" }
];

let staffUsers = [];
let staffUsersUnsubscribe = null;
let editingStaffUid = "";

function staffDisplayRole(user = {}) {
  return String(user.role || "staff").toLowerCase();
}

// A staff member must not be able to change their OWN role, permissions or
// active status — that is the one edit that could silently escalate or lock
// out an account. Everything else about their own record stays editable.
function isOwnStaffRecord(user = {}) {
  const uid = String(user.uid || "");
  const email = String(user.email || "").toLowerCase();
  return (uid && uid === String(currentUser.uid || "")) ||
    (email && email === String(currentUser.email || "").toLowerCase());
}

function renderStaffList() {
  const list = document.getElementById("staffList");
  if (!list) return;
  if (!staffUsers.length) {
    setHtmlIfChanged(list, `<div class="empty-state"><i class="fas fa-users"></i><h4>No staff accounts yet</h4></div>`);
    return;
  }
  const html = staffUsers.map(user => {
    const inactive = isStaffInactive(user);
    const label = escapeHtml(user.name || user.email || "");
    const uid = escapeHtml(user.uid || "");
    const allowed = resolveAllowedModules(staffDisplayRole(user), user.permissions);
    const accessSummary = allowed === "all"
      ? "Full access"
      : `${allowed.length} module${allowed.length === 1 ? "" : "s"}`;
    const assigned = [user.assignedSection, user.assignedTable ? `Table ${user.assignedTable}` : "", user.kitchenAccess === true ? "Kitchen" : ""].filter(Boolean).join(" · ");
    // Staff actions are keyed by uid. A legacy document without one cannot be
    // targeted safely, so those rows say so instead of offering buttons that
    // would fail with a confusing error.
    const actions = !uid
      ? `<span class="small muted">Linked login missing — ask this staff member to log in once, then edit.</span>`
      : [
      `<button class="btn btn-sm btn-primary staff-action" data-uid="${uid}" data-name="${label}" data-action="edit">Edit</button>`,
      inactive
        ? `<button class="btn btn-sm btn-outline staff-action" data-uid="${uid}" data-name="${label}" data-action="reactivate">Reactivate</button>
           <button class="btn btn-sm btn-danger staff-action" data-uid="${uid}" data-name="${label}" data-action="delete">Delete Permanently</button>`
        : `<button class="btn btn-sm btn-outline staff-action" data-uid="${uid}" data-name="${label}" data-action="deactivate">Deactivate</button>`
    ].join("");
    return `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--border);flex-wrap:wrap;">
      <span><strong>${label}</strong><br><small class="muted">${escapeHtml(user.email || "")}</small>${user.phone ? `<br><small class="muted">${escapeHtml(user.phone)}</small>` : ""}${assigned ? `<br><small class="muted">${escapeHtml(assigned)}</small>` : ""}</span>
      <span class="status-badge info">${escapeHtml(staffDisplayRole(user))}</span>
      <span class="status-badge info">${escapeHtml(accessSummary)}</span>
      <span class="status-badge ${inactive ? "warning" : "success"}">${inactive ? "Inactive" : "Active"}</span>
      <span class="btn-group">${actions}</span>
    </div>`;
  }).join("");
  setHtmlIfChanged(list, html);
}

function bindStaffListActions() {
  const list = document.getElementById("staffList");
  if (!list || list.dataset.s2pActionsBound === "true") return;
  list.dataset.s2pActionsBound = "true";
  list.addEventListener("click", event => {
    const button = event.target.closest(".staff-action");
    if (!button) return;
    handleStaffAction(button.dataset.uid || "", button.dataset.action || "", button.dataset.name || "");
  });
}

function loadStaffUsers() {
  const list = document.getElementById("staffList");
  if (!list || !isOwnerLike()) return;
  bindStaffListActions();
  if (staffUsersUnsubscribe) return;
  staffUsersUnsubscribe = registerCleanup(onSnapshot(
    collection(db, "restaurants", restaurantId, "users"),
    snap => {
      staffUsers = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(user => !["owner", "admin"].includes(String(user.role || "").toLowerCase()))
        .sort((a, b) => String(a.name || a.email || "").localeCompare(String(b.name || b.email || "")));
      renderStaffList();
      // Keep an open edit form in sync with the document it is editing.
      if (editingStaffUid) {
        const stillExists = staffUsers.some(user => String(user.uid || "") === editingStaffUid);
        if (!stillExists) closeStaffEditor();
      }
    },
    error => {
      devError("staff listener error", { code: error?.code, message: error?.message, restaurantId });
      setHtmlIfChanged(list, `<div class="notice-box danger">Unable to load staff right now. Please check your connection.</div>`);
    }
  ));
}

/* ---------- Staff edit form ---------- */
function ensureStaffEditorUi() {
  if (document.getElementById("staffEditCard")) return;
  const host = document.getElementById("staffList")?.closest(".card");
  if (!host) return;
  host.insertAdjacentHTML("afterend", `
    <div class="card hidden" id="staffEditCard" style="margin-top:16px;">
      <div class="card-header"><h3 class="card-title"><i class="fas fa-user-pen"></i> Edit Staff</h3></div>
      <div class="card-body">
        <div class="form-group"><label class="form-label">Email ID</label><input class="form-input" id="staffEditEmailField" disabled /><div class="small muted" style="margin-top:5px;">Login email cannot be changed here. Deactivate and create a new account instead.</div></div>
        <div class="form-group"><label class="form-label">Staff Name</label><input class="form-input" id="staffEditNameField" /></div>
        <div class="form-group"><label class="form-label">Phone</label><input class="form-input" id="staffEditPhoneField" inputmode="numeric" /></div>
        <div class="form-group"><label class="form-label">Role</label><select class="form-select" id="staffEditRoleField">${STAFF_ROLE_OPTIONS.map(role => `<option value="${role.value}">${role.label}</option>`).join("")}</select></div>
        <div class="form-group">
          <label class="form-label">Permissions</label>
          <div class="small muted" style="margin-bottom:8px;">Leave all unticked to use the default access for the selected role.</div>
          <div id="staffEditPermissions" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:7px;">
            ${STAFF_PERMISSION_OPTIONS.map(option => `<label style="display:flex;align-items:center;gap:7px;font-size:13px;font-weight:700;"><input type="checkbox" class="staff-permission-box" value="${option.value}" /> ${option.label}</label>`).join("")}
          </div>
        </div>
        <div class="form-row">
          <div class="form-group"><label class="form-label">Assigned Section</label><input class="form-input" id="staffEditSectionField" placeholder="e.g. Ground Floor" /></div>
          <div class="form-group"><label class="form-label">Assigned Table</label><input class="form-input" id="staffEditTableField" placeholder="e.g. 05" /></div>
        </div>
        <div class="form-group"><label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:800;"><input id="staffEditKitchenAccessField" type="checkbox" /> Kitchen access</label></div>
        <div class="form-group"><label class="form-label">Status</label><select class="form-select" id="staffEditStatusField"><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
        <div id="staffEditOwnRecordNotice" class="notice-box info hidden" style="margin-bottom:12px;"><i class="fas fa-circle-info"></i><span>This is your own account. Role, permissions and status are locked so you cannot remove your own access by accident.</span></div>
        <div id="staffEditMessage" class="notice-box info hidden" style="margin-bottom:12px;"><i class="fas fa-info-circle"></i><span></span></div>
        <div class="btn-group">
          <button class="btn btn-primary" id="staffEditSaveBtn" type="button"><i class="fas fa-floppy-disk"></i> Save Changes</button>
          <button class="btn btn-outline" id="staffEditCancelBtn" type="button">Cancel</button>
        </div>
      </div>
    </div>
  `);
  document.getElementById("staffEditSaveBtn")?.addEventListener("click", event => guardedAction(event.currentTarget, saveStaffEdits, { loadingText: "Saving...", timeoutMs: 25000, errorMessage: false }));
  document.getElementById("staffEditCancelBtn")?.addEventListener("click", closeStaffEditor);
}

function setStaffEditMessage(message = "", type = "info") {
  const el = document.getElementById("staffEditMessage");
  if (!el) return;
  el.className = `notice-box ${type}${message ? "" : " hidden"}`;
  const span = el.querySelector("span");
  if (span) span.textContent = message;
}

function openStaffEditor(uid) {
  ensureStaffEditorUi();
  const user = staffUsers.find(item => String(item.uid || "") === String(uid));
  if (!user) return showAdminToast("This staff account is no longer available.", "danger");

  editingStaffUid = String(user.uid || "");
  const ownRecord = isOwnStaffRecord(user);
  const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value ?? ""; };
  setValue("staffEditEmailField", user.email || "");
  setValue("staffEditNameField", user.name || "");
  setValue("staffEditPhoneField", user.phone || "");
  const roleField = document.getElementById("staffEditRoleField");
  const role = staffDisplayRole(user);
  // A role that predates the current option list (or was set by Super Admin)
  // must stay selectable, not be silently rewritten to "waiter" on save. The
  // previous staff member's legacy option is cleared first so opening several
  // records in a row cannot pile up stale choices.
  roleField?.querySelectorAll("option[data-legacy-role]").forEach(option => option.remove());
  if (roleField && !STAFF_ROLE_OPTIONS.some(option => option.value === role)) {
    roleField.insertAdjacentHTML("beforeend", `<option data-legacy-role="true" value="${escapeHtml(role)}">${escapeHtml(role)}</option>`);
  }
  setValue("staffEditRoleField", role);
  setValue("staffEditSectionField", user.assignedSection || "");
  setValue("staffEditTableField", user.assignedTable || "");
  const kitchenField = document.getElementById("staffEditKitchenAccessField");
  if (kitchenField) kitchenField.checked = user.kitchenAccess === true;
  setValue("staffEditStatusField", isStaffInactive(user) ? "inactive" : "active");

  const granted = new Set(Array.isArray(user.permissions) ? user.permissions.map(String) : []);
  document.querySelectorAll(".staff-permission-box").forEach(box => { box.checked = granted.has(box.value); });

  ["staffEditRoleField", "staffEditStatusField"].forEach(id => { const el = document.getElementById(id); if (el) el.disabled = ownRecord; });
  document.querySelectorAll(".staff-permission-box").forEach(box => { box.disabled = ownRecord; });
  document.getElementById("staffEditOwnRecordNotice")?.classList.toggle("hidden", !ownRecord);

  setStaffEditMessage("");
  document.getElementById("staffEditCard")?.classList.remove("hidden");
  document.getElementById("staffEditCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function closeStaffEditor() {
  editingStaffUid = "";
  setStaffEditMessage("");
  document.getElementById("staffEditCard")?.classList.add("hidden");
}

async function saveStaffEdits() {
  if (!isOwnerLike()) return alert("Owner access required. Please login with owner account.");
  if (!editingStaffUid) return;
  const existing = staffUsers.find(item => String(item.uid || "") === editingStaffUid);
  if (!existing) { closeStaffEditor(); return showAdminToast("This staff account is no longer available.", "danger"); }

  const name = document.getElementById("staffEditNameField")?.value.trim() || "";
  const phoneRaw = document.getElementById("staffEditPhoneField")?.value.trim() || "";
  const phone = phoneRaw.replace(/[^\d+\s-]/g, "").trim();
  const ownRecord = isOwnStaffRecord(existing);
  const role = ownRecord ? staffDisplayRole(existing) : String(document.getElementById("staffEditRoleField")?.value || "waiter").toLowerCase();
  const status = ownRecord
    ? (isStaffInactive(existing) ? "inactive" : "active")
    : (document.getElementById("staffEditStatusField")?.value === "inactive" ? "inactive" : "active");
  const permissions = ownRecord
    ? (Array.isArray(existing.permissions) ? existing.permissions : [])
    : [...document.querySelectorAll(".staff-permission-box")].filter(box => box.checked).map(box => box.value);

  if (!name) return setStaffEditMessage("Staff name is required.", "warning");
  if (name.length < 2) return setStaffEditMessage("Enter the staff member's full name.", "warning");
  if (phoneRaw && phoneRaw.replace(/\D/g, "").length < 10) return setStaffEditMessage("Enter a valid 10-digit phone number, or leave it empty.", "warning");

  const payload = {
    name,
    phone,
    role,
    status,
    permissions,
    assignedSection: document.getElementById("staffEditSectionField")?.value.trim() || "",
    assignedTable: document.getElementById("staffEditTableField")?.value.trim() || "",
    kitchenAccess: document.getElementById("staffEditKitchenAccessField")?.checked === true
  };

  try {
    // PATCH updates the existing document for this uid. It never creates a
    // new staff record, so repeated edits cannot produce duplicates.
    const response = await fetch(`${purchaseBackendUrl()}/api/restaurants/${encodeURIComponent(restaurantId)}/staff/${encodeURIComponent(editingStaffUid)}`, {
      method: "PATCH",
      headers: { ...(await purchaseAuthHeaders()), "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) throw new Error(result.error || "Could not save staff changes.");
    auditLog("staff_updated", { staffUid: editingStaffUid, role: payload.role, status: payload.status });
    showAdminToast("Staff details updated.", "success");
    closeStaffEditor();
    // No reload: the staff listener already has the updated document.
  } catch (error) {
    devError("saveStaffEdits failed", error);
    setStaffEditMessage(error?.message || "Could not save staff changes. Please try again.", "danger");
  }
}

async function handleStaffAction(uid, action, name) {
  if (!isOwnerLike()) return alert("Owner access required. Please login with owner account.");
  if (!uid || !action) return;
  if (action === "edit") return openStaffEditor(uid);
  if (action === "delete") return openStaffDeleteModal(uid, name);
  const confirmMessages = {
    deactivate: `Deactivate ${name}? They will not be able to log in, but their attendance and payroll history stays intact. You can reactivate them anytime.`,
    reactivate: `Reactivate ${name}? Their login access will be restored.`
  };
  if (!confirm(confirmMessages[action] || `${action} ${name}?`)) return;
  try {
    const response = await fetch(`${purchaseBackendUrl()}/api/restaurants/${encodeURIComponent(restaurantId)}/staff/${encodeURIComponent(uid)}/${action}`, {
      method: "POST",
      headers: await purchaseAuthHeaders()
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) throw new Error(result.error || `Could not ${action} staff.`);
    // The staff listener re-renders just this row.
  } catch (error) {
    devError(`staff ${action} failed`, error);
    showAdminToast(error.message || `Could not ${action} staff.`, "danger");
  }
}

/* =========================================================
   STAFF PERMANENT DELETE — password re-auth + a second explicit
   confirmation before the irreversible backend call runs.
========================================================= */
let staffDeletePending = null; // { uid, name, step: "password" | "confirm" }

function setStaffDeleteError(message = "") {
  if (!staffDeleteErrorEl) return;
  staffDeleteErrorEl.classList.toggle("hidden", !message);
  const span = staffDeleteErrorEl.querySelector("span");
  if (span) span.textContent = message;
}

function openStaffDeleteModal(uid, name) {
  staffDeletePending = { uid, name, step: "password" };
  if (staffDeletePasswordField) staffDeletePasswordField.value = "";
  if (staffDeleteTargetNameEl) staffDeleteTargetNameEl.textContent = name;
  setStaffDeleteError("");
  staffDeleteStepPasswordEl?.classList.remove("hidden");
  staffDeleteStepConfirmEl?.classList.add("hidden");
  if (staffDeleteActionBtn) { staffDeleteActionBtn.textContent = "Verify Password"; staffDeleteActionBtn.disabled = false; }
  staffDeleteModal?.classList.add("active");
  staffDeletePasswordField?.focus();
}

function closeStaffDeleteModal() {
  staffDeletePending = null;
  staffDeleteModal?.classList.remove("active");
  if (staffDeletePasswordField) staffDeletePasswordField.value = "";
  setStaffDeleteError("");
}

async function handleStaffDeletePrimaryAction() {
  if (!staffDeletePending) return;
  if (staffDeletePending.step === "password") {
    const password = staffDeletePasswordField?.value || "";
    if (!password) return setStaffDeleteError("Enter your password to continue.");
    if (!auth.currentUser?.email) return setStaffDeleteError("Your session has expired. Please log in again.");
    setStaffDeleteError("");
    if (staffDeleteActionBtn) { staffDeleteActionBtn.disabled = true; staffDeleteActionBtn.textContent = "Verifying…"; }
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, password));
      staffDeletePending.step = "confirm";
      staffDeleteStepPasswordEl?.classList.add("hidden");
      staffDeleteStepConfirmEl?.classList.remove("hidden");
      if (staffDeleteActionBtn) { staffDeleteActionBtn.textContent = "Yes, Permanently Delete"; staffDeleteActionBtn.disabled = false; }
    } catch (error) {
      setStaffDeleteError(error?.code === "auth/wrong-password" || error?.code === "auth/invalid-credential" ? "Incorrect password." : "Could not verify your password. Please try again.");
      if (staffDeleteActionBtn) { staffDeleteActionBtn.disabled = false; staffDeleteActionBtn.textContent = "Verify Password"; }
    }
    return;
  }

  // step === "confirm": password already verified, this is the final explicit confirmation.
  const { uid, name } = staffDeletePending;
  if (staffDeleteActionBtn) { staffDeleteActionBtn.disabled = true; staffDeleteActionBtn.textContent = "Deleting…"; }
  try {
    const response = await fetch(`${purchaseBackendUrl()}/api/restaurants/${encodeURIComponent(restaurantId)}/staff/${encodeURIComponent(uid)}`, {
      method: "DELETE",
      headers: await purchaseAuthHeaders()
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) throw new Error(result.error || `Could not delete ${name}.`);
    closeStaffDeleteModal();
  } catch (error) {
    setStaffDeleteError(error.message || `Could not delete ${name}.`);
    if (staffDeleteActionBtn) { staffDeleteActionBtn.disabled = false; staffDeleteActionBtn.textContent = "Yes, Permanently Delete"; }
  }
}

staffDeleteActionBtn?.addEventListener("click", handleStaffDeletePrimaryAction);
document.getElementById("staffDeleteCancelBtn")?.addEventListener("click", closeStaffDeleteModal);
document.getElementById("closeStaffDeleteModal")?.addEventListener("click", closeStaffDeleteModal);
staffDeletePasswordField?.addEventListener("keydown", event => {
  if (event.key === "Enter") { event.preventDefault(); handleStaffDeletePrimaryAction(); }
});

/* =========================================================
   UTILS
========================================================= */
// money() is called for every amount on every card, row and bill line. It was
// building a fresh Intl.NumberFormat each time; the shared formatter is built
// once. Output is byte-identical.
function money(v) {
  return currencyFormatter(0).format(Number(v || 0));
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeCategory(value = "") {
  return String(value || "").trim() || "Uncategorized";
}

function getUniqueCategories(items = []) {
  return [...new Set(items.map(item => normalizeCategory(item.category)))].sort((a, b) =>
    a.localeCompare(b)
  );
}

const MENU_PDF_CATEGORIES = ["Kadak Chai", "Hot Coffee", "Cold Coffee", "Milk Shake", "Coolers", "Hot Milk", "Firangi French Fries", "Garlic Bread", "Old Monk Special", "Magical Momos", "Magestic Maggie", "Burger Buffet", "Shahi Sandwich", "Pristine Pizza", "Aakhri Pasta", "Noodles", "Rolls", "Chinese Snacks", "Fried Rice", "Pav", "Soup", "Desi Paneer", "Marvellous Mushroom", "Roti & Rice", "South Indian", "Dessert Dhamaka", "Burger", "Pasta", "Drinks", "Chinese", "Tea", "Coffee", "Snacks", "Pizza", "Sandwich", "Momos", "Rice", "Dessert", "Starters", "Main Course", "Beverages"];
const normalizedMenuName = value => String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
const MENU_PDF_NOISE = /^(menu|open\s*10\s*am|basudeopur|@?old\s*monk\s*cafe|thanks|about\s*us|our\s*story|follow\s*us|rate\s*us|scan2plate)$/i;
const menuExcelColumns = ["Category", "Item Name", "Food Type", "Base Price", "Description", "Available", "Image URL", "Has Variants", "Variant 1 Name", "Variant 1 Price", "Variant 2 Name", "Variant 2 Price", "Variant 3 Name", "Variant 3 Price", "Variant 4 Name", "Variant 4 Price", "Sort Order", "Tags"];
const menuExcelInstructions = [
  "Do not change column names.",
  "Food Type must be Veg, Non Veg, Egg, or Other.",
  "For normal item, enter Base Price and set Has Variants to No.",
  "For Half Full item, set Has Variants to Yes and enter Variant names and prices.",
  "For Small Medium pizza, set Has Variants to Yes and enter Small and Medium prices.",
  "For Veg Paneer Chicken options, add variants or create separate item rows.",
  "Available must be Yes or No.",
  "Upload Excel and verify preview before confirming."
];

function normalizedFoodType(value = "") {
  const text = String(value || "veg").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["nonveg", "nonvegetarian", "chicken", "mutton", "meat"].includes(text)) return "nonveg";
  if (["egg", "eggs"].includes(text)) return "egg";
  if (["other", "na", "none"].includes(text)) return "other";
  return "veg";
}

function foodTypeFlags(foodType = "veg") {
  const normalized = normalizedFoodType(foodType);
  return { foodType: normalized, isVeg: normalized === "veg", isNonVeg: normalized === "nonveg", isEgg: normalized === "egg" };
}

function foodTypeLabel(foodType = "veg") {
  return ({ veg: "Veg", nonveg: "Non Veg", egg: "Egg", other: "Other" })[normalizedFoodType(foodType)] || "Veg";
}

function yesNo(value, fallback = true) {
  const text = String(value ?? "").trim().toLowerCase();
  if (["yes", "y", "true", "1", "available", "on"].includes(text)) return true;
  if (["no", "n", "false", "0", "unavailable", "off"].includes(text)) return false;
  return fallback;
}

function tagsArray(value = "") {
  return String(value || "").split(",").map(tag => tag.trim()).filter(Boolean);
}

function categoryFromMenuLine(line) {
  const clean = String(line || "").replace(/[₹|]/g, "").replace(/[:]/g, "").replace(/\s+/g, " ").trim();
  const match = MENU_PDF_CATEGORIES.find(category => { const value = clean.toLowerCase(); const base = category.toLowerCase(); return value === base || value === `${base}s`; });
  if (match) return match;
  if (!MENU_PDF_NOISE.test(clean) && !/\d/.test(clean) && clean.length <= 38 && clean.split(/\s+/).length <= 5 && clean === clean.toUpperCase()) return clean.toLowerCase().replace(/\b\w/g, char => char.toUpperCase());
  return "";
}

function cleanMenuName(value) {
  return String(value || "").replace(/[₹]/g, " ").replace(/(?:rs\.?|inr\.?)/ig, " ").replace(/[|–—]+/g, " ").replace(/\s+/g, " ").trim();
}

function isValidMenuName(value) {
  const name = cleanMenuName(value);
  return /[A-Za-z]/.test(name) && !/^[-₹\d./\s]+$/.test(name) && !MENU_PDF_NOISE.test(name);
}

function priceFromText(line) {
  const value = String(line || "");
  const match = value.match(/(?:₹\s*|rs\.?\s*|inr\.?\s*)(\d{1,5}(?:\.\d{1,2})?)|\b(\d{1,5}(?:\.\d{1,2})?)\s*\/-/i);
  if (match) return Number(match[1] || match[2]);
  const trailing = /[A-Za-z].*?\s(\d{1,5}(?:\.\d{1,2})?)\s*$/.exec(value);
  return trailing ? Number(trailing[1]) : null;
}

function isPriceOnlyLine(line) {
  return /^(?:₹\s*|rs\.?\s*|inr\.?\s*)?\d{1,5}(?:\.\d{1,2})?\s*(?:\/-)?\s*₹?$/i.test(String(line || "").trim());
}

function addParsedMenuItem(target, candidate, category) {
  const name = cleanMenuName(candidate?.name);
  const price = Number(candidate?.price);
  if (!isValidMenuName(name) || !Number.isFinite(price) || price <= 0) return false;
  target.push({ category: category || "Uncategorized", name, price });
  return true;
}

function parsePdfColumnLines(lines) {
  let category = "Uncategorized", pendingName = "", invalid = 0, headings = 0;
  const items = [];
  lines.forEach(rawLine => {
    const line = String(rawLine || "").replace(/\s+/g, " ").trim();
    if (!line || MENU_PDF_NOISE.test(line)) return;
    const heading = categoryFromMenuLine(line);
    if (heading) { category = heading; pendingName = ""; headings++; return; }
    const price = priceFromText(line);
    if (price !== null && !isPriceOnlyLine(line)) {
      const name = cleanMenuName(line.replace(/(?:₹\s*|rs\.?\s*|inr\.?\s*)?\d{1,5}(?:\.\d{1,2})?\s*(?:\/-)?\s*₹?$/i, ""));
      if (addParsedMenuItem(items, { name, price }, category)) pendingName = "";
      else invalid++;
      return;
    }
    if (price !== null && isPriceOnlyLine(line)) {
      if (pendingName && addParsedMenuItem(items, { name: pendingName, price }, category)) pendingName = "";
      else invalid++;
      return;
    }
    if (isValidMenuName(line)) pendingName = pendingName ? `${pendingName} ${line}` : cleanMenuName(line);
  });
  return { items, invalid, headings };
}

async function extractMenuPdf(file) {
  if (!window.pdfjsLib) throw new Error("PDF reader is unavailable. Please check your internet connection and try again.");
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const parsed = { items: [], invalid: 0, headings: 0 };
  for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
    const page = await pdf.getPage(pageNo); const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const lines = new Map();
    content.items.forEach(item => {
      const x = Number(item.transform?.[4] || 0); const y = Math.round(Number(item.transform?.[5] || 0) / 3) * 3;
      const column = Math.min(2, Math.floor(x / Math.max(viewport.width / 2, 1)));
      const key = `${column}:${y}`; const row = lines.get(key) || [];
      row.push({ x: Number(item.transform?.[4] || 0), text: item.str || "" });
      lines.set(key, row);
    });
    const columns = new Map();
    lines.forEach((row, key) => { const [column, y] = key.split(":"); const list = columns.get(column) || []; list.push({ y:Number(y), text:row.sort((a,b) => a.x - b.x).map(word => word.text).join(" ") }); columns.set(column, list); });
    [...columns.keys()].sort((a,b) => Number(a) - Number(b)).forEach(column => { const result = parsePdfColumnLines(columns.get(column).sort((a,b) => b.y - a.y).map(line => line.text)); parsed.items.push(...result.items); parsed.invalid += result.invalid; parsed.headings += result.headings; });
  }
  const unique = new Map(); parsed.items.forEach(item => unique.set(`${normalizedMenuName(item.category)}|${normalizedMenuName(item.name)}|${item.price}`, item));
  return { items:[...unique.values()], invalid:parsed.invalid, headings:parsed.headings };
}

// Reuses the same line-based category/price parser as PDF import, fed with
// OCR'd text instead of PDF.js text — one parser, two input sources.
function extractMenuFromOcrText(text = "") {
  const result = parsePdfColumnLines(String(text || "").split(/\r?\n/));
  const unique = new Map();
  result.items.forEach(item => unique.set(`${normalizedMenuName(item.category)}|${normalizedMenuName(item.name)}|${item.price}`, item));
  return { items: [...unique.values()], invalid: result.invalid, headings: result.headings };
}

function menuDuplicateFor(item) {
  return allMenuItems.find(existing => normalizedMenuName(existing.name) === normalizedMenuName(item.name) && normalizedMenuName(existing.category) === normalizedMenuName(item.category));
}

function normalizeImportedMenuItem(raw = {}) {
  const variants = (raw.variants || [])
    .map(variant => ({ name: String(variant.name || "").trim(), price: Number(variant.price || 0) }))
    .filter(variant => variant.name && Number.isFinite(variant.price) && variant.price > 0);
  const wantsVariants = yesNo(raw.hasVariants, false);
  let price = Number(raw.price || raw.basePrice || 0);
  if (wantsVariants && variants.length) {
    const prices = variants.map(variant => variant.price);
    price = Number.isFinite(price) && price > 0 ? Math.min(price, ...prices) : prices[0];
  }
  const flags = foodTypeFlags(raw.foodType || "veg");
  const item = {
    category: normalizeCategory(raw.category),
    name: cleanMenuName(raw.name),
    description: String(raw.description || "").trim(),
    foodType: flags.foodType,
    isVeg: flags.isVeg,
    isNonVeg: flags.isNonVeg,
    isEgg: flags.isEgg,
    price,
    basePrice: price,
    available: raw.available !== false,
    imageUrl: String(raw.imageUrl || "").trim(),
    hasVariants: wantsVariants && variants.length > 0,
    variants: wantsVariants ? variants : [],
    tags: Array.isArray(raw.tags) ? raw.tags : tagsArray(raw.tags),
    sortOrder: Number(raw.sortOrder || 0),
    errors: []
  };
  if (!item.category) item.errors.push("Category required");
  if (!isValidMenuName(item.name)) item.errors.push("Item Name required");
  if (!["veg", "nonveg", "egg", "other"].includes(item.foodType)) item.errors.push("Food Type required");
  if (wantsVariants && !variants.length) item.errors.push("At least one variant price required");
  if (!wantsVariants && (!Number.isFinite(item.price) || item.price <= 0)) item.errors.push("Base Price required");
  item.status = item.errors.length ? "invalid" : "valid";
  return item;
}

function parseCsvMenu(text = "") {
  const lines = String(text || "").split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return [];
  const parseLine = line => {
    const values = [];
    let current = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"' && line[i + 1] === '"') { current += '"'; i++; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (char === "," && !quoted) { values.push(current); current = ""; continue; }
      current += char;
    }
    values.push(current);
    return values;
  };
  const headers = parseLine(lines[0]).map(header => header.trim());
  return lines.slice(1).map(line => {
    const values = parseLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function normalizeHeaderKey(key = "") {
  return String(key || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeRowKeys(row = {}) {
  const normalized = {};
  Object.keys(row).forEach(key => {
    normalized[normalizeHeaderKey(key)] = row[key];
  });
  return normalized;
}

function fieldValue(row, ...aliases) {
  for (const alias of aliases) {
    const value = row[normalizeHeaderKey(alias)];
    if (value !== undefined && String(value).trim() !== "") return value;
  }
  return "";
}

function parseMenuExcelRows(rows = []) {
  return rows.map(rawRow => {
    const row = normalizeRowKeys(rawRow);
    const variants = [];
    for (let index = 1; index <= 4; index++) {
      const variantName = fieldValue(row, `Variant ${index} Name`);
      const variantPrice = fieldValue(row, `Variant ${index} Price`);
      if (String(variantName || "").trim() || String(variantPrice || "").trim()) {
        variants.push({ name: variantName, price: variantPrice });
      }
    }
    return normalizeImportedMenuItem({
      category: fieldValue(row, "Category", "Menu Category", "Section", "Group"),
      name: fieldValue(row, "Item Name", "Name", "Menu Item", "Item"),
      foodType: fieldValue(row, "Food Type", "Type", "Veg/Non Veg", "Veg Non Veg", "Veg/NonVeg"),
      price: fieldValue(row, "Base Price", "Price", "Rate", "Amount", "MRP"),
      description: fieldValue(row, "Description"),
      available: yesNo(fieldValue(row, "Available", "Status"), true),
      imageUrl: fieldValue(row, "Image URL", "Image", "Image Link"),
      hasVariants: yesNo(fieldValue(row, "Has Variants"), false),
      variants,
      sortOrder: fieldValue(row, "Sort Order", "Order"),
      tags: fieldValue(row, "Tags")
    });
  }).filter(item => item.name || item.category);
}

async function readMenuExcelFile(file) {
  if (!file) throw new Error("Choose Excel or CSV file first.");
  const name = String(file.name || "").toLowerCase();
  if (name.endsWith(".csv") || file.type === "text/csv") return parseMenuExcelRows(parseCsvMenu(await file.text()));
  if (!window.XLSX) throw new Error("Excel reader is unavailable. Please check internet and try CSV format.");
  const workbook = window.XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheetName = workbook.SheetNames.find(nameOfSheet => !/instruction/i.test(nameOfSheet)) || workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  return parseMenuExcelRows(window.XLSX.utils.sheet_to_json(sheet, { defval: "" }));
}

function parseInventoryExcelRows(rows = []) {
  return rows.map(rawRow => {
    const row = normalizeRowKeys(rawRow);
    const itemName = String(fieldValue(row, "Item Name", "Item", "Product", "Stock Item") || "").trim();
    const quantity = Number(fieldValue(row, "Quantity", "Qty", "Stock") || 0);
    const unit = String(fieldValue(row, "Unit", "UOM") || "pcs").trim() || "pcs";
    const unitPrice = Number(fieldValue(row, "Purchase Price", "Rate", "Price", "Unit Price") || 0);
    const totalPriceRaw = fieldValue(row, "Amount", "Total", "Total Price");
    const totalPrice = totalPriceRaw !== "" ? Number(totalPriceRaw) : quantity * unitPrice;
    const category = String(fieldValue(row, "Category", "Section") || "").trim();
    return { itemName, quantity, unit, unitPrice, totalPrice, category };
  }).filter(item => item.itemName && item.quantity > 0);
}

async function readInventorySpreadsheetFile(file) {
  if (!file) throw new Error("Choose an Excel or CSV stock sheet first.");
  const name = String(file.name || "").toLowerCase();
  if (name.endsWith(".csv") || file.type === "text/csv") return parseInventoryExcelRows(parseCsvMenu(await file.text()));
  if (!window.XLSX) throw new Error("Excel reader is unavailable. Please check internet and try CSV format.");
  const workbook = window.XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  return parseInventoryExcelRows(window.XLSX.utils.sheet_to_json(sheet, { defval: "" }));
}

function renderMenuImportReview() {
  if (!menuImportRowsEl) return;
  menuImportCard.style.display = menuImportItems.length ? "block" : "none";
  if (!menuImportItems.length) return;
  menuImportRowsEl.innerHTML = menuImportItems.map((item, index) => {
    const duplicate = menuDuplicateFor(item);
    const variantsText = validMenuVariants(item).map(variant => `${variant.name} ${variant.price}`).join(", ");
    const status = item.status === "invalid"
      ? `<span class="status-badge danger">Invalid: ${escapeHtml(item.errors.join(", "))}</span>`
      : duplicate ? `<span class="status-badge warning">Already exists</span>` : `<span class="status-badge success">Valid</span>`;
    return `<tr data-import-index="${index}" style="${item.status === "invalid" ? "background:#fff1f2;" : "background:#f0fdf4;"}"><td><input class="form-input import-category" value="${escapeHtml(item.category)}" /></td><td><input class="form-input import-name" value="${escapeHtml(item.name)}" /></td><td><select class="form-select import-food-type"><option value="veg">Veg</option><option value="nonveg">Non Veg</option><option value="egg">Egg</option><option value="other">Other</option></select></td><td><input class="form-input import-price" type="number" min="1" value="${Number(item.price || 0)}" /></td><td><input class="form-input import-variants" value="${escapeHtml(variantsText)}" placeholder="Half 120, Full 220" /></td><td><select class="form-select import-available"><option value="true">Yes</option><option value="false">No</option></select></td><td>${status}</td><td><button class="btn btn-outline btn-sm import-edit" type="button">Edit</button></td><td><button class="btn btn-danger btn-sm import-remove" type="button">Remove</button></td></tr>`;
  }).join("");
  menuImportRowsEl.querySelectorAll("tr[data-import-index]").forEach(row => {
    const item = menuImportItems[Number(row.dataset.importIndex)] || {};
    row.querySelector(".import-food-type").value = item.foodType || "veg";
    row.querySelector(".import-available").value = String(item.available !== false);
  });
  menuImportRowsEl.querySelectorAll(".import-edit").forEach(button => button.onclick = () => button.closest("tr")?.querySelector(".import-name")?.focus());
  menuImportRowsEl.querySelectorAll(".import-remove").forEach(button => button.onclick = () => { menuImportItems.splice(Number(button.closest("tr")?.dataset.importIndex), 1); renderMenuImportReview(); });
  const invalid = menuImportItems.filter(item => item.status === "invalid").length;
  if (menuImportStatusEl) menuImportStatusEl.textContent = `${menuImportItems.length} row${menuImportItems.length === 1 ? "" : "s"} in preview · ${invalid} invalid${menuImportInvalidCount ? ` · ${menuImportInvalidCount} skipped` : ""}${menuImportWarning ? ` · ${menuImportWarning}` : ""}`;
}

async function importReviewedMenuItems() {
  const rows = [...(menuImportRowsEl?.querySelectorAll("tr[data-import-index]") || [])];
  const allReviewed = rows.map(row => {
    const original = menuImportItems[Number(row.dataset.importIndex)] || {};
    const variants = String(row.querySelector(".import-variants")?.value || "").split(",").map(part => {
      const match = part.trim().match(/^(.+?)\s+(\d+(?:\.\d+)?)$/);
      return match ? { name: match[1].trim(), price: Number(match[2]) } : null;
    }).filter(Boolean);
    return normalizeImportedMenuItem({ ...original, category: row.querySelector(".import-category")?.value, name: row.querySelector(".import-name")?.value, foodType: row.querySelector(".import-food-type")?.value, price: row.querySelector(".import-price")?.value, available: row.querySelector(".import-available")?.value === "true", hasVariants: variants.length > 0, variants });
  });
  const invalidRows = allReviewed.filter(item => item.status === "invalid").length;
  const reviewed = allReviewed.filter(item => item.status !== "invalid");
  if (!reviewed.length) return alert("Add at least one valid item before importing.");
  if (invalidRows && !confirm(`${invalidRows} invalid row(s) will be skipped. Import only valid rows?`)) return;
  const importMode = menuImportModeEl?.value || "add";
  const updateDuplicates = importMode === "update" || Boolean(menuImportUpdateDuplicatesEl?.checked);
  if (importMode === "replace" && !confirm("Replace existing menu? This deletes current menu items before importing valid rows.")) return;
  importMenuBtn.disabled = true; importMenuBtn.textContent = "Importing…";
  try {
    if (importMode === "replace") {
      const existing = await getDocs(collection(db, "restaurants", restaurantId, "menu"));
      for (const row of existing.docs) await deleteDoc(row.ref);
      allMenuItems = [];
    }
    const nextSortByCategory = new Map();
    reviewed.forEach(item => { const key = normalizedMenuName(item.category); if (!nextSortByCategory.has(key)) nextSortByCategory.set(key, allMenuItems.filter(existing => normalizedMenuName(existing.category) === key).length + 1); });
    let added = 0, updated = 0, skipped = 0;
    for (const item of reviewed) {
      const duplicate = menuDuplicateFor(item);
      if (duplicate && !updateDuplicates) { skipped++; continue; }
      const categoryKey = normalizedMenuName(item.category);
      const sortOrder = nextSortByCategory.get(categoryKey) || 1;
      nextSortByCategory.set(categoryKey, sortOrder + 1);
      const flags = foodTypeFlags(item.foodType);
      const payload = { restaurantId, name:item.name, category:item.category, description:item.description || "", foodType:flags.foodType, isVeg:flags.isVeg, isNonVeg:flags.isNonVeg, isEgg:flags.isEgg, price:item.price, basePrice:item.basePrice || item.price, hasVariants:item.hasVariants, variants:item.variants || [], tags:item.tags || [], imageUrl:item.imageUrl || "", image:item.imageUrl || "", available:item.available !== false, sortOrder:item.sortOrder || sortOrder, updatedAt:serverTimestamp() };
      if (duplicate) { await setDoc(doc(db, "restaurants", restaurantId, "menu", duplicate.id), payload, { merge:true }); updated++; }
      else { await addDoc(collection(db, "restaurants", restaurantId, "menu"), { ...payload, createdAt:serverTimestamp() }); added++; }
    }
    alert(`Menu import complete: Imported: ${added + updated}, Skipped duplicates: ${skipped}, Invalid rows: ${invalidRows}.`);
    menuImportItems = []; menuImportInvalidCount = 0; menuImportWarning = ""; if (menuPdfInput) menuPdfInput.value = ""; if (menuExcelInput) menuExcelInput.value = ""; if (menuImportUpdateDuplicatesEl) menuImportUpdateDuplicatesEl.checked = false;
    renderMenuImportReview();
  } catch (error) { console.error("Menu import failed", error); alert("Menu import failed. Please check Excel format and try again."); }
  finally { importMenuBtn.disabled = false; importMenuBtn.innerHTML = '<i class="fas fa-file-import"></i> Import Menu'; }
}

function downloadSampleMenuPdf() {
  const lines = ["SCAN2PLATE MENU IMPORT SAMPLE", "", "BURGERS", "Aloo Burger 79", "Cheese Burger 99", "", "DRINKS", "Cold Coffee 89", "Lemon Tea 30"];
  const stream = `BT /F1 15 Tf 50 780 Td ${lines.map((line, index) => `${index ? "0 -22 Td " : ""}(${line.replace(/[()\\]/g, "\\$&")}) Tj`).join(" ")} ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = "%PDF-1.4\n", offsets = [0]; objects.forEach((object, index) => { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }); const xref = pdf.length; pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([pdf], { type:"application/pdf" })); link.download = "scan2plate-menu-import-sample.pdf"; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function downloadMenuExcelFormat() {
  const sampleRows = [
    ["Pizza", "Margherita", "Veg", 89, "Cheesy classic pizza", "Yes", "", "Yes", "Small", 89, "Medium", 129, "", "", "", "", 1, "pizza,veg"],
    ["Pizza", "Chicken Tikka Pizza", "Non Veg", 139, "Chicken tikka pizza", "Yes", "", "Yes", "Small", 139, "Medium", 199, "", "", "", "", 2, "pizza,nonveg"],
    ["Burger", "Aloo Tikki Burger", "Veg", 60, "", "Yes", "", "No", "", "", "", "", "", "", "", "", 1, "burger,veg"],
    ["Main Course", "Paneer Masala", "Veg", 120, "", "Yes", "", "Yes", "Half", 120, "Full", 220, "", "", "", "", 1, "paneer"],
    ["Momos", "Crispy Momo", "Veg", 90, "", "Yes", "", "Yes", "Veg", 90, "Paneer", 100, "", "", "", "", 1, "momo"],
    ["Momos", "Crispy Momo Chicken", "Non Veg", 130, "", "Yes", "", "No", "", "", "", "", "", "", "", "", 2, "momo,nonveg"]
  ];
  if (window.XLSX) {
    const workbook = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(workbook, window.XLSX.utils.aoa_to_sheet([menuExcelColumns, ...sampleRows]), "Menu Format");
    window.XLSX.utils.book_append_sheet(workbook, window.XLSX.utils.aoa_to_sheet([["Instructions"], ...menuExcelInstructions.map(text => [text])]), "Instructions");
    window.XLSX.writeFile(workbook, "scan2plate-menu-format.xlsx");
    return;
  }
  const csv = [menuExcelColumns, ...sampleRows].map(row => row.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "scan2plate-menu-format.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

function getTaxPercent() {
  return Number(restaurantSettings.taxPercent || 0);
}

function orderItemsArray(order = {}) {
  return Array.isArray(order.items) ? order.items : [];
}

function effectiveOrderTotals(order = {}) {
  const rawFee = Number(order.deliveryFee);
  const deliveryFee = Number.isFinite(rawFee) && rawFee > 0 ? rawFee : 0;

  if (!Array.isArray(order.items) && order.grandTotal != null) {
    // Legacy/malformed record with no usable items array: keep its own stored totals
    // instead of recomputing from an empty item list (which would report it as ₹0).
    // A stored grandTotal already includes any delivery fee, so it is not re-added.
    return {
      itemsTotal: Number(order.itemsTotal ?? order.subtotal ?? order.grandTotal ?? 0),
      subtotal: Number(order.subtotal ?? order.itemsTotal ?? order.grandTotal ?? 0),
      discountAmount: Number(order.discountAmount || 0),
      taxableAmount: Number(order.taxableAmount ?? order.grandTotal ?? 0),
      tax: Number(order.tax || 0),
      deliveryFee,
      grandTotal: Number(order.grandTotal || 0),
      taxPercent: Number(order.taxPercent ?? order.taxPercentSnapshot ?? 0)
    };
  }

  // calculateOrderTotals only knows about items, discount and tax. The delivery
  // fee is added here, once, so every screen that reads effective totals — order
  // cards, bills, reports — shows the same amount the customer was charged.
  const totals = calculateOrderTotals(orderItemsArray(order), restaurantSettings, order);
  return { ...totals, deliveryFee, grandTotal: totals.grandTotal + deliveryFee };
}

function withEffectiveOrderTotals(order = {}) {
  const totals = effectiveOrderTotals(order);
  return { ...order, ...totals, taxPercentSnapshot: order.taxPercentSnapshot ?? totals.taxPercent };
}

function restaurantTimezone() {
  return restaurantSettings.timezone || restaurantSettings.timeZone || "Asia/Kolkata";
}

function dailyResetTime() {
  return normalizeResetTime(restaurantSettings.businessDayStartTime || restaurantSettings.dailyOrderResetTime || dailyOrderResetTimeFieldEl?.value || "04:00");
}

function todayDateStr(date = new Date()) {
  return getBusinessDate(dailyResetTime(), restaurantTimezone(), date);
}

function orderBusinessDate(order = {}) {
  if (order.businessDate) return String(order.businessDate);
  if (order.dailyOrderDate) return String(order.dailyOrderDate);
  const date = orderCreatedDate(order);
  return date ? todayDateStr(date) : "";
}

function timestampBusinessDate(value) {
  const date = timestampToDate(value);
  return date ? todayDateStr(date) : "";
}

/* ---------------------------------------------------------
   DAILY ORDER + BILL SERIAL ALLOCATION

   This restaurant's numbering has always been per business day
   (counters/<businessDate>, reset at the configured business-day
   start time), so the bill serial follows the same daily cycle:
   15 March -> 001, 002, 003; 16 March -> 001, 002, 003.

   Both numbers are allocated inside ONE Firestore transaction on
   ONE counter document, which is what makes them safe against
   simultaneous billing from several staff, several devices, a
   page refresh, a reopened browser, and offline/online resync:
   Firestore retries the transaction on contention, so two bills
   created at the same instant can never receive the same serial.

   A deleted or cancelled bill never releases its number — the
   counter only ever moves forward, so serials are never reused.
--------------------------------------------------------- */
async function nextDailyOrderMeta() {
  const resetTime = dailyResetTime();
  const timezone = restaurantTimezone();
  const businessDate = getBusinessDate(resetTime, timezone);
  const counterRef = doc(db, "restaurants", restaurantId, "counters", businessDate);
  const allocated = await runTransaction(db, async transaction => {
    const snap = await transaction.get(counterRef);
    const { dailyOrderNo: nextOrderNo, billSerialNumber: nextBillSerial } = allocateFromCounter(snap.exists() ? snap.data() : {});
    transaction.set(counterRef, {
      businessDate,
      dailyOrderDate: businessDate,
      dailyResetTime: resetTime,
      businessTimezone: timezone,
      lastDailyOrderNo: nextOrderNo,
      lastBillSerialNumber: nextBillSerial,
      updatedAt: serverTimestamp()
    }, { merge: true });
    return { nextOrderNo, nextBillSerial };
  });
  const dailyOrderNo = allocated.nextOrderNo;
  const billSerialNumber = allocated.nextBillSerial;
  return {
    dailyOrderNo,
    businessDate,
    orderNumberLabel: `Order No ${dailyOrderNo}`,
    dailyResetTime: resetTime,
    dailyOrderDate: businessDate,
    businessTimezone: timezone,
    displayOrderNo: String(dailyOrderNo),
    billSerialNumber,
    billSerialLabel: formatBillSerial(billSerialNumber),
    billNo: formatBillSerial(billSerialNumber),
    billDate: businessDate
  };
}

function timestampToDate(ts) {
  if (!ts) return null;
  if (ts.toDate) return ts.toDate();
  if (typeof ts.seconds === "number") return new Date(ts.seconds * 1000);
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDateTime(ts) {
  const d = timestampToDate(ts);
  if (!d) return "-";
  return d.toLocaleString("en-IN");
}

function formatDateOnly(ts) {
  const d = timestampToDate(ts);
  if (!d) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getTodayRange() {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const endOfDay = new Date(startOfDay);
  endOfDay.setHours(23, 59, 59, 999);
  return { startOfDay, endOfDay };
}

function orderCreatedDate(order = {}) {
  return timestampToDate(order.createdAt) ||
    timestampToDate(order.orderTime) ||
    timestampToDate(order.timestamp) ||
    timestampToDate(order.date) ||
    timestampToDate(order.updatedAt);
}

function normalizeOrderDate(value = {}) {
  if (value instanceof Date) return timestampToDate(value);
  if (value && typeof value === "object" && !value.toDate && typeof value.seconds !== "number") {
    return orderCreatedDate(value);
  }
  return timestampToDate(value);
}

function filterOrdersByDateRange(orders = [], startDate = null, endDate = null) {
  const start = normalizeOrderDate(startDate);
  const end = normalizeOrderDate(endDate);
  if (start) start.setHours(0, 0, 0, 0);
  if (end) end.setHours(23, 59, 59, 999);
  return orders.filter(order => {
    const date = normalizeOrderDate(order);
    if (!date) return false;
    if (start && date < start) return false;
    if (end && date > end) return false;
    return true;
  });
}

function isOrderToday(order = {}) {
  return orderBusinessDate(order) === todayDateStr();
}

function isOrderActive(order = {}) {
  const status = String(order.status || "pending").toLowerCase();
  const payment = String(order.paymentStatus || "unpaid").toLowerCase();
  return ["pending", "accepted", "preparing", "ready"].includes(status) &&
    payment !== "paid" &&
    order.billClosed !== true;
}

const isActiveOrder = isOrderActive;

function isOrderCompleted(order = {}) {
  const status = String(order.status || "").toLowerCase();
  const payment = String(order.paymentStatus || "").toLowerCase();
  return ["served", "completed"].includes(status) || payment === "paid";
}

// Centralized: once the kitchen workflow itself has reached a terminal state,
// operational actions (Accept/Preparing/Ready/Reject/+10 min/KOT) no longer
// apply, independent of payment status (a pre-paid online order that hasn't
// been accepted yet is NOT workflow-closed, so this must key off status only).
// The list itself lives in table-bills.js, so the Tables grid, the Quick
// Billing picker and this all agree on what "still running" means.
function isOrderWorkflowClosed(order = {}) {
  return CLOSED_WORKFLOW_STATUSES.includes(String(order.status || "pending").toLowerCase());
}

function orderAmount(order = {}) {
  return Number(order.grandTotal ?? order.totalAmount ?? order.total ?? order.amount ?? 0);
}

function normalizedPaymentMethod(order = {}) {
  return String(order.paymentMethod || order.payMode || order.paymentType || "cash").toLowerCase();
}

function formatBillDate(ts) {
  const d = timestampToDate(ts) || new Date();
  return d.toLocaleDateString("en-IN");
}

function formatBillTime(ts) {
  const d = timestampToDate(ts) || new Date();
  return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function getStatusClass(status = "") {
  const s = String(status).toLowerCase();
  if (s === "pending" || s === "accepted") return "pending";
  if (s === "preparing") return "preparing";
  if (s === "ready" || s === "served" || s === "completed") return "ready";
  if (s === "cancelled" || s === "rejected") return "cancelled";
  return "pending";
}

function tsToMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.seconds === "number") return ts.seconds * 1000;
  if (ts instanceof Date) return ts.getTime();
  const parsed = new Date(ts).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function getEtaStartedMs(order) {
  return tsToMs(order.etaStartedAt) || 0;
}

function getRemainingSeconds(order) {
  const status = String(order?.status || "").toLowerCase();
  const etaMinutes = Number(order?.etaMinutes || 10);
  const startMs = getEtaStartedMs(order);

  if (!startMs || !["accepted", "preparing", "ready"].includes(status)) return null;

  const endMs = startMs + etaMinutes * 60 * 1000;
  return Math.max(0, Math.floor((endMs - Date.now()) / 1000));
}

function formatRemaining(seconds) {
  if (seconds === null) return "Not Started";
  const safe = Math.max(0, Number(seconds || 0));
  const mm = Math.floor(safe / 60);
  const ss = safe % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function buildOrderItemSnapshot(items = []) {
  const map = new Map();
  items.forEach(i => {
    const key = String(i.id || i.name || "");
    map.set(key, Number(i.qty || 0));
  });
  return map;
}

function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function buildUpiUrl({ upiId, name, amount, orderId }) {
  return (
    `upi://pay?pa=${encodeURIComponent(upiId)}` +
    `&pn=${encodeURIComponent(name)}` +
    `&am=${encodeURIComponent(Number(amount).toFixed(2))}` +
    `&cu=INR` +
    `&tn=${encodeURIComponent("Bill Payment " + orderId)}`
  );
}

function buildQrUrl(upiUrl) {
  // High-resolution, pure black QR with a four-module quiet zone. qrserver's
  // `ecc=H` is the high error-correction setting used for printed UPI QR codes.
  return `https://api.qrserver.com/v1/create-qr-code/?format=png&size=1800x1800&ecc=H&margin=4&color=000000&bgcolor=FFFFFF&data=${encodeURIComponent(upiUrl)}`;
}

function waitForImageLoad(image, timeoutMs = 8000) {
  if (!image) return Promise.reject(new Error("Image is missing"));
  if (image.complete && image.naturalWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Image load timed out")), timeoutMs);
    image.addEventListener("load", () => { clearTimeout(timeout); resolve(); }, { once: true });
    image.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Image failed to load")); }, { once: true });
  });
}

function logoCacheKey() {
  return `scan2plate_bill_logo_${restaurantId || "restaurant"}`;
}

function readCachedRestaurantLogo() {
  try {
    const cached = JSON.parse(localStorage.getItem(logoCacheKey()) || "{}");
    return cached && typeof cached === "object" ? cached : {};
  } catch {
    return {};
  }
}

function writeCachedRestaurantLogo(sourceUrl, dataUrl) {
  if (!sourceUrl || !dataUrl || !String(dataUrl).startsWith("data:image/")) return;
  try {
    localStorage.setItem(logoCacheKey(), JSON.stringify({ sourceUrl, dataUrl, cachedAt: Date.now() }));
  } catch (error) {
    console.warn("Restaurant logo cache skipped", error);
  }
}

function writeRemoteLogoFallback(sourceUrl) {
  if (!sourceUrl) return;
  try {
    localStorage.setItem(logoCacheKey(), JSON.stringify({ sourceUrl, remoteUrlFallback: true, cachedAt: Date.now() }));
  } catch {}
}

function clearCachedRestaurantLogo() {
  try {
    localStorage.removeItem(logoCacheKey());
  } catch {}
}

function cleanSettingText(value = "") {
  const text = String(value ?? "").trim();
  return /^(undefined|null)$/i.test(text) ? "" : text;
}

function normalizeLogoDataUrl(value = "") {
  const raw = cleanSettingText(value);
  if (!raw) return "";
  if (raw.startsWith("data:image/")) return raw;
  if (/^[A-Za-z0-9+/=\s]+$/.test(raw) && raw.length > 80) return `data:image/png;base64,${raw.replace(/\s+/g, "")}`;
  return "";
}

function logoDebugFields(settings = restaurantSettings) {
  return {
    logo: cleanSettingText(settings.logo),
    logoUrl: cleanSettingText(settings.logoUrl),
    uploadedLogoUrl: cleanSettingText(settings.uploadedLogoUrl || settings.restaurantLogoUrl),
    logoBase64: Boolean(normalizeLogoDataUrl(settings.logoBase64)),
    logoDataUrl: Boolean(normalizeLogoDataUrl(settings.logoDataUrl)),
    cachedLogo: Boolean(cachedLogoForCurrentUrl())
  };
}

function configuredRestaurantLogoUrl() {
  return String(
    restaurantSettings.uploadedLogoUrl ||
    restaurantSettings.restaurantLogoUrl ||
    restaurantSettings.logoUrl ||
    restaurantSettings.logo ||
    ""
  ).trim();
}

function cachedLogoForCurrentUrl() {
  const cached = readCachedRestaurantLogo();
  if (!cached.dataUrl) return "";
  const logoUrl = configuredRestaurantLogoUrl();
  return logoUrl && cached.sourceUrl === logoUrl ? cached.dataUrl : "";
}

function configuredLogoDataUrl() {
  return normalizeLogoDataUrl(restaurantSettings.logoBase64) || normalizeLogoDataUrl(restaurantSettings.logoDataUrl);
}

async function imageUrlToDataUrl(url, timeoutMs = 3000) {
  if (!url) return "";
  if (String(url).startsWith("data:image/")) return url;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { mode: "cors", cache: "force-cache", signal: controller.signal });
    if (!response.ok) throw new Error("Logo download failed");
    const blob = await response.blob();
    if (!String(blob.type || "").startsWith("image/")) throw new Error("Logo response is not an image");
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Logo conversion failed"));
      reader.readAsDataURL(blob);
    });
  } finally {
    clearTimeout(timeout);
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Logo conversion failed"));
    reader.readAsDataURL(blob);
  });
}

function preloadImageSource(src = "", timeoutMs = 3000) {
  if (!src) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timeout = setTimeout(() => reject(new Error("Logo preload timed out")), timeoutMs);
    image.onload = () => { clearTimeout(timeout); resolve(); };
    image.onerror = () => { clearTimeout(timeout); reject(new Error("Logo preload failed")); };
    image.src = src;
  });
}

async function resolveBillLogoSource({ allowRemote = true } = {}) {
  const savedLogo = configuredLogoDataUrl();
  const uploadedLogoUrl = String(restaurantSettings.uploadedLogoUrl || restaurantSettings.restaurantLogoUrl || "").trim();
  const logoUrl = String(restaurantSettings.logoUrl || restaurantSettings.logo || "").trim();
  const cachedLogo = cachedLogoForCurrentUrl();
  const sourceUrl = uploadedLogoUrl || logoUrl;
  const cached = readCachedRestaurantLogo();
  const cachedRemoteFallback = Boolean(sourceUrl && cached.sourceUrl === sourceUrl && cached.remoteUrlFallback);
  devLog("Print bill logo fields", logoDebugFields());

  if (savedLogo) {
    writeCachedRestaurantLogo(sourceUrl || "saved-data-url", savedLogo);
    devLog("Bill logo source used", "settings.logoBase64/logoDataUrl");
    return savedLogo;
  }
  if (!allowRemote) return cachedLogo || "";
  if (!sourceUrl) return cachedLogo || "";
  if (cachedLogo) {
    devLog("Bill logo source used", "cachedLogo");
    return cachedLogo;
  }
  if (cachedRemoteFallback) {
    devLog("Bill logo source used", "cachedRemoteUrlFallback");
    return sourceUrl;
  }

  try {
    const dataUrl = await imageUrlToDataUrl(sourceUrl, 3000);
    if (dataUrl) {
      writeCachedRestaurantLogo(sourceUrl, dataUrl);
      devLog("Bill logo source used", sourceUrl === uploadedLogoUrl ? "settings.uploadedLogoUrl" : "settings.logoUrl/settings.logo");
      return dataUrl;
    }
  } catch (error) {
    devLog("Restaurant logo not ready; using cached/text fallback", error);
  }
  if (sourceUrl) {
    writeRemoteLogoFallback(sourceUrl);
    devLog("Bill logo source used", "remoteUrlFallback");
    return sourceUrl;
  }
  return "";
}

function applyBillLogoSource(src = "") {
  if (!billLogoEl) return;
  billLogoEl.onload = null;
  billLogoEl.onerror = null;
  if (!src) {
    billLogoEl.classList.remove("logo");
    billLogoEl.classList.remove("restaurant-logo");
    billLogoEl.style.display = "none";
    billLogoEl.removeAttribute("src");
    return;
  }
  billLogoEl.onerror = () => {
    billLogoEl.onerror = null;
    billLogoEl.style.display = "none";
    billLogoEl.removeAttribute("src");
  };
  billLogoEl.classList.add("logo");
  billLogoEl.classList.add("restaurant-logo");
  billLogoEl.src = src;
  billLogoEl.style.display = "block";
}

async function billQrAsPngDataUrl() {
  if (!billUpiQrImgEl || billUpiQrImgEl.style.display === "none" || !billUpiQrImgEl.src) throw new Error("UPI QR unavailable");
  await waitForImageLoad(billUpiQrImgEl);
  if (billUpiQrImgEl.src.startsWith("data:image/png")) return billUpiQrImgEl.src;
  const response = await fetch(billUpiQrImgEl.src, { mode: "cors", cache: "no-store" });
  if (!response.ok) throw new Error("Unable to download QR image");
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error("QR conversion failed")); image.src = objectUrl; });
    const canvas = document.createElement("canvas");
    // Keep the full high-resolution source (normally 1800px) for crisp thermal output.
    canvas.width = image.naturalWidth || 1800;
    canvas.height = image.naturalHeight || 1800;
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function getRestaurantLogoUrl() {
  return configuredRestaurantLogoUrl();
}

function setLogoPreview(url = "") {
  if (!restaurantLogoPreviewEl) return;
  restaurantLogoPreviewEl.onerror = () => {
    restaurantLogoPreviewEl.onerror = null;
    restaurantLogoPreviewEl.src = "./logo.PNG";
    restaurantLogoPreviewEl.style.display = "block";
  };
  restaurantLogoPreviewEl.src = url || "./logo.PNG";
  restaurantLogoPreviewEl.style.display = "block";
}

function markRestaurantLogoRemoved() {
  restaurantLogoMarkedForRemoval = true;
  selectedRestaurantLogoFile = null;
  window.scan2plateSelectedRestaurantLogoFile = null;
  restaurantSettings.restaurantLogoUrl = "";
  restaurantSettings.uploadedLogoUrl = "";
  restaurantSettings.restaurantLogoStoragePath = "";
  restaurantSettings.logoUrl = "";
  restaurantSettings.logo = "";
  restaurantSettings.logoDataUrl = "";
  restaurantSettings.logoBase64 = "";
  if (restaurantLogoUploadEl) restaurantLogoUploadEl.value = "";
  if (logoFieldEl) logoFieldEl.value = "";
  if (restaurantLogoPreviewObjectUrl) {
    URL.revokeObjectURL(restaurantLogoPreviewObjectUrl);
    restaurantLogoPreviewObjectUrl = "";
  }
  clearCachedRestaurantLogo();
  setLogoPreview("");
}

function logoUploadErrorMessage(error = {}) {
  const code = error.code || "";
  const message = error.message || String(error || "Unknown error");
  if (code === "logo-upload-timeout" || /timed out/i.test(message)) {
    return "Logo upload timed out. Please try a smaller image or check Firebase Storage/backend.";
  }
  if (code === "storage/unauthorized" || code === "storage/unauthenticated" || /permission|unauthorized/i.test(message)) {
    return "Firebase Storage permission denied. Use backend upload or update Storage rules.";
  }
  if (/cors|cross-origin/i.test(message)) {
    return "Storage CORS issue.";
  }
  // Anything else is an internal failure: the code/message is already in the
  // console for support, so the owner only gets a plain-language message.
  return "Could not upload the logo. Please try a smaller image, or try again in a moment.";
}

function detailedErrorMessage(error = {}) {
  if (error?.code || error?.message) return `${error.code ? `${error.code}: ` : ""}${error.message || "Unknown error"}`;
  return String(error || "Unknown error");
}

function withTimeout(promise, ms, message, code = "timeout") {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(message);
      error.code = code;
      reject(error);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}

function setSaveSettingsProgress(text = "Save Settings", saving = false) {
  if (!saveSettingsBtn) return;
  saveSettingsBtn.disabled = Boolean(saving);
  const icon = saving ? `<i class="fas fa-spinner fa-spin"></i>` : `<i class="fas fa-save"></i>`;
  saveSettingsBtn.innerHTML = `${icon} ${text}`;
}

function validateLogoFile(file) {
  if (!file) throw new Error("Select a logo image first.");
  const nameOk = /\.(jpe?g|png|webp|gif|svg)$/i.test(file.name || "");
  if (!String(file.type || "").startsWith("image/") && !nameOk) throw new Error("Use an image logo file.");
  if (file.size > 5 * 1024 * 1024) throw new Error("Logo image must be 5MB or smaller.");
}

function loadLogoImage(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    try { validateLogoFile(file); } catch (error) { return reject(error); }
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Logo image could not be read"));
    };
    image.src = objectUrl;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Logo could not be processed")), type, quality);
  });
}

async function compressLogoFile(file) {
  if (!file) return null;
  validateLogoFile(file);
  const image = await loadLogoImage(file);
  if (!image) return null;
  const maxSize = 300;
  const scale = Math.min(1, maxSize / Math.max(1, image.naturalWidth || image.width), maxSize / Math.max(1, image.naturalHeight || image.height));
  const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
  const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  const targetBytes = 250 * 1024;
  const qualities = [0.75, 0.68, 0.6, 0.52, 0.45];
  let blob = null;
  for (const quality of qualities) {
    blob = await canvasToBlob(canvas, "image/jpeg", quality);
    if (blob.size <= targetBytes) break;
  }
  if (!blob) throw new Error("Logo could not be processed");
  if (blob.size > 1024 * 1024) throw new Error("Logo image must be 1MB or smaller after compression.");
  const baseName = String(file.name || "logo").replace(/\.[^.]+$/, "") || "logo";
  return new File([blob], `${baseName}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
}

function logoBackendUrl() {
  return getBackendBaseUrl();
}

async function uploadRestaurantLogoWithFirebase(file) {
  if (!restaurantId) throw new Error("restaurantId missing");
  const path = `restaurants/${restaurantId}/logo/logo-${Date.now()}.jpg`;
  const logoRef = storageRef(getStorage(app), path);
  try {
    await uploadBytes(logoRef, file, { contentType: file.type || "image/jpeg" });
    return { url: await getDownloadURL(logoRef), path };
  } catch (error) {
    throw new Error(logoUploadErrorMessage(error));
  }
}

async function uploadRestaurantLogoWithBackend(file) {
  if (!file) return null;
  if (!restaurantId) throw new Error("Restaurant ID missing. Please login again.");
  validateLogoFile(file);
  const backendUrl = logoBackendUrl();
  const form = new FormData();
  form.append("logo", file, file.name || `logo-${Date.now()}.jpg`);
  const response = await fetch(`${backendUrl}/api/restaurants/${encodeURIComponent(restaurantId)}/logo`, {
    method: "POST",
    headers: await purchaseAuthHeaders(),
    body: form
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok || data.ok === false) {
    const detail = data.error || text || response.statusText;
    throw new Error(`Logo upload failed. Backend URL used: ${backendUrl}; Restaurant ID: ${restaurantId}; HTTP ${response.status}; ${detail}`);
  }
  if (!data.logoUrl) throw new Error("Backend upload did not return logoUrl.");
  return { url: data.logoUrl, path: data.storagePath || "" };
}

async function uploadRestaurantLogo(file) {
  devLog("[Settings Save] Logo upload start", {
    restaurantId,
    hasSelectedLogoFile: Boolean(file),
    fileName: file?.name || "",
    fileType: file?.type || "",
    fileSize: file?.size || 0
  });
  try {
    devLog("[Settings Save] upload method: backend");
    const uploaded = await withTimeout(
      uploadRestaurantLogoWithBackend(file),
      45000,
      "Logo upload timed out. Please try a smaller image or check Firebase Storage/backend.",
      "logo-upload-timeout"
    );
    devLog("[Settings Save] upload success URL", uploaded?.url || "");
    return uploaded;
  } catch (backendError) {
    console.warn("[Settings Save] backend logo upload failed", detailedErrorMessage(backendError));
    throw backendError;
  }
}

function isManualOrder(order = {}) {
  const source = String(order.source || "").toLowerCase();
  return order.isManualOrder === true || order.isManualBill === true || source === "manual_admin" || source === "quick_billing" || source === "manual";
}

function shouldRingForOrder(order = {}) {
  const source = String(order.source || "").toLowerCase();
  if (isManualOrder(order)) return false;
  if (source && !["customer_qr", "qr_order", "qr-order", "online_customer", "customer"].includes(source)) return false;
  return true;
}

function displayCustomerName(order = {}) {
  return order.customerName || (isManualOrder(order) ? "-" : "Walk-in");
}

function displayCustomerPhone(order = {}) {
  return order.customerPhone || (isManualOrder(order) ? "-" : "");
}

function updateUserCard() {
  const name = currentUser.name || currentUser.email || "Admin";
  const role = currentUser.role || "Restaurant Admin";
  if (userNameEl) userNameEl.textContent = name;
  if (userRoleEl) userRoleEl.textContent = role;
  if (userAvatarEl) userAvatarEl.textContent = String(name).charAt(0).toUpperCase();
}

function renderCategoryChips(container, categories, selected, clickHandler) {
  if (!container) return;

  const allChips = ["all", ...categories];

  container.innerHTML = allChips
    .map(cat => `
      <button type="button" class="tab-pill ${cat === selected ? "active" : ""}" data-category="${escapeHtml(cat)}">
        ${escapeHtml(cat === "all" ? "All" : cat)}
      </button>
    `)
    .join("");

  container.querySelectorAll("[data-category]").forEach(btn => {
    btn.addEventListener("click", () => clickHandler(btn.dataset.category || "all"));
  });
}

/**
 * The same choice as renderCategoryChips, down the side instead of across.
 *
 * A separate function rather than a flag on that one: the Menu Items screen
 * still wants pills, and the two differ in markup, not only in direction.
 *
 * One delegated listener on the container, re-bound only when the container
 * changes, so repainting the list cannot stack handlers.
 */
function renderCategoryList(container, items, selected, clickHandler) {
  if (!container) return;

  container.innerHTML = categoryListModel(items, selected).map(entry => `
    <button type="button" class="s2p-cat-btn${entry.active ? " active" : ""}"
            data-category="${escapeHtml(entry.key)}"${entry.active ? ' aria-current="true"' : ""}>
      <span class="s2p-cat-name">${escapeHtml(entry.label)}</span>
      <span class="s2p-cat-count">${entry.count}</span>
    </button>`).join("");

  if (container.dataset.s2pCatBound === "true") return;
  container.dataset.s2pCatBound = "true";
  container.addEventListener("click", event => {
    const button = event.target.closest("[data-category]");
    if (button) clickHandler(button.dataset.category || ALL_CATEGORIES);
  });
}

function setNotice(message = "", type = "info") {
  if (!manualBillMsgEl) return;

  if (!message) {
    manualBillMsgEl.className = "notice-box info hidden";
    manualBillMsgEl.innerHTML = `<i class="fas fa-info-circle"></i><span></span>`;
    return;
  }

  manualBillMsgEl.className = `notice-box ${type}`;
  manualBillMsgEl.innerHTML = `<i class="fas fa-info-circle"></i><span>${escapeHtml(message)}</span>`;
}

function showAdminToast(message = "", type = "success") {
  const old = document.getElementById("adminToast");
  if (old) old.remove();
  const toast = document.createElement("div");
  toast.id = "adminToast";
  const tone = type === "danger" ? "var(--danger)" : type === "warning" ? "var(--warning)" : "var(--success)";
  toast.style.cssText = `position:fixed;right:18px;bottom:18px;z-index:100000;background:${tone};color:#fff;padding:12px 14px;border-radius:12px;box-shadow:var(--shadow-lg);font-size:13px;font-weight:800;max-width:min(92vw,360px);`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

function getTableOptions() {
  const seen = new Set();
  const count = Math.max(1, Number(restaurantSettings.tableCount || 20));
  for (let i = 1; i <= count; i++) seen.add(String(i).padStart(2, "0"));

  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function renderTableNumberOptions(selectedValue = "") {
  if (!manualTableNoEl) return;

  const selected = String(selectedValue || manualTableNoEl.value || "01").padStart(2, "0");

  manualTableNoEl.innerHTML = getTableOptions()
    .map(t => {
      const value = String(t).padStart(2, "0");
      return `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>Table ${escapeHtml(value)}</option>`;
    })
    .join("");

  manualTableNoEl.value = selected; // ✅ force update
}

/* =========================================================
   ADMIN FULLSCREEN POPUP ALERT
========================================================= */
const adminAudioNewOrder = new Audio("./assets/notification.mp3");
adminAudioNewOrder.loop = true;
adminAudioNewOrder.preload = "auto";

const adminAudioUpdatedOrder = new Audio("./assets/notification.mp3");
adminAudioUpdatedOrder.loop = true;
adminAudioUpdatedOrder.preload = "auto";
adminAudioUpdatedOrder.playbackRate = 1.12;

let adminAudioUnlocked = false;
let adminAlertPlaying = false;
let adminAlertType = "";
let adminFirstRealtimeLoad = true;
const adminSeenRealtimeKeys = new Map();
const adminMutedOrderIds = new Set((() => {
  try {
    const parsed = JSON.parse(localStorage.getItem("scan2plate_muted_order_alerts") || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    localStorage.removeItem("scan2plate_muted_order_alerts");
    return [];
  }
})());
let adminPendingAlarmIds = new Set();

async function unlockAdminAudio() {
  if (adminAudioUnlocked) return;
  try {
    adminAudioNewOrder.muted = true;
    await adminAudioNewOrder.play();
    adminAudioNewOrder.pause();
    adminAudioNewOrder.currentTime = 0;
    adminAudioNewOrder.muted = false;

    adminAudioUpdatedOrder.muted = true;
    await adminAudioUpdatedOrder.play();
    adminAudioUpdatedOrder.pause();
    adminAudioUpdatedOrder.currentTime = 0;
    adminAudioUpdatedOrder.muted = false;

    adminAudioUnlocked = true;
  } catch (err) {
    devLog("Admin audio locked until user interaction");
  }
}

document.addEventListener("click", unlockAdminAudio, { once: true });
document.addEventListener("touchstart", unlockAdminAudio, { once: true });
document.addEventListener("keydown", unlockAdminAudio, { once: true });

function ensureAdminAlertBanner() {
  let banner = document.getElementById("adminAlertBanner");
  if (banner) return banner;

  banner = document.createElement("div");
  banner.id = "adminAlertBanner";
  banner.style.cssText = `
    position:fixed;
    inset:0;
    background:rgba(0,0,0,.76);
    z-index:999999;
    display:none;
    align-items:center;
    justify-content:center;
    padding:20px;
  `;

  banner.innerHTML = `
    <div style="
      width:min(92vw,640px);
      background:#ffffff;
      border-radius:28px;
      padding:30px 24px;
      box-shadow:0 20px 70px rgba(0,0,0,.25);
      text-align:center;
    ">
      <div id="adminAlertEmoji" style="font-size:56px;line-height:1;margin-bottom:12px;">🔔</div>
      <div id="adminAlertTitle" style="font-size:30px;font-weight:800;margin-bottom:10px;color:#111;">New Order</div>
      <div id="adminAlertText" style="font-size:18px;color:#555;line-height:1.6;margin-bottom:20px;">
        Please check live orders now.
      </div>
      <button id="dismissAdminAlertBtn" style="
        border:none;
        background:#111;
        color:#fff;
        padding:14px 26px;
        border-radius:14px;
        font-size:16px;
        font-weight:800;
        cursor:pointer;
      ">Mute Pending Alarm</button>
    </div>
  `;

  document.body.appendChild(banner);
  document.getElementById("dismissAdminAlertBtn")?.addEventListener("click", () => {
    adminPendingAlarmIds.forEach(id => adminMutedOrderIds.add(id));
    localStorage.setItem("scan2plate_muted_order_alerts", JSON.stringify([...adminMutedOrderIds]));
    stopAdminAlert();
  });

  return banner;
}

function showAdminAlertBanner(type = "new_order") {
  ensureAdminAlertBanner();

  const emoji = document.getElementById("adminAlertEmoji");
  const title = document.getElementById("adminAlertTitle");
  const text = document.getElementById("adminAlertText");
  const banner = document.getElementById("adminAlertBanner");

  if (type === "updated_order") {
    if (emoji) emoji.textContent = "🆕";
    if (title) title.textContent = "Order Updated!";
    if (text) text.textContent = "Customer added new items to an existing order. Please check now.";
  } else {
    if (emoji) emoji.textContent = "🔔";
    if (title) title.textContent = "New Order Arrived!";
    if (text) text.textContent = `${adminPendingAlarmIds.size} New Order${adminPendingAlarmIds.size === 1 ? "" : "s"} Pending — accept, reject, or mute the alarm.`;
  }

  if (banner) banner.style.display = "flex";
}

function hideAdminAlertBanner() {
  const banner = document.getElementById("adminAlertBanner");
  if (banner) banner.style.display = "none";
}

function startAdminAlert(type = "new_order") {
  if (adminAlertPlaying && adminAlertType === type) return;

  stopAdminAlert(false);
  adminAlertPlaying = true;
  adminAlertType = type;
  showAdminAlertBanner(type);

  try {
    const audio = type === "updated_order" ? adminAudioUpdatedOrder : adminAudioNewOrder;
    audio.currentTime = 0;
    audio.play().catch(err => devLog("Admin audio blocked", err));
  } catch (err) {
    devLog("Admin audio unlock failed", err);
  }

  document.title = type === "updated_order" ? "🆕 Order Updated!" : "🚨 New Order!";
}

function stopAdminAlert(resetTitle = true) {
  try {
    adminAudioNewOrder.pause();
    adminAudioNewOrder.currentTime = 0;
    adminAudioUpdatedOrder.pause();
    adminAudioUpdatedOrder.currentTime = 0;
  } catch (err) {}

  adminAlertPlaying = false;
  adminAlertType = "";
  hideAdminAlertBanner();

  if (resetTitle) document.title = "Admin Dashboard";
}

// Do not stop a new-order alarm merely because the tab loses focus.

function buildRealtimeKey(order) {
  return JSON.stringify({
    status: String(order.status || "").toLowerCase(),
    hasNewItems: order.hasNewItems === true,
    updatedAt: tsToMs(order.updatedAt),
    itemsText: order.newlyAddedItemsText || "",
    grandTotal: Number(order.grandTotal || 0)
  });
}

function handleRealtimeAdminAlerts(orders) {
  let shouldPlay = false;
  let type = "new_order";

  orders.forEach(order => {
    const key = buildRealtimeKey(order);
    const oldKey = adminSeenRealtimeKeys.get(order.id);

    const canAlert = shouldRingForOrder(order);

    if (!adminFirstRealtimeLoad && canAlert) {
      if (!oldKey) {
        shouldPlay = true;
        type = "new_order";
      } else if (oldKey !== key) {
        if (order.hasNewItems === true) {
          shouldPlay = true;
          type = "updated_order";
        } else if (String(order.status || "").toLowerCase() === "pending") {
          shouldPlay = true;
          type = "new_order";
        }
      }
    }

    adminSeenRealtimeKeys.set(order.id, key);
  });

  const currentIds = new Set(orders.map(o => o.id));
  [...adminSeenRealtimeKeys.keys()].forEach(id => {
    if (!currentIds.has(id)) adminSeenRealtimeKeys.delete(id);
  });

  adminFirstRealtimeLoad = false;
  adminPendingAlarmIds = new Set(orders.filter(order => String(order.status || "").toLowerCase() === "pending" && shouldRingForOrder(order)).map(order => order.id));
  [...adminMutedOrderIds].forEach(id => { if (!adminPendingAlarmIds.has(id)) adminMutedOrderIds.delete(id); });
  localStorage.setItem("scan2plate_muted_order_alerts", JSON.stringify([...adminMutedOrderIds]));
  const unmutedPending = [...adminPendingAlarmIds].filter(id => !adminMutedOrderIds.has(id));
  if (unmutedPending.length) startAdminAlert(type);
  else if (adminAlertPlaying) stopAdminAlert();
}

/* =========================================================
   PAYMENT MODAL
========================================================= */
/**
 * Ask how the money arrived, then record it.
 *
 * `onPaid` lets a caller continue the sequence once the payment is saved —
 * the billing screen uses it to offer a printed bill. Callers that pass
 * nothing behave exactly as before, which is what the Tables and Orders
 * screens still want.
 */
function showPaymentMethodModal(orderId, { onPaid } = {}) {
  const old = document.getElementById("paymentMethodModal");
  if (old) old.remove();

  const overlay = document.createElement("div");
  overlay.id = "paymentMethodModal";
  overlay.style.cssText = `
    position:fixed;
    inset:0;
    background:rgba(0,0,0,.62);
    z-index:999999;
    display:flex;
    align-items:center;
    justify-content:center;
    padding:18px;
  `;

  overlay.innerHTML = `
    <div style="
      width:min(92vw,420px);
      background:#fff;
      border-radius:22px;
      padding:22px;
      box-shadow:0 20px 60px rgba(0,0,0,.22);
    ">
      <div style="font-size:24px;font-weight:800;margin-bottom:6px;">Select Payment Method</div>
      <div style="color:#666;font-size:14px;line-height:1.6;margin-bottom:18px;">
        Choose payment mode for this paid order.
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        ${PAYMENT_METHODS.map(method =>
          `<button class="pay-method-btn" data-method="${escapeHtml(method.key)}">${escapeHtml(method.label)}</button>`).join("")}
      </div>

      <button id="closePaymentMethodModal" style="
        margin-top:16px;
        width:100%;
        border:none;
        background:#f3f4f6;
        color:#111;
        border-radius:12px;
        padding:12px;
        font-weight:700;
        cursor:pointer;
      ">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.querySelectorAll(".pay-method-btn").forEach(btn => {
    btn.style.cssText = `
      border:none;
      background:#111827;
      color:#fff;
      border-radius:14px;
      padding:14px 10px;
      font-size:15px;
      font-weight:800;
      cursor:pointer;
    `;

    btn.addEventListener("click", () => guardedAction(btn, async () => {
      overlay.querySelectorAll(".pay-method-btn").forEach(methodBtn => methodBtn.disabled = true);
      btn.textContent = "Saving...";
      const method = btn.dataset.method || "cash";
      const ok = await updatePaymentStatus(orderId, "paid", method);
      if (ok) {
        // Closed before the callback runs: whatever it opens should not
        // appear behind this overlay.
        overlay.remove();
        await onPaid?.(method);
      } else {
        overlay.querySelectorAll(".pay-method-btn").forEach(methodBtn => methodBtn.disabled = false);
        btn.textContent = paymentMethodLabel(method);
      }
    }, { timeoutMs: 20000, errorMessage: false }));
  });

  document.getElementById("closePaymentMethodModal")?.addEventListener("click", () => {
    overlay.remove();
  });

  overlay.addEventListener("click", e => {
    if (e.target === overlay) overlay.remove();
  });
}

/* =========================================================
   SETTINGS
========================================================= */
async function loadSettings() {
  try {
    selectedRestaurantLogoFile = null;
    window.scan2plateSelectedRestaurantLogoFile = null;
    restaurantLogoMarkedForRemoval = false;
    if (restaurantLogoPreviewObjectUrl) {
      URL.revokeObjectURL(restaurantLogoPreviewObjectUrl);
      restaurantLogoPreviewObjectUrl = "";
    }
    if (restaurantLogoUploadEl) restaurantLogoUploadEl.value = "";
    const snap = await getDoc(doc(db, "restaurants", restaurantId, "settings", "general"));
    const restaurantSnap = await getDoc(doc(db, "restaurants", restaurantId));
    const restaurantRoot = restaurantSnap.exists() ? restaurantSnap.data() : {};
    const generalSettings = snap.exists() ? snap.data() : {};
    // Root fallback keeps legacy restaurants in Restaurant Mode and supports mode set by Super Admin.
    restaurantSettings = { ...restaurantRoot, ...generalSettings };
    // ...but NOT for businessType. The spread above lets settings/general win,
    // and Super Admin's "Save business type" writes the root document only, so
    // a type corrected in the console never reached this screen: Super Admin
    // showed Restaurant while the owner's dashboard hid tables and KOT and
    // offered Street Vendor plans, for the same business. The root document is
    // authoritative here because it is the one Super Admin edits, the one
    // login.js gates the panel choice on, and the one the server reads when it
    // decides whether a plan may be bought.
    restaurantSettings.businessType = resolveBusinessType(restaurantRoot, generalSettings, currentUser);
    devLog("Restaurant settings logo fields", logoDebugFields(restaurantSettings));

    if (restaurantFieldEl) restaurantFieldEl.value = restaurantSettings.restaurantName || "";
    if (businessModeFieldEl) businessModeFieldEl.value = restaurantSettings.businessMode === "vendor" ? "vendor" : "restaurant";
    if (orderModeFieldEl) orderModeFieldEl.value = restaurantSettings.orderMode || (restaurantSettings.businessMode === "vendor" ? "token" : "table");
    if (upiFieldEl) upiFieldEl.value = restaurantSettings.upiId || "";
    if (taxFieldEl) taxFieldEl.value = restaurantSettings.taxPercent ?? "";
    if (phoneFieldEl) phoneFieldEl.value = restaurantSettings.phone || "";
    if (addressFieldEl) addressFieldEl.value = restaurantSettings.address || "";
    if (logoFieldEl) logoFieldEl.value = restaurantSettings.logoUrl || "";
    if (restaurantHelpNumberFieldEl) restaurantHelpNumberFieldEl.value = restaurantSettings.restaurantHelpNumber || "";
    if (restaurantSignatureMessageFieldEl) restaurantSignatureMessageFieldEl.value = restaurantSettings.restaurantSignatureMessage || "";
    if (billFooterMessageFieldEl) billFooterMessageFieldEl.value = restaurantSettings.billFooterMessage || "";
    if (dailyOrderResetTimeFieldEl) dailyOrderResetTimeFieldEl.value = normalizeResetTime(restaurantSettings.dailyOrderResetTime || "04:00");
    if (showQrOnPaidBillsFieldEl) showQrOnPaidBillsFieldEl.checked = restaurantSettings.showQrOnPaidBills !== false;
    setLogoPreview(getRestaurantLogoUrl());
    if (kitchenWhatsAppFieldEl) kitchenWhatsAppFieldEl.value = restaurantSettings.kitchenWhatsApp || "";
    if (backendUrlFieldEl) backendUrlFieldEl.value = getBackendBaseUrl();
    if (gstFieldEl) gstFieldEl.value = restaurantSettings.gstNumber || "";
    if (restaurantLatFieldEl) restaurantLatFieldEl.value = restaurantSettings.restaurantLat ?? "";
    if (restaurantLngFieldEl) restaurantLngFieldEl.value = restaurantSettings.restaurantLng ?? "";
    if (allowedOrderRadiusFieldEl) allowedOrderRadiusFieldEl.value = restaurantSettings.allowedOrderRadiusMeters ?? 150;
    if (printModeFieldEl) printModeFieldEl.value = restaurantSettings.printMode === "kiosk" ? "kiosk" : "browser";
    if (autoClosePrintWindowFieldEl) autoClosePrintWindowFieldEl.checked = restaurantSettings.autoClosePrintWindow !== false;
    ensureTableCountControl();
    const tableCountField = document.getElementById("tableCountField");
    if (tableCountField) tableCountField.value = restaurantSettings.tableCount ?? 20;
    ensureLocationProtectionControl();
    const locationToggle = document.getElementById("locationProtectionEnabled");
    if (locationToggle) locationToggle.checked = restaurantSettings.locationProtectionEnabled === true || restaurantSettings.enableLocationProtection === true;
    ensureOnlineOrderSettingsUi();
    const setChecked = (id, value, fallback = false) => { const el = document.getElementById(id); if (el) el.checked = value === undefined ? fallback : value === true; };
    const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value ?? ""; };
    setChecked("preorderEnabledField", restaurantSettings.preorderEnabled, false);
    setValue("preorderAdvancePercentageField", restaurantSettings.preorderAdvancePercentage ?? restaurantSettings.minimumAdvancePercentage ?? 25);
    setValue("maxAdvanceBookingDaysField", restaurantSettings.maxAdvanceBookingDays ?? 7);
    setValue("minimumPreparationLeadTimeField", restaurantSettings.minimumPreparationLeadTime ?? 30);
    setValue("cancellationWindowMinutesField", restaurantSettings.cancellationWindowMinutes ?? 30);
    setChecked("allowFullPaymentField", restaurantSettings.allowFullPayment, true);
    setChecked("allowPayAtRestaurantField", restaurantSettings.allowPayAtRestaurant, false);
    setChecked("enableTableReservationField", restaurantSettings.enableTableReservation, true);
    setChecked("automaticAcceptanceField", restaurantSettings.automaticAcceptance, false);
    setChecked("deliveryEnabledField", restaurantSettings.deliveryEnabled, false);
    setValue("deliveryRadiusKmField", restaurantSettings.deliveryRadiusKm ?? restaurantSettings.deliveryRadius ?? 3);
    setValue("minimumOrderValueField", restaurantSettings.minimumOrderValue ?? 0);
    setValue("deliveryFeeField", restaurantSettings.deliveryFee ?? 0);
    setValue("freeDeliveryThresholdField", restaurantSettings.freeDeliveryThreshold ?? 0);
    setValue("estimatedDeliveryTimeField", restaurantSettings.estimatedDeliveryTime ?? 45);
    setValue("deliveryOperatingHoursField", restaurantSettings.deliveryOperatingHours ?? "");
    setChecked("onlinePaymentEnabledField", restaurantSettings.onlinePaymentEnabled, true);
    setChecked("cashOnDeliveryEnabledField", restaurantSettings.cashOnDeliveryEnabled, false);

    // Show only the settings this business type uses, add its own groups, and
    // load any values already stored for them. Runs before the extra fields
    // are populated so their inputs exist.
    const businessType = applyBusinessTypeUi(restaurantSettings.businessType || currentUser.businessType || "restaurant");
    // Plan limits load in the background. Until they arrive — and for any
    // business without a plan — every limit is unlimited, so nothing blocks.
    loadPlanLimits(restaurantId).catch(error => devLog("plan limits unavailable", error));
    typeSpecificSettingFields().forEach(({ field, kind }) => {
      const el = document.getElementById(`${field}Field`);
      if (!el) return;
      const stored = restaurantSettings[field];
      if (kind === "boolean") el.checked = stored === true;
      else el.value = stored ?? "";
    });
    devLog("business type applied", { businessType });
  } catch (err) {
    console.error("loadSettings error", err);
  }
  ensureBackendUrlControl();
  ensureOcrStatusControl();
  scheduleOcrStatusCheck();
}

// The OCR status panel costs two backend round-trips. It used to run on every
// page load and again on every settings save, even for the many owners who
// never open Settings. Now it runs at most once, the first time Settings is
// actually on screen; the "Test OCR Connection" button re-runs it on demand.
let ocrStatusChecked = false;
function scheduleOcrStatusCheck() {
  if (ocrStatusChecked) return;
  const settingsSection = document.getElementById("section-settings");
  if (!settingsSection) return;
  if (settingsSection.classList.contains("active")) {
    ocrStatusChecked = true;
    testOcrConnection();
    return;
  }
  const observer = new MutationObserver(() => {
    if (!settingsSection.classList.contains("active")) return;
    observer.disconnect();
    if (ocrStatusChecked) return;
    ocrStatusChecked = true;
    testOcrConnection();
  });
  observer.observe(settingsSection, { attributes: true, attributeFilter: ["class"] });
  registerCleanup(() => observer.disconnect());
}

async function saveSettings() {
  try {
    if (!restaurantId) throw new Error("restaurantId missing");
    setSaveSettingsProgress("Saving...", true);
    const restaurantLatRaw = restaurantLatFieldEl?.value.trim() || "";
    const restaurantLngRaw = restaurantLngFieldEl?.value.trim() || "";
    const radiusRaw = allowedOrderRadiusFieldEl?.value || "150";
    const restaurantLat = restaurantLatRaw === "" ? null : Number(restaurantLatRaw);
    const restaurantLng = restaurantLngRaw === "" ? null : Number(restaurantLngRaw);
    const allowedOrderRadiusMeters = Number(radiusRaw) > 0 ? Number(radiusRaw) : 150;
    let uploadedLogo = null;

    if (
      (restaurantLatRaw !== "" && !Number.isFinite(restaurantLat)) ||
      (restaurantLngRaw !== "" && !Number.isFinite(restaurantLng))
    ) {
      alert("Enter valid restaurant latitude and longitude.");
      return;
    }

    let logoFile = selectedRestaurantLogoFile || window.scan2plateSelectedRestaurantLogoFile || null;
    if (!logoFile && restaurantLogoUploadEl?.files?.[0]) {
      setSaveSettingsProgress("Compressing logo...", true);
      logoFile = await compressLogoFile(restaurantLogoUploadEl.files[0]);
      selectedRestaurantLogoFile = logoFile;
      window.scan2plateSelectedRestaurantLogoFile = logoFile;
      if (restaurantLogoPreviewObjectUrl) URL.revokeObjectURL(restaurantLogoPreviewObjectUrl);
      restaurantLogoPreviewObjectUrl = URL.createObjectURL(logoFile);
      setLogoPreview(restaurantLogoPreviewObjectUrl);
    }
    devLog("[Settings Save] start", {
      restaurantId,
      hasSelectedLogoFile: Boolean(logoFile),
      fileName: logoFile?.name || "",
      fileType: logoFile?.type || "",
      fileSize: logoFile?.size || 0
    });
    if (logoFile) {
      try {
        setSaveSettingsProgress("Uploading logo...", true);
        uploadedLogo = await uploadRestaurantLogo(logoFile);
      } catch (error) {
        console.error("[Settings Save] logo upload failed", error);
        alert("Logo upload failed: " + logoUploadErrorMessage(error));
        return;
      }
    }

    const logoUrlValue = logoFieldEl?.value.trim() || "";
    const existingUploadedLogo = restaurantSettings.restaurantLogoUrl || "";
    const existingLogoUrl = restaurantSettings.logoUrl || restaurantSettings.logo || "";
    const previousLogoUrl = configuredRestaurantLogoUrl();
    const finalUploadedLogoUrl = restaurantLogoMarkedForRemoval ? "" : (uploadedLogo?.url || existingUploadedLogo);
    const finalStoragePath = restaurantLogoMarkedForRemoval ? "" : (uploadedLogo?.path || restaurantSettings.restaurantLogoStoragePath || "");
    const finalLogoUrl = restaurantLogoMarkedForRemoval
      ? ""
      : (uploadedLogo?.url || logoUrlValue || existingLogoUrl || finalUploadedLogoUrl);
    let finalLogoDataUrl = "";
    if (!restaurantLogoMarkedForRemoval) {
      if (logoFile) {
        try {
          finalLogoDataUrl = await blobToDataUrl(logoFile);
        } catch (error) {
          devLog("Logo data URL conversion from upload failed", error);
        }
      }
      if (!finalLogoDataUrl && previousLogoUrl === finalLogoUrl) {
        finalLogoDataUrl = configuredLogoDataUrl();
      }
      if (!finalLogoDataUrl && finalLogoUrl) {
        try {
          finalLogoDataUrl = await imageUrlToDataUrl(finalLogoUrl, 3000);
        } catch (error) {
          devLog("Logo data URL conversion from URL failed", error);
        }
      }
    }

    const payload = {
      restaurantName: restaurantFieldEl?.value.trim() || "",
      businessMode: businessModeFieldEl?.value === "vendor" ? "vendor" : "restaurant",
      orderMode: ["table", "token", "hybrid"].includes(orderModeFieldEl?.value) ? orderModeFieldEl.value : "table",
      upiId: upiFieldEl?.value.trim() || "",
      taxPercent: Number(taxFieldEl?.value || 0),
      phone: phoneFieldEl?.value.trim() || "",
      address: addressFieldEl?.value.trim() || "",
      logoUrl: finalLogoUrl,
      logo: finalLogoUrl,
      logoDataUrl: finalLogoDataUrl,
      logoBase64: finalLogoDataUrl,
      uploadedLogoUrl: finalUploadedLogoUrl,
      restaurantLogoUrl: finalUploadedLogoUrl,
      restaurantLogoStoragePath: finalStoragePath,
      restaurantHelpNumber: restaurantHelpNumberFieldEl?.value.trim() || "",
      restaurantSignatureMessage: restaurantSignatureMessageFieldEl?.value.trim() || "",
      billFooterMessage: billFooterMessageFieldEl?.value.trim() || "",
      dailyOrderResetTime: normalizeResetTime(dailyOrderResetTimeFieldEl?.value || "04:00"),
      showQrOnPaidBills: showQrOnPaidBillsFieldEl?.checked !== false,
      // Settings groups that only some business types show (rooms, hostel,
      // mess, salon, products). Only fields actually rendered are written, so
      // a restaurant's save never introduces hostel keys.
      ...Object.fromEntries(typeSpecificSettingFields()
        .map(({ field, kind }) => {
          const el = document.getElementById(`${field}Field`);
          if (!el) return null;
          if (kind === "boolean") return [field, el.checked === true];
          if (kind === "number") return [field, el.value === "" ? null : Number(el.value)];
          return [field, el.value.trim()];
        })
        .filter(Boolean)),
      kitchenWhatsApp: kitchenWhatsAppFieldEl?.value.trim() || "",
      backendUrl: getBackendBaseUrl(),
      gstNumber: gstFieldEl?.value.trim() || "",
      restaurantLat,
      restaurantLng,
      allowedOrderRadiusMeters,
      printMode: printModeFieldEl?.value === "kiosk" ? "kiosk" : "browser",
      autoClosePrintWindow: autoClosePrintWindowFieldEl?.checked !== false,
      locationProtectionEnabled: document.getElementById("locationProtectionEnabled")?.checked === true,
      tableCount: Math.max(1, Number(document.getElementById("tableCountField")?.value || restaurantSettings.tableCount || 20)),
      preorderEnabled: document.getElementById("preorderEnabledField")?.checked === true,
      preOrderEnabled: document.getElementById("preorderEnabledField")?.checked === true,
      minimumAdvancePercentage: Math.min(100, Math.max(0, Number(document.getElementById("preorderAdvancePercentageField")?.value || 25))),
      preorderAdvancePercentage: Math.min(100, Math.max(0, Number(document.getElementById("preorderAdvancePercentageField")?.value || 25))),
      allowFullPayment: document.getElementById("allowFullPaymentField")?.checked !== false,
      allowPayAtRestaurant: document.getElementById("allowPayAtRestaurantField")?.checked === true,
      maxAdvanceBookingDays: Math.max(0, Number(document.getElementById("maxAdvanceBookingDaysField")?.value || 7)),
      minimumPreparationLeadTime: Math.max(0, Number(document.getElementById("minimumPreparationLeadTimeField")?.value || 30)),
      enableTableReservation: document.getElementById("enableTableReservationField")?.checked !== false,
      automaticAcceptance: document.getElementById("automaticAcceptanceField")?.checked === true,
      cancellationWindowMinutes: Math.max(0, Number(document.getElementById("cancellationWindowMinutesField")?.value || 30)),
      deliveryEnabled: document.getElementById("deliveryEnabledField")?.checked === true,
      enableDelivery: document.getElementById("deliveryEnabledField")?.checked === true,
      deliveryRadiusKm: Math.max(0, Number(document.getElementById("deliveryRadiusKmField")?.value || 3)),
      minimumOrderValue: Math.max(0, Number(document.getElementById("minimumOrderValueField")?.value || 0)),
      deliveryFee: Math.max(0, Number(document.getElementById("deliveryFeeField")?.value || 0)),
      freeDeliveryThreshold: Math.max(0, Number(document.getElementById("freeDeliveryThresholdField")?.value || 0)),
      estimatedDeliveryTime: Math.max(0, Number(document.getElementById("estimatedDeliveryTimeField")?.value || 45)),
      onlinePaymentEnabled: document.getElementById("onlinePaymentEnabledField")?.checked !== false,
      cashOnDeliveryEnabled: document.getElementById("cashOnDeliveryEnabledField")?.checked === true,
      deliveryOperatingHours: document.getElementById("deliveryOperatingHoursField")?.value.trim() || "",
      updatedAt: serverTimestamp()
    };

    devLog("[Settings Save] saving Firestore settings", { restaurantId, logoUrl: payload.logoUrl || "", restaurantLogoUrl: payload.restaurantLogoUrl || "" });
    setSaveSettingsProgress("Saving settings...", true);
    await withTimeout(
      Promise.all([
        setDoc(doc(db, "restaurants", restaurantId, "settings", "general"), payload, { merge: true }),
        setDoc(doc(db, "restaurants", restaurantId), {
          businessMode: payload.businessMode,
          orderMode: payload.orderMode,
          tableCount: payload.tableCount,
          preorderEnabled: payload.preorderEnabled,
          preOrderEnabled: payload.preOrderEnabled,
          deliveryEnabled: payload.deliveryEnabled,
          enableDelivery: payload.enableDelivery,
          minimumAdvancePercentage: payload.minimumAdvancePercentage,
          preorderAdvancePercentage: payload.preorderAdvancePercentage,
          deliveryRadiusKm: payload.deliveryRadiusKm,
          minimumOrderValue: payload.minimumOrderValue,
          deliveryFee: payload.deliveryFee,
          freeDeliveryThreshold: payload.freeDeliveryThreshold,
          estimatedDeliveryTime: payload.estimatedDeliveryTime,
          onlinePaymentEnabled: payload.onlinePaymentEnabled,
          cashOnDeliveryEnabled: payload.cashOnDeliveryEnabled,
          dailyOrderResetTime: payload.dailyOrderResetTime,
          restaurantLogoUrl: payload.restaurantLogoUrl,
          uploadedLogoUrl: payload.uploadedLogoUrl,
          logoDataUrl: payload.logoDataUrl,
          logoBase64: payload.logoBase64,
          restaurantLogoStoragePath: payload.restaurantLogoStoragePath,
          logoUrl: payload.logoUrl,
          logo: payload.logo,
          updatedAt: serverTimestamp()
        }, { merge: true })
      ]),
      15000,
      "Settings save timed out. Please check your network and try again.",
      "settings-save-timeout"
    );
    devLog("[Settings Save] settings save success", { restaurantId });
    restaurantSettings = { ...restaurantSettings, ...payload };
    if (restaurantLogoMarkedForRemoval || previousLogoUrl !== configuredRestaurantLogoUrl()) clearCachedRestaurantLogo();
    if (restaurantLogoUploadEl) restaurantLogoUploadEl.value = "";
    selectedRestaurantLogoFile = null;
    window.scan2plateSelectedRestaurantLogoFile = null;
    restaurantLogoMarkedForRemoval = false;
    if (logoFieldEl) logoFieldEl.value = payload.logoUrl || "";
    await loadSettings();
    document.querySelectorAll(".app-logo").forEach(img => {
      img.onerror = () => { img.onerror = null; img.src = "./logo.PNG"; };
      img.src = payload.logoUrl || "./logo.PNG";
      img.style.display = "";
    });
    alert("Settings saved successfully.");
  } catch (err) {
    devError("saveSettings failed", { detail: detailedErrorMessage(err), error: err });
    alert("Could not save settings. Please check your connection and try again.");
  } finally {
    setSaveSettingsProgress("Save Settings", false);
  }
}

function ensureLocationProtectionControl() {
  if (document.getElementById("locationProtectionEnabled") || !allowedOrderRadiusFieldEl) return;
  const wrap = document.createElement("div"); wrap.className = "form-group";
  wrap.innerHTML = `<label class="form-label" style="display:flex;align-items:center;gap:9px;"><input id="locationProtectionEnabled" type="checkbox" /> Enable Location Protection</label><div style="font-size:11px;color:#6b7280;margin-top:5px;">When disabled, customers can order without GPS or radius checks.</div>`;
  allowedOrderRadiusFieldEl.closest(".form-group")?.insertAdjacentElement("afterend", wrap);
}

function ensureTableCountControl() {
  if (document.getElementById("tableCountField") || !allowedOrderRadiusFieldEl) return;
  const wrap = document.createElement("div"); wrap.className = "form-group";
  wrap.innerHTML = `<label class="form-label">Table Count</label><input id="tableCountField" class="form-input" type="number" min="1" step="1" /><div style="font-size:11px;color:#6b7280;margin-top:5px;">Use Tables → Add More Tables to safely create additional QR-enabled tables.</div>`;
  allowedOrderRadiusFieldEl.closest(".form-group")?.insertAdjacentElement("afterend", wrap);
}

function useAdminCurrentLocation() {
  if (!navigator.geolocation) {
    alert("Geolocation is not supported by this browser.");
    return;
  }

  if (useCurrentLocationBtn) useCurrentLocationBtn.disabled = true;

  navigator.geolocation.getCurrentPosition(
    position => {
      const { latitude, longitude } = position.coords || {};
      if (restaurantLatFieldEl) restaurantLatFieldEl.value = Number(latitude).toFixed(7);
      if (restaurantLngFieldEl) restaurantLngFieldEl.value = Number(longitude).toFixed(7);
      if (allowedOrderRadiusFieldEl && !allowedOrderRadiusFieldEl.value) {
        allowedOrderRadiusFieldEl.value = 150;
      }
      if (useCurrentLocationBtn) useCurrentLocationBtn.disabled = false;
    },
    error => {
      console.error("Admin geolocation error", error);
      alert("Unable to get current location. Please allow location permission and try again.");
      if (useCurrentLocationBtn) useCurrentLocationBtn.disabled = false;
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
  );
}

/* =========================================================
   MENU DATA
========================================================= */
/* ---------------------------------------------------------
   MENU — one live listener instead of a full re-read

   Editing a single item used to re-download the entire menu
   collection with getDocs() and rebuild every card. The menu is
   now a single onSnapshot: Firestore applies a local write
   immediately (before the server acknowledges it), so saving an
   item updates its card in the same frame, with zero extra
   reads, and a change made on another device shows up here on
   its own.
--------------------------------------------------------- */
let menuUnsubscribe = null;
let menuFirstLoad = null;

function applyMenuDocs(docs) {
  const items = docs
    .map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => {
      const catCmp = normalizeCategory(a.category).localeCompare(normalizeCategory(b.category));
      if (catCmp !== 0) return catCmp;
      return Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
    });

  allMenuItems = items;
  manualMenuItems = items.filter(item => item.available !== false);

  renderMenuCategoryHelpers();
  renderMenuSortSelectors();
  renderMenuManagement();
  renderManualMenuPicker();
}

// Resolves on the first snapshot so startup can await the menu exactly once;
// every later update arrives through the same listener.
function loadMenuData() {
  if (menuFirstLoad) return menuFirstLoad;
  menuFirstLoad = new Promise(resolve => {
    let settled = false;
    const settle = () => { if (!settled) { settled = true; resolve(); } };
    menuUnsubscribe = registerCleanup(onSnapshot(
      collection(db, "restaurants", restaurantId, "menu"),
      snap => {
        try {
          applyMenuDocs(snap.docs);
        } catch (error) {
          devError("menu render failed", error);
        }
        settle();
      },
      error => {
        devError("menu listener error", { code: error?.code, message: error?.message, restaurantId });
        settle();
      }
    ));
  });
  return menuFirstLoad;
}

/* =========================================================
   MENU HELPERS
========================================================= */
function renderMenuCategoryHelpers() {
  const categories = getUniqueCategories(allMenuItems);
  const typedRaw = String(itemCategoryEl?.value || "").trim();
  const typed = normalizeCategory(typedRaw);
  const hasTyped = Boolean(typedRaw);
  const exists = categories.includes(typed);

  if (itemCategorySuggestionsEl) {
    itemCategorySuggestionsEl.innerHTML = categories
      .map(c => `<option value="${escapeHtml(c)}"></option>`)
      .join("");
  }

  if (itemCategoryQuickPickEl) {
    const filtered = categories.filter(c => !hasTyped || c.toLowerCase().includes(typed.toLowerCase()));

    const quickButtons = filtered.slice(0, 10).map(c => `
      <button type="button" class="tab-pill ${c === typed ? "active" : ""}" data-category-pick="${escapeHtml(c)}">
        ${escapeHtml(c)}
      </button>
    `);

    if (hasTyped && !exists) {
      quickButtons.unshift(`
        <button type="button" class="tab-pill active" data-category-pick="${escapeHtml(typed)}">
          Add "${escapeHtml(typed)}"
        </button>
      `);
    }

    itemCategoryQuickPickEl.innerHTML = quickButtons.join("");

    itemCategoryQuickPickEl.querySelectorAll("[data-category-pick]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (itemCategoryEl) itemCategoryEl.value = btn.dataset.categoryPick || "";
        renderMenuCategoryHelpers();
        renderMenuSortSelectors();
      });
    });
  }

  if (itemCategoryStatusEl) {
    if (!hasTyped) itemCategoryStatusEl.textContent = "Choose existing category or type new one.";
    else if (exists) itemCategoryStatusEl.textContent = `Using existing category: ${typed}`;
    else itemCategoryStatusEl.textContent = `New category will be created: ${typed}`;
  }
}

function getCategoryOrderMap() {
  return getUniqueCategories(allMenuItems).map((name, index) => ({
    name,
    position: index + 1
  }));
}

function getItemsInCategory(category) {
  return allMenuItems
    .filter(item => normalizeCategory(item.category) === normalizeCategory(category))
    .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
}

function validMenuVariants(item = {}) {
  return item.hasVariants === true && Array.isArray(item.variants)
    ? item.variants
        .map(variant => ({ name: String(variant.name || "").trim(), price: Number(variant.price || 0) }))
        .filter(variant => variant.name && variant.price > 0)
    : [];
}

function menuDisplayPrice(item = {}) {
  const variants = validMenuVariants(item);
  if (variants.length) return Math.min(...variants.map(variant => variant.price));
  return Number(item.basePrice || item.price || 0);
}

function hasMenuVariants(item = {}) {
  return validMenuVariants(item).length > 0;
}

function itemDisplayName(item = {}) {
  const baseName = String(item.name || item.itemName || "Item").trim() || "Item";
  const variantName = String(item.variantName || "").trim();
  return variantName && !baseName.toLowerCase().endsWith(` ${variantName.toLowerCase()}`)
    ? `${baseName} ${variantName}`
    : baseName;
}

function menuPriceLabel(item = {}) {
  const variants = validMenuVariants(item);
  if (!variants.length) return money(item.price || 0);
  return `Starting ${money(menuDisplayPrice(item))}<br><small>${variants.map(variant => `${escapeHtml(variant.name)} ${money(variant.price)}`).join(" · ")}</small>`;
}

function foodTypeBadge(item = {}) {
  const type = normalizedFoodType(item.foodType || (item.isNonVeg ? "nonveg" : item.isEgg ? "egg" : item.isVeg === false ? "other" : "veg"));
  return `<span class="food-type-badge ${type}" style="display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:800;text-transform:uppercase;color:${type === "nonveg" ? "#dc2626" : type === "egg" ? "#d97706" : type === "veg" ? "#16a34a" : "#64748b"};"><span class="food-type-icon ${type}" style="display:inline-grid;place-items:center;width:13px;height:13px;border:1.5px solid currentColor;border-radius:2px;"><span style="width:6px;height:6px;border-radius:50%;background:currentColor;display:block;"></span></span>${escapeHtml(foodTypeLabel(type))}</span>`;
}

function priceFilterMatches(price, filterValue) {
  if (filterValue === "under50") return price < 50;
  if (filterValue === "50-100") return price >= 50 && price <= 100;
  if (filterValue === "100-200") return price >= 100 && price <= 200;
  if (filterValue === "200-500") return price >= 200 && price <= 500;
  if (filterValue === "above500") return price > 500;
  return true;
}

function setVariantFieldsEnabled(enabled) {
  if (itemVariantPriceFieldsEl) itemVariantPriceFieldsEl.style.display = enabled ? "" : "none";
  if (itemPriceEl) {
    itemPriceEl.disabled = enabled;
    itemPriceEl.closest(".form-group")?.querySelector(".form-label")?.classList.toggle("muted", enabled);
  }
}

function cartKeyForItem(item = {}) {
  return `${item.menuItemId || item.id || ""}::${String(item.variantName || "")}`;
}

function makeOrderItemFromMenu(item = {}, variant = null) {
  const variantName = variant?.name || "";
  const price = Number(variant ? variant.price : item.price || 0);
  return {
    id: item.id,
    menuItemId: item.id,
    itemId: item.id,
    itemLineId: manualItemLineId(),
    name: item.name || "",
    itemName: item.itemName || item.name || "",
    price,
    unitPrice: price,
    qty: 1,
    variantName,
    variantPrice: variantName ? price : null,
    hasVariants: Boolean(variantName),
    addedAt: nowIso(),
    kotPrinted: false,
    kotPrintedAt: null
  };
}

function renderMenuSortSelectors() {
  const typedCategory = normalizeCategory(itemCategoryEl?.value || "");
  const categoryOrder = getCategoryOrderMap();

  if (itemCategorySortEl) {
    itemCategorySortEl.innerHTML = categoryOrder.length
      ? categoryOrder.map(e => `<option value="${e.position}">${e.position}. ${escapeHtml(e.name)}</option>`).join("")
      : `<option value="1">1. First Category</option>`;
  }

  const itemsInCategory = getItemsInCategory(typedCategory);
  const nextItemPosition = itemsInCategory.length + 1;

  if (itemInCategorySortEl) {
    itemInCategorySortEl.innerHTML =
      itemsInCategory
        .map((item, i) => `<option value="${i + 1}">${i + 1}. ${escapeHtml(item.name || "Item")}</option>`)
        .join("") +
      `<option value="${nextItemPosition}" selected>${nextItemPosition}. Add at end</option>`;
  }

  if (itemSortOrderEl) {
    itemSortOrderEl.value = itemInCategorySortEl?.value || String(nextItemPosition);
  }
}

function clearMenuForm() {
  resetMenuImageState();
  if (itemNameEl) itemNameEl.value = "";
  if (itemCategoryEl) itemCategoryEl.value = "";
  if (itemPriceEl) itemPriceEl.value = "";
  if (itemHasVariantsEl) itemHasVariantsEl.checked = false;
  if (itemHalfPriceEl) itemHalfPriceEl.value = "";
  if (itemFullPriceEl) itemFullPriceEl.value = "";
  setVariantFieldsEnabled(false);
  if (itemAvailableEl) itemAvailableEl.value = "true";
  if (itemFoodTypeEl) itemFoodTypeEl.value = "veg";
  if (itemImageEl) itemImageEl.value = "";
  if (itemSortOrderEl) itemSortOrderEl.value = "";
  if (itemDescriptionEl) itemDescriptionEl.value = "";
  renderInventoryUsageRows([]);
  if (menuDocIdEl) menuDocIdEl.value = "";
  deleteMenuBtn?.classList.add("hidden");
  renderMenuCategoryHelpers();
  renderMenuSortSelectors();
}

/* =========================================================
   MENU ITEM IMAGE

   Upload or generate a picture for the item being added/edited.

   - The provider API key lives only in backend env. The browser
     calls our own backend, never the image provider.
   - Generation returns the image for PREVIEW ONLY. Nothing is
     written to Storage until "Use This Image", so Regenerate and
     Cancel cannot leave orphaned files behind.
   - Large images are downscaled and re-encoded before upload.
   - Only imageUrl / image / imageStoragePath are ever written to
     the menu document; no existing field is touched.
========================================================= */
const MENU_IMAGE_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
let menuImageState = { imageUrl: "", imageStoragePath: "", pendingDataUrl: "" };

function menuImageEl(id) { return document.getElementById(id); }

function setMenuImageStatus(message = "", tone = "muted") {
  const el = menuImageEl("menuImageStatus");
  if (!el) return;
  const colors = { muted: "var(--text-3)", error: "#b43731", success: "#18794e", busy: "var(--text-3)" };
  el.style.color = colors[tone] || colors.muted;
  el.textContent = message;
}

function renderMenuImageState() {
  const wrap = menuImageEl("menuImagePreviewWrap");
  const img = menuImageEl("menuImagePreview");
  const caption = menuImageEl("menuImageCaption");
  const reviewing = Boolean(menuImageState.pendingDataUrl);
  const src = menuImageState.pendingDataUrl || menuImageState.imageUrl || itemImageEl?.value.trim() || "";

  if (wrap) wrap.style.display = src ? "block" : "none";
  if (img && src && img.src !== src) img.src = src;
  if (caption) caption.textContent = reviewing ? "Preview — not saved yet." : (src ? "Current image" : "");

  menuImageEl("menuImageActions")?.classList.toggle("hidden", reviewing);
  menuImageEl("menuImageReviewActions")?.classList.toggle("hidden", !reviewing);
  menuImageEl("menuImageRemoveBtn")?.classList.toggle("hidden", reviewing || !src);
  const uploadBtn = menuImageEl("menuImageUploadBtn");
  if (uploadBtn) uploadBtn.innerHTML = src && !reviewing ? `<i class="fas fa-image"></i> Change Image` : `<i class="fas fa-upload"></i> Upload Image`;
  const generateBtn = menuImageEl("menuImageGenerateBtn");
  if (generateBtn) generateBtn.innerHTML = src && !reviewing ? "✨ Generate New AI Image" : "✨ Generate AI Image";
}

function resetMenuImageState({ imageUrl = "", imageStoragePath = "" } = {}) {
  menuImageState = { imageUrl, imageStoragePath, pendingDataUrl: "" };
  const input = menuImageEl("menuImageFileInput");
  if (input) input.value = "";
  setMenuImageStatus("");
  renderMenuImageState();
}

// Downscales to a menu-sized picture and re-encodes as JPEG, stepping the
// quality down until it is comfortably small enough to serve on a phone.
async function compressMenuImage(source, fileName = "menu-item") {
  const image = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not read this image."));
    el.crossOrigin = "anonymous";
    el.src = source;
  });
  const maxSide = 900;
  const width0 = image.naturalWidth || image.width;
  const height0 = image.naturalHeight || image.height;
  const scale = Math.min(1, maxSide / Math.max(1, width0), maxSide / Math.max(1, height0));
  const width = Math.max(1, Math.round(width0 * scale));
  const height = Math.max(1, Math.round(height0 * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);

  const targetBytes = 280 * 1024;
  let blob = null;
  for (const quality of [0.86, 0.78, 0.7, 0.6, 0.5]) {
    blob = await canvasToBlob(canvas, "image/jpeg", quality);
    if (blob && blob.size <= targetBytes) break;
  }
  if (!blob) throw new Error("Could not process this image.");
  const base = String(fileName).replace(/\.[^.]+$/, "") || "menu-item";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
}

async function uploadMenuImageFile(file) {
  const form = new FormData();
  form.append("image", file, file.name || `menu-item-${Date.now()}.jpg`);
  const response = await withTimeout(
    fetch(`${purchaseBackendUrl()}/api/restaurants/${encodeURIComponent(restaurantId)}/menu-image`, {
      method: "POST",
      headers: await purchaseAuthHeaders(),
      body: form
    }),
    45000,
    "Image upload timed out. Please try again."
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw new Error(result.error || "Could not save the image.");
  if (!result.imageUrl) throw new Error("Upload did not return an image URL.");
  return { imageUrl: result.imageUrl, imageStoragePath: result.imageStoragePath || "" };
}

async function applyMenuImageSource(source, fileName, busyMessage) {
  setMenuImageStatus(busyMessage, "busy");
  try {
    const file = await compressMenuImage(source, fileName);
    const stored = await uploadMenuImageFile(file);
    menuImageState = { ...stored, pendingDataUrl: "" };
    if (itemImageEl) itemImageEl.value = stored.imageUrl;
    setMenuImageStatus("Image saved. Remember to save the item.", "success");
    renderMenuImageState();
    return true;
  } catch (error) {
    devError("menu image save failed", error);
    setMenuImageStatus(error?.message || "Could not save the image. Please try again.", "error");
    renderMenuImageState();
    return false;
  }
}

async function handleMenuImageFile(file) {
  if (!file) return;
  if (!MENU_IMAGE_TYPES.includes(String(file.type || "").toLowerCase())) {
    return setMenuImageStatus("Use a JPG, PNG or WEBP image.", "error");
  }
  const reader = new FileReader();
  const dataUrl = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read this file."));
    reader.readAsDataURL(file);
  }).catch(error => { devError("menu image read failed", error); return ""; });
  if (!dataUrl) return setMenuImageStatus("Could not read this file.", "error");
  await applyMenuImageSource(dataUrl, file.name, "Optimising and uploading…");
}

// Runs as an ordinary async request: the rest of the dashboard keeps rendering
// and its listeners keep updating while the image is being generated.
async function generateMenuImage() {
  const itemName = itemNameEl?.value.trim() || "";
  if (!itemName) return setMenuImageStatus("Enter the item name first.", "error");
  setMenuImageStatus("Generating image…", "busy");
  menuImageEl("menuImageGenerateBtn")?.setAttribute("disabled", "true");
  try {
    const response = await withTimeout(
      fetch(`${purchaseBackendUrl()}/api/restaurants/${encodeURIComponent(restaurantId)}/menu-image/generate`, {
        method: "POST",
        headers: { ...(await purchaseAuthHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({
          itemName,
          category: itemCategoryEl?.value.trim() || "",
          description: itemDescriptionEl?.value.trim() || ""
        })
      }),
      90000,
      "Image generation timed out. Please try again."
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false || !result.dataUrl) throw new Error(result.error || "Unable to generate image. Please try again.");
    menuImageState.pendingDataUrl = result.dataUrl;
    setMenuImageStatus("Preview ready. Use this image, regenerate, or cancel.", "success");
    renderMenuImageState();
  } catch (error) {
    devError("menu image generation failed", error);
    setMenuImageStatus("Unable to generate image. Please try again, or upload an image instead.", "error");
    renderMenuImageState();
  } finally {
    menuImageEl("menuImageGenerateBtn")?.removeAttribute("disabled");
  }
}

function bindMenuImageControls() {
  const fileInput = menuImageEl("menuImageFileInput");
  menuImageEl("menuImageUploadBtn")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", event => handleMenuImageFile(event.target.files?.[0]));
  menuImageEl("menuImageGenerateBtn")?.addEventListener("click", generateMenuImage);
  menuImageEl("menuImageRegenerateBtn")?.addEventListener("click", () => {
    menuImageState.pendingDataUrl = "";
    renderMenuImageState();
    generateMenuImage();
  });
  menuImageEl("menuImageCancelBtn")?.addEventListener("click", () => {
    menuImageState.pendingDataUrl = "";
    setMenuImageStatus("");
    renderMenuImageState();
  });
  menuImageEl("menuImageUseBtn")?.addEventListener("click", async () => {
    const pending = menuImageState.pendingDataUrl;
    if (!pending) return;
    menuImageState.pendingDataUrl = "";
    const saved = await applyMenuImageSource(pending, `${itemNameEl?.value.trim() || "menu-item"}`, "Saving image…");
    if (!saved) { menuImageState.pendingDataUrl = pending; renderMenuImageState(); }
  });
  menuImageEl("menuImageRemoveBtn")?.addEventListener("click", () => {
    // Clears the item's image. The stored file is left in place so any other
    // item or older bill still referencing it keeps working.
    menuImageState = { imageUrl: "", imageStoragePath: "", pendingDataUrl: "" };
    if (itemImageEl) itemImageEl.value = "";
    setMenuImageStatus("Image removed. Remember to save the item.", "muted");
    renderMenuImageState();
  });
  itemImageEl?.addEventListener("input", () => {
    menuImageState.imageUrl = itemImageEl.value.trim();
    menuImageState.imageStoragePath = "";
    renderMenuImageState();
  });
  renderMenuImageState();
}

async function saveMenuItem() {
  try {
    const name = itemNameEl?.value.trim() || "";
    const category = normalizeCategory(itemCategoryEl?.value);
    const hasVariants = itemHasVariantsEl?.checked === true;
    const halfPrice = Number(itemHalfPriceEl?.value || 0);
    const fullPrice = Number(itemFullPriceEl?.value || 0);
    const price = hasVariants ? fullPrice : Number(itemPriceEl?.value || 0);
    const available = itemAvailableEl?.value === "true";
    const foodType = normalizedFoodType(itemFoodTypeEl?.value || "veg");
    const imageUrl = menuImageState.imageUrl || itemImageEl?.value.trim() || "";
    const sortOrder = Number(itemInCategorySortEl?.value || itemSortOrderEl?.value || 0);
    const description = itemDescriptionEl?.value.trim() || "";
    const customDocId = menuDocIdEl?.value.trim() || "";
    const inventoryUsage = getInventoryUsageFromForm();

    if (!name) return alert("Enter item name.");
    if (!category) return alert("Enter category.");
    if (!customDocId) {
      // Only a NEW item counts against the plan; editing one never does.
      const gate = checkLimit("maxMenuItems", allMenuItems.length);
      if (!gate.allowed) return alert(gate.message);
    }
    if (hasVariants && (!halfPrice || !fullPrice || halfPrice <= 0 || fullPrice <= 0)) return alert("Please enter both Half and Full prices.");
    if (!price || price <= 0) return alert("Enter valid price.");

    const flags = foodTypeFlags(foodType);
    const payload = {
      restaurantId,
      name,
      category,
      price,
      basePrice: price,
      foodType: flags.foodType,
      isVeg: flags.isVeg,
      isNonVeg: flags.isNonVeg,
      isEgg: flags.isEgg,
      hasVariants,
      variants: hasVariants ? [
        { name: "Half", price: halfPrice },
        { name: "Full", price: fullPrice }
      ] : [],
      available,
      imageUrl,
      image: imageUrl,
      // Recorded so the stored file can be traced back to its item. Existing
      // items that never had an image simply store empty strings.
      imageStoragePath: menuImageState.imageStoragePath || "",
      sortOrder,
      description,
      inventoryUsage,
      updatedAt: serverTimestamp()
    };

    if (customDocId) {
      await setDoc(doc(db, "restaurants", restaurantId, "menu", customDocId), {
        ...payload,
        createdAt: serverTimestamp()
      }, { merge: true });
    } else {
      await addDoc(collection(db, "restaurants", restaurantId, "menu"), {
        ...payload,
        createdAt: serverTimestamp()
      });
    }

    // The menu listener re-renders just this item's card on its own.
    showAdminToast("Menu item saved.", "success");
    clearMenuForm();
  } catch (err) {
    devError("saveMenuItem error", err);
    showAdminToast("Could not save this menu item. Please try again.", "danger");
  }
}

async function deleteMenuItem() {
  try {
    const docId = menuDocIdEl?.value.trim() || "";
    if (!docId) return alert("Select a menu item first.");
    if (!confirm("Are you sure you want to delete this menu item?")) return;

    await deleteDoc(doc(db, "restaurants", restaurantId, "menu", docId));

    showAdminToast("Menu item deleted.", "success");
    clearMenuForm();
  } catch (err) {
    devError("deleteMenuItem error", err);
    showAdminToast("Could not delete this menu item. Please try again.", "danger");
  }
}

function renderMenuManagement() {
  const categories = getUniqueCategories(allMenuItems);

  if (selectedMenuCategory !== "all" && !categories.includes(selectedMenuCategory)) {
    selectedMenuCategory = "all";
  }

  renderCategoryChips(menuCategoryTabsEl, categories, selectedMenuCategory, category => {
    selectedMenuCategory = category;
    renderMenuManagement();
  });

  const search = String(menuSearchEl?.value || "").trim().toLowerCase();
  const foodFilter = menuFoodTypeFilterEl?.value || "all";
  const priceFilter = menuPriceFilterEl?.value || "all";
  const minRaw = String(menuMinPriceFilterEl?.value || "").trim();
  const maxRaw = String(menuMaxPriceFilterEl?.value || "").trim();
  const minPrice = minRaw === "" ? null : Number(minRaw);
  const maxPrice = maxRaw === "" ? null : Number(maxRaw);
  const sortMode = menuSortFilterEl?.value || "default";

  const filteredItems = allMenuItems.filter(item => {
    const categoryOk = selectedMenuCategory === "all" || normalizeCategory(item.category) === selectedMenuCategory;
    const itemFoodType = normalizedFoodType(item.foodType || (item.isNonVeg ? "nonveg" : item.isEgg ? "egg" : item.isVeg === false ? "other" : "veg"));
    const foodOk = foodFilter === "all" || itemFoodType === foodFilter;
    const displayPrice = menuDisplayPrice(item);
    const priceOk = priceFilterMatches(displayPrice, priceFilter) &&
      (minPrice === null || displayPrice >= minPrice) &&
      (maxPrice === null || displayPrice <= maxPrice);
    const text = `${item.name || ""} ${item.category || ""} ${item.description || ""} ${(item.tags || []).join(" ")}`.toLowerCase();
    return categoryOk && foodOk && priceOk && (!search || text.includes(search));
  }).sort((a, b) => {
    if (sortMode === "price-asc") return menuDisplayPrice(a) - menuDisplayPrice(b);
    if (sortMode === "price-desc") return menuDisplayPrice(b) - menuDisplayPrice(a);
    if (sortMode === "name-asc") return String(a.name || "").localeCompare(String(b.name || ""));
    if (sortMode === "category") return normalizeCategory(a.category).localeCompare(normalizeCategory(b.category)) || String(a.name || "").localeCompare(String(b.name || ""));
    return 0;
  });

  if (!menuListEl) return;

  if (!filteredItems.length) {
    setHtmlIfChanged(menuListEl, `
      <div class="empty-state">
        <i class="fas fa-utensils"></i>
        <h4>${search ? "No matching menu items found." : "No menu items found"}</h4>
        <p>${search ? "Clear search or change category filter." : "Add menu items or change filter"}</p>
      </div>
    `);
    bindMenuListActions();
    return;
  }

  setHtmlIfChanged(menuListEl, filteredItems.map(item => `
    <div class="menu-item-card edit-menu-btn" data-id="${item.id}">
      <img
        class="menu-item-img"
        loading="lazy"
        decoding="async"
        src="${escapeHtml(item.imageUrl || item.image || "./assets/menu-placeholder.svg")}"
        alt="${escapeHtml(item.name || "Item")}"
        onerror="this.src='./assets/menu-placeholder.svg'"
      />
      <div class="menu-item-info">
        <div class="menu-item-name">${escapeHtml(item.name || "")}</div>
        <div class="menu-item-category">${escapeHtml(normalizeCategory(item.category))}</div>
        <div style="margin-bottom:8px;">${foodTypeBadge(item)}</div>
        <div class="menu-item-footer">
          <div class="menu-item-price">${menuPriceLabel(item)}</div>
          <span class="menu-item-badge ${item.available === false ? "unavailable" : "available"}">
            ${item.available === false ? "Off" : "On"}
          </span>
        </div>
      </div>
    </div>
  `).join(""));

  bindMenuListActions();
}

// Bound once on the container; the card to edit is read from the live
// in-memory menu, so clicking a card costs no Firestore read and cannot
// accumulate duplicate listeners across re-renders.
function bindMenuListActions() {
  if (!menuListEl || menuListEl.dataset.s2pActionsBound === "true") return;
  menuListEl.dataset.s2pActionsBound = "true";
  menuListEl.addEventListener("click", event => {
      const card = event.target.closest(".edit-menu-btn");
      if (!card) return;
      const id = card.dataset.id;
      if (!id) return;

      const item = allMenuItems.find(menuItem => menuItem.id === id);
      if (!item) return;

      if (itemNameEl) itemNameEl.value = item.name || "";
      if (itemCategoryEl) itemCategoryEl.value = item.category || "";
      const variants = validMenuVariants(item);
      const half = variants.find(variant => variant.name.toLowerCase() === "half");
      const full = variants.find(variant => variant.name.toLowerCase() === "full");
      if (itemPriceEl) itemPriceEl.value = item.price || "";
      if (itemHasVariantsEl) itemHasVariantsEl.checked = variants.length > 0;
      if (itemHalfPriceEl) itemHalfPriceEl.value = half?.price || "";
      if (itemFullPriceEl) itemFullPriceEl.value = full?.price || item.price || "";
      setVariantFieldsEnabled(variants.length > 0);
      if (itemAvailableEl) itemAvailableEl.value = String(item.available !== false);
      if (itemFoodTypeEl) itemFoodTypeEl.value = normalizedFoodType(item.foodType || (item.isNonVeg ? "nonveg" : item.isEgg ? "egg" : "veg"));
      if (itemImageEl) itemImageEl.value = item.imageUrl || item.image || "";
      resetMenuImageState({ imageUrl: item.imageUrl || item.image || "", imageStoragePath: item.imageStoragePath || "" });
      if (itemSortOrderEl) itemSortOrderEl.value = item.sortOrder || "";
      renderMenuSortSelectors();
      // The position dropdown only lists positions 1..n for the category. An
      // item whose stored sortOrder is outside that range (a gap, or a value
      // set elsewhere) could not be selected, so the select stayed blank and
      // saving silently rewrote the item's sortOrder — reordering the menu on
      // every plain edit. Offer the stored position so it round-trips intact.
      if (itemInCategorySortEl && item.sortOrder) {
        const stored = String(item.sortOrder);
        if (![...itemInCategorySortEl.options].some(option => option.value === stored)) {
          itemInCategorySortEl.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(stored)}">${escapeHtml(stored)}. Keep current position</option>`);
        }
        itemInCategorySortEl.value = stored;
        if (itemSortOrderEl) itemSortOrderEl.value = stored;
      }
      if (itemDescriptionEl) itemDescriptionEl.value = item.description || "";
      renderInventoryUsageRows(item.inventoryUsage || []);
      if (menuDocIdEl) menuDocIdEl.value = id;

      deleteMenuBtn?.classList.remove("hidden");
      renderMenuCategoryHelpers();
      window.scrollTo({ top: 0, behavior: "smooth" });
  });
}

/* =========================================================
   INVENTORY
========================================================= */
function inventoryStatus(item) {
  return Number(item.currentStock || 0) <= Number(item.minStockAlert || 0);
}

function clearInventoryForm() {
  if (inventoryDocIdEl) inventoryDocIdEl.value = "";
  if (inventoryItemNameEl) inventoryItemNameEl.value = "";
  if (inventoryUnitEl) inventoryUnitEl.value = "kg";
  if (inventoryCurrentStockEl) inventoryCurrentStockEl.value = "";
  if (inventoryMinStockEl) inventoryMinStockEl.value = "";
  if (inventoryPurchasePriceEl) inventoryPurchasePriceEl.value = "";
  if (inventorySupplierNameEl) inventorySupplierNameEl.value = "";
}

function inventoryOptions(selectedId = "") {
  return `<option value="">Select ingredient</option>` + allInventoryItems.map(item =>
    `<option value="${escapeHtml(item.id)}" ${item.id === selectedId ? "selected" : ""}>${escapeHtml(item.itemName)} (${escapeHtml(item.unit)})</option>`
  ).join("");
}

function renderInventoryUsageRows(usages = null) {
  if (!inventoryUsageRowsEl) return;
  const rows = usages || [...inventoryUsageRowsEl.querySelectorAll(".inventory-usage-row")].map(row => ({
    inventoryItemId: row.querySelector(".usage-item")?.value || "",
    quantity: row.querySelector(".usage-qty")?.value || "",
    unit: row.querySelector(".usage-unit")?.value || ""
  }));
  inventoryUsageRowsEl.innerHTML = rows.map(usage => `
    <div class="form-row inventory-usage-row" style="align-items:end;margin-bottom:8px;">
      <div class="form-group" style="flex:2;margin-bottom:0;"><select class="form-select usage-item">${inventoryOptions(usage.inventoryItemId)}</select></div>
      <div class="form-group" style="margin-bottom:0;"><input class="form-input usage-qty" type="number" min="0" step="any" placeholder="Qty" value="${escapeHtml(usage.quantity)}" /></div>
      <div class="form-group" style="margin-bottom:0;"><input class="form-input usage-unit" placeholder="Unit" value="${escapeHtml(usage.unit)}" /></div>
      <button type="button" class="btn btn-danger btn-sm remove-usage-btn">×</button>
    </div>`).join("");
  inventoryUsageRowsEl.querySelectorAll(".usage-item").forEach(select => select.addEventListener("change", () => {
    const item = allInventoryItems.find(x => x.id === select.value);
    const unit = select.closest(".inventory-usage-row")?.querySelector(".usage-unit");
    if (item && unit) unit.value = item.unit || "";
  }));
  inventoryUsageRowsEl.querySelectorAll(".remove-usage-btn").forEach(btn => btn.addEventListener("click", () => {
    btn.closest(".inventory-usage-row")?.remove();
  }));
}

function getInventoryUsageFromForm() {
  return [...(inventoryUsageRowsEl?.querySelectorAll(".inventory-usage-row") || [])].map(row => {
    const inventoryItemId = row.querySelector(".usage-item")?.value || "";
    const source = allInventoryItems.find(item => item.id === inventoryItemId);
    return {
      inventoryItemId,
      itemName: source?.itemName || "",
      quantity: Number(row.querySelector(".usage-qty")?.value || 0),
      unit: row.querySelector(".usage-unit")?.value.trim() || source?.unit || ""
    };
  }).filter(usage => usage.inventoryItemId && usage.quantity > 0);
}

async function saveInventoryItem() {
  if (!restaurantId) return alert("Restaurant ID missing. Please login again.");
  const itemName = inventoryItemNameEl?.value.trim() || "";
  const currentStock = Number(inventoryCurrentStockEl?.value);
  const minStockAlert = Number(inventoryMinStockEl?.value);
  if (!itemName || !Number.isFinite(currentStock) || !Number.isFinite(minStockAlert) || currentStock < 0 || minStockAlert < 0) {
    alert("Enter an item name, current stock, and minimum stock alert.");
    return;
  }
  if (!inventoryDocIdEl?.value.trim()) {
    const gate = checkLimit("maxInventoryItems", allInventoryItems.length);
    if (!gate.allowed) return alert(gate.message);
  }
  const payload = {
    restaurantId,
    itemName,
    normalizedName: normalizedMenuName(itemName),
    unit: inventoryUnitEl?.value || "piece",
    currentStock,
    minStockAlert,
    minimumStockAlert: minStockAlert,
    purchasePrice: Number(inventoryPurchasePriceEl?.value || 0),
    supplierName: inventorySupplierNameEl?.value.trim() || "",
    updatedAt: serverTimestamp(),
    lastUpdated: serverTimestamp()
  };
  try {
    const id = inventoryDocIdEl?.value.trim();
    const existing = !id ? allInventoryItems.find(item => normalizedMenuName(item.itemName) === payload.normalizedName && String(item.unit || "piece") === payload.unit) : null;
    const targetId = id || existing?.id || "";
    if (targetId) await setDoc(doc(db, "restaurants", restaurantId, "inventory", targetId), payload, { merge: true });
    else await addDoc(collection(db, "restaurants", restaurantId, "inventory"), { ...payload, createdAt: serverTimestamp() });
    clearInventoryForm();
    alert("Inventory item saved.");
  } catch (error) {
    devError("saveInventoryItem error", error);
    alert("Could not save this inventory item. Please try again.");
  }
}

function renderInventory() {
  const lowStock = allInventoryItems.filter(inventoryStatus);
  if (lowStockAlertEl) {
    lowStockAlertEl.style.display = lowStock.length ? "block" : "none";
    lowStockAlertEl.textContent = lowStock.length ? `Low stock: ${lowStock.map(item => `${item.itemName} only ${item.currentStock}${item.unit} left`).join(" · ")}` : "";
  }
  if (inventoryRowsEl) inventoryRowsEl.innerHTML = allInventoryItems.length ? allInventoryItems.map(item => {
    const low = inventoryStatus(item);
    return `<tr><td><strong>${escapeHtml(item.itemName)}</strong></td><td>${Number(item.currentStock || 0)}</td><td>${escapeHtml(item.unit)}</td><td>${Number(item.minStockAlert || 0)}</td><td>${money(item.purchasePrice)}</td><td>${escapeHtml(item.supplierName || "-")}</td><td><span class="status-badge ${low ? "danger" : "success"}">${low ? "Low Stock" : "In Stock"}</span></td><td><button class="btn btn-outline btn-sm edit-inventory-btn" data-id="${item.id}">Edit</button></td></tr>`;
  }).join("") : `<tr><td colspan="8" class="muted">No inventory items yet.</td></tr>`;
  inventoryRowsEl?.querySelectorAll(".edit-inventory-btn").forEach(btn => btn.addEventListener("click", () => {
    const item = allInventoryItems.find(x => x.id === btn.dataset.id); if (!item) return;
    if (inventoryDocIdEl) inventoryDocIdEl.value = item.id;
    if (inventoryItemNameEl) inventoryItemNameEl.value = item.itemName || "";
    if (inventoryUnitEl) inventoryUnitEl.value = item.unit || "piece";
    if (inventoryCurrentStockEl) inventoryCurrentStockEl.value = item.currentStock ?? "";
    if (inventoryMinStockEl) inventoryMinStockEl.value = item.minStockAlert ?? "";
    if (inventoryPurchasePriceEl) inventoryPurchasePriceEl.value = item.purchasePrice ?? "";
    if (inventorySupplierNameEl) inventorySupplierNameEl.value = item.supplierName || "";
  }));
  if (adjustmentItemEl) adjustmentItemEl.innerHTML = inventoryOptions(adjustmentItemEl.value);
  renderInventoryUsageRows();
  renderInventoryReports(lowStock);
}

function renderInventoryReports(lowStock) {
  const stockValue = allInventoryItems.reduce((sum, item) => sum + Number(item.currentStock || 0) * Number(item.purchasePrice || 0), 0);
  if (inventoryReportEl) inventoryReportEl.innerHTML = `
    <div class="stat-card green"><div class="stat-label">Stock Value</div><div class="stat-value">${money(stockValue)}</div></div>
    <div class="stat-card orange"><div class="stat-label">Low Stock</div><div class="stat-value">${lowStock.length}</div></div>
    <div class="stat-card blue"><div class="stat-label">Ingredients</div><div class="stat-value">${allInventoryItems.length}</div></div>`;
  const usage = new Map();
  inventoryLogs.filter(log => log.type === "stock_out" && log.reason === "Completed order" && timestampBusinessDate(log.createdAt || log.updatedAt) === todayDateStr()).forEach(log => {
    usage.set(log.itemName, (usage.get(log.itemName) || 0) + Number(log.quantity || 0));
  });
  if (inventoryMostUsedEl) inventoryMostUsedEl.innerHTML = usage.size ? [...usage.entries()].sort((a,b) => b[1] - a[1]).slice(0, 5).map(([name, quantity]) => `<div>${escapeHtml(name)}: <strong>${quantity}</strong></div>`).join("") : "No completed-order usage yet.";
}

function renderInventoryHistory() {
  if (!inventoryHistoryRowsEl) return;
  inventoryHistoryRowsEl.innerHTML = inventoryLogs.length ? inventoryLogs.slice(0, 50).map(log => { const stockIn = log.type === "stock_in" || log.type === "purchase" || log.direction === "stock_in"; const label = log.type === "purchase" ? "Purchase" : (stockIn ? "Stock In" : "Stock Out"); return `<tr><td>${escapeHtml(formatDateTime(log.createdAt))}</td><td>${escapeHtml(log.itemName)}</td><td><span class="status-badge ${stockIn ? "success" : "warning"}">${label}</span></td><td>${Number(log.quantity || 0)} ${escapeHtml(log.unit || "")}</td><td>${escapeHtml(log.reason || "-")}</td><td>${escapeHtml(log.createdBy || "-")}</td></tr>`; }).join("") : `<tr><td colspan="6" class="muted">No stock adjustments yet.</td></tr>`;
}

function purchaseBackendUrl() {
  return getBackendBaseUrl();
}

function showPurchaseOcrMessage(message = "", tone = "error") {
  let messageEl = document.getElementById("purchaseOcrMessage");
  if (!messageEl && scanPurchaseBillBtn) {
    messageEl = document.createElement("div"); messageEl.id = "purchaseOcrMessage"; messageEl.setAttribute("role", "status");
    scanPurchaseBillBtn.parentElement?.insertAdjacentElement("afterend", messageEl);
  }
  if (!messageEl) return;
  messageEl.textContent = message; messageEl.style.display = message ? "block" : "none";
  messageEl.style.cssText += tone === "success" ? ";margin-top:12px;padding:10px 12px;border-radius:9px;font-size:13px;background:#ecfdf3;color:#18794e;" : ";margin-top:12px;padding:10px 12px;border-radius:9px;font-size:13px;background:#fff1f0;color:#b43731;";
}

function ensureBackendUrlControl() {
  if (!backendUrlFieldEl) return;
  const backendUrl = getBackendBaseUrl();
  backendUrlFieldEl.value = backendUrl;
  let status = document.getElementById("backendUrlStatus");
  if (!status) {
    status = document.createElement("div");
    status.id = "backendUrlStatus";
    status.className = "small muted";
    status.style.marginTop = "6px";
    backendUrlFieldEl.closest(".form-group")?.appendChild(status);
  }
  const fixedOld = localStorage.getItem("scan2plateBackendUrlFixed") === "true";
  status.innerHTML = `${fixedOld ? `<span style="color:#b96f09;font-weight:700">Old backend URL detected and fixed automatically.</span><br>` : ""}Correct backend: <strong>${backendUrl}</strong> <button class="btn btn-sm btn-outline" id="resetBackendUrlBtn" type="button" style="margin-left:8px">Fix Connection</button>`;
  document.getElementById("resetBackendUrlBtn")?.addEventListener("click", () => {
    localStorage.setItem("scan2plateBackendUrl", "https://scan2plate.onrender.com");
    localStorage.setItem("backendUrl", "https://scan2plate.onrender.com");
    localStorage.setItem("scan2plate_backend_url", "https://scan2plate.onrender.com");
    localStorage.setItem("restaurantId", restaurantId);
    localStorage.setItem("scan2plate_last_restaurant_id", restaurantId);
    localStorage.removeItem("scan2plateBackendUrlFixed");
    backendUrlFieldEl.value = getBackendBaseUrl();
    ensureBackendUrlControl();
    // Re-test the connection in place instead of reloading the dashboard:
    // nothing else on the page depends on the stored backend URL at load time.
    testOcrConnection();
    showAdminToast("Backend connection reset.", "success");
  });
}

function ensureOcrStatusControl() {
  if (document.getElementById("testOcrConnectionBtn") || !backendUrlFieldEl) return;
  const wrap = document.createElement("div"); wrap.className = "form-group";
  wrap.innerHTML = `<label class="form-label">Inventory OCR Service</label><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;"><button class="btn btn-outline" id="testOcrConnectionBtn" type="button">Test OCR Connection</button><span id="ocrServiceStatus" class="small muted">Checking…</span></div><div class="small muted" style="margin-top:5px;">Uses this deployment's API automatically. Backend URL is only an optional override.</div>`;
  backendUrlFieldEl.closest(".form-group")?.insertAdjacentElement("afterend", wrap);
  document.getElementById("testOcrConnectionBtn")?.addEventListener("click", testOcrConnection);
}

async function testOcrConnection() {
  const statusEl = document.getElementById("ocrServiceStatus"); const button = document.getElementById("testOcrConnectionBtn");
  if (statusEl) statusEl.textContent = "Checking…"; if (button) button.disabled = true;
  let health = {};
  let backendConnected = false;
  try {
    const backendUrl = purchaseBackendUrl();
    const healthResponse = await fetch(`${backendUrl}/api/health`, { cache: "no-store" });
    health = await healthResponse.json().catch(() => ({}));
    backendConnected = healthResponse.ok && health.ok === true;
    if (!healthResponse.ok || health.ok !== true) throw new Error(health.error || "Backend health check failed.");
    const response = await fetch(`${backendUrl}/api/ocr/test`, { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.connected !== true) {
      const detail = backendOcrErrorDetail(data, "The OCR endpoint did not return a ready status.");
      throw new Error(detail);
    }
    if (statusEl) { statusEl.innerHTML = `Connected<br>Backend connected: Yes<br>OCR key configured: ${health.ocrKeyConfigured ? "Yes" : "No"}<br>OCR test route: ${health.ocrTestRoute ? "Yes" : "No"}<br>Last error: None`; statusEl.title = data.message || "OCR endpoint is reachable and ready."; statusEl.style.color = "#18794e"; }
  } catch (error) {
    const reason = error.message === "Failed to fetch" || /Unexpected token|not valid JSON/i.test(error.message) ? "Backend unavailable" : error.message;
    const state = /OCR_SPACE_API_KEY missing|key missing/i.test(reason) ? "OCR key missing" : (/permission|not permitted|access/i.test(reason) ? "Permission error" : (backendConnected ? "OCR provider failed" : "Backend unavailable"));
    if (statusEl) { statusEl.innerHTML = `${state}<br>Backend connected: ${backendConnected ? "Yes" : "No"}<br>OCR key configured: ${health.ocrKeyConfigured ? "Yes" : "No"}<br>OCR test route: ${health.ocrTestRoute ? "Yes" : "No"}<br>Last error: ${escapeHtml(reason)}`; statusEl.title = reason; statusEl.style.color = "#b43731"; }
  } finally { if (button) button.disabled = false; }
}

function backendOcrErrorDetail(data = {}, fallback = "OCR scan failed.") {
  const parts = [];
  if (data.error) parts.push(data.error);
  if (data.ocrExitCode || data.OCRExitCode) parts.push(`OCRExitCode: ${data.ocrExitCode || data.OCRExitCode}`);
  const errorMessage = data.errorMessage || data.ErrorMessage;
  if (Array.isArray(errorMessage)) parts.push(`ErrorMessage: ${errorMessage.join(" ")}`);
  else if (errorMessage) parts.push(`ErrorMessage: ${errorMessage}`);
  if (data.filetype) parts.push(`filetype: ${data.filetype}`);
  if (data.filename) parts.push(`filename: ${data.filename}`);
  if (data.mimetype) parts.push(`mimetype: ${data.mimetype}`);
  if (data.debug?.reason) parts.push(`reason: ${data.debug.reason}`);
  return parts.join(" | ") || JSON.stringify(data) || fallback;
}

async function purchaseAuthHeaders() {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Please sign in again before uploading a purchase bill.");
  return { Authorization: `Bearer ${token}` };
}

function purchaseReviewRow(item = {}) {
  return `<tr>
    <td><input class="form-input purchase-item-name" value="${escapeHtml(item.itemName || "")}" /></td>
    <td><input class="form-input purchase-qty" type="number" min="0" step="any" value="${Number(item.quantity || 0)}" /></td>
    <td><select class="form-select purchase-unit"><option value="kg" ${item.unit === "kg" ? "selected" : ""}>kg</option><option value="gm" ${item.unit === "gm" ? "selected" : ""}>gm</option><option value="litre" ${item.unit === "litre" ? "selected" : ""}>litre</option><option value="ml" ${item.unit === "ml" ? "selected" : ""}>ml</option><option value="pcs" ${!item.unit || item.unit === "pcs" ? "selected" : ""}>pcs</option><option value="packet" ${item.unit === "packet" ? "selected" : ""}>packet</option><option value="box" ${item.unit === "box" ? "selected" : ""}>box</option><option value="bottle" ${item.unit === "bottle" ? "selected" : ""}>bottle</option></select></td>
    <td><input class="form-input purchase-unit-price" type="number" min="0" step="any" value="${Number(item.unitPrice || 0)}" /></td>
    <td><input class="form-input purchase-total-price" type="number" min="0" step="any" value="${Number(item.totalPrice || 0)}" /></td>
    <td><input class="form-input purchase-category" value="${escapeHtml(item.category || "")}" /></td>
    <td><button class="btn btn-outline btn-sm remove-purchase-row" type="button">Remove</button></td>
  </tr>`;
}

function bindPurchaseReviewRowActions() {
  purchaseReviewRowsEl?.querySelectorAll(".remove-purchase-row").forEach(button => button.addEventListener("click", () => button.closest("tr")?.remove()));
}

function renderPurchaseReview(items = []) {
  if (!purchaseReviewRowsEl) return;
  purchaseReviewRowsEl.innerHTML = items.length ? items.map(purchaseReviewRow).join("") : purchaseReviewRow();
  bindPurchaseReviewRowActions();
}

function ensureRawOcrReview() {
  if (document.getElementById("purchaseRawOcrReview") || !purchaseReviewEl) return;
  purchaseReviewEl.insertAdjacentHTML("afterend", `<details id="purchaseRawOcrReview" class="hidden" style="margin-top:14px"><summary style="cursor:pointer;font-weight:700">Raw OCR Text</summary><p id="purchaseRawOcrWarning" class="muted" style="margin:8px 0"></p><textarea id="purchaseRawOcrText" class="form-input" rows="9" style="width:100%;font-family:monospace"></textarea><div class="btn-group" style="margin-top:8px"><button id="tryParsePurchaseOcrBtn" class="btn btn-outline" type="button">Try Parse Again</button><button id="enterPurchaseBillManuallyBtn" class="btn btn-outline" type="button">Enter Bill Manually</button></div></details>`);
  document.getElementById("enterPurchaseBillManuallyBtn")?.addEventListener("click", () => { renderPurchaseReview([]); purchaseReviewEl?.classList.remove("hidden"); });
  document.getElementById("tryParsePurchaseOcrBtn")?.addEventListener("click", async () => {
    const rawText = document.getElementById("purchaseRawOcrText")?.value || "";
    if (!rawText.trim()) return showPurchaseOcrMessage("Raw OCR text is empty.");
    try {
      const response = await fetch(`${purchaseBackendUrl()}/api/ocr/parse`, { method: "POST", headers: { ...(await purchaseAuthHeaders()), "Content-Type": "application/json" }, body: JSON.stringify({ restaurantId, rawText }) });
      const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || "OCR parse failed.");
      applyPurchaseOcrResult(data); showPurchaseOcrMessage(data.items?.length ? "Parsed the raw OCR text for review." : "No rows matched yet. Edit the text or enter rows manually.", Boolean(data.items?.length));
    } catch (error) { showPurchaseOcrMessage(error.message || "OCR parse failed."); }
  });
}

function applyPurchaseOcrResult(data = {}) {
  if (purchaseSupplierNameEl && !purchaseSupplierNameEl.value.trim()) purchaseSupplierNameEl.value = data.supplierName || "";
  if (purchaseBillNumberEl) purchaseBillNumberEl.value = data.billNo || data.billNumber || "";
  if (purchaseBillDateEl) purchaseBillDateEl.value = /^\d{4}-\d{2}-\d{2}$/.test(data.date || data.billDate || "") ? (data.date || data.billDate) : "";
  if (purchaseTaxAmountEl) purchaseTaxAmountEl.value = data.taxAmount || "";
  if (purchaseGrandTotalEl) purchaseGrandTotalEl.value = data.total || data.grandTotal || "";
  renderPurchaseReview(data.items || []); purchaseReviewEl?.classList.remove("hidden");
  ensureRawOcrReview(); const raw = document.getElementById("purchaseRawOcrReview"), rawText = document.getElementById("purchaseRawOcrText"), warning = document.getElementById("purchaseRawOcrWarning");
  if (raw) raw.classList.toggle("hidden", !data.rawText); if (rawText && data.rawText != null) rawText.value = data.rawText; if (warning) warning.textContent = (data.parseWarnings || []).join(" ");
}

function reviewedPurchaseItems() {
  return [...(purchaseReviewRowsEl?.querySelectorAll("tr") || [])].map(row => ({
    itemName: row.querySelector(".purchase-item-name")?.value.trim() || "",
    quantity: Number(row.querySelector(".purchase-qty")?.value || 0),
    unit: row.querySelector(".purchase-unit")?.value || "pcs",
    unitPrice: Number(row.querySelector(".purchase-unit-price")?.value || 0),
    totalPrice: Number(row.querySelector(".purchase-total-price")?.value || 0),
    category: row.querySelector(".purchase-category")?.value.trim() || ""
  })).filter(item => item.itemName && item.quantity > 0);
}

function previewPurchaseFile() {
  const file = purchaseBillFileEl?.files?.[0];
  if (!purchaseBillPreviewEl) return;
  if (!file) { purchaseBillPreviewEl.classList.add("hidden"); purchaseBillPreviewEl.innerHTML = ""; return; }
  purchaseBillPreviewEl.classList.remove("hidden");
  const url = URL.createObjectURL(file);
  purchaseBillPreviewEl.innerHTML = file.type === "application/pdf" ? `<a class="btn btn-outline" href="${url}" target="_blank" rel="noopener">Preview PDF: ${escapeHtml(file.name)}</a>` : `<img src="${url}" alt="Purchase bill preview" style="max-width:320px;max-height:260px;border:1px solid var(--border);border-radius:10px;" />`;
}

async function preparePurchaseBillForUpload(file) {
  if (!file?.type.startsWith("image/")) return file;
  const source = await createImageBitmap(file, { imageOrientation: "from-image" });
  const longest = Math.max(source.width, source.height), scale = Math.min(2.5, Math.max(1, 2200 / longest));
  const canvas = document.createElement("canvas"); canvas.width = Math.round(source.width * scale); canvas.height = Math.round(source.height * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true }); context.drawImage(source, 0, 0, canvas.width, canvas.height); source.close?.();
  const image = context.getImageData(0, 0, canvas.width, canvas.height), pixels = image.data;
  for (let index = 0; index < pixels.length; index += 4) { const gray = Math.max(0, Math.min(255, ((pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114) - 128) * 1.7 + 128)); pixels[index] = pixels[index + 1] = pixels[index + 2] = gray; }
  context.putImageData(image, 0, 0);
  const compressed = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
  return compressed ? new File([compressed], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" }) : file;
}

async function scanPurchaseBill() {
  const file = purchaseBillFileEl?.files?.[0];
  if (!file) return alert("Choose a JPG, PNG, WEBP, or PDF purchase bill first.");
  const backendUrl = purchaseBackendUrl();
  showPurchaseOcrMessage("");
  scanPurchaseBillBtn.disabled = true; scanPurchaseBillBtn.textContent = "Scanning…";
  try {
    let scanFile = file;
    if (file.type === "application/pdf") {
      let pdfText = "";
      try { pdfText = await extractTextFromPdf(file); }
      catch (error) { console.warn("PDF text extraction failed; trying scanned-PDF OCR fallback.", error); }
      if (pdfText) {
        const parsed = parseSupplierBillText(pdfText); reviewedPurchaseFileUrl = ""; applyPurchaseOcrResult(parsed); rescanPurchaseBillBtn?.classList.remove("hidden");
        showPurchaseOcrMessage(parsed.items.length ? "Bill text extracted directly from PDF. Review before adding inventory." : "PDF has readable text, but the parser found no items. Review raw text or enter the bill manually.", Boolean(parsed.items.length));
        return;
      }
      try { scanFile = await renderPdfFirstPage(file); }
      catch (error) { throw new Error(error.message || "PDF has no readable text and first-page conversion is unavailable."); }
    }
    const uploadFile = await preparePurchaseBillForUpload(scanFile);
    const form = new FormData(); form.append("file", uploadFile, uploadFile.name || file.name || "supplier_bill.jpg"); form.append("restaurantId", restaurantId);
    const response = await fetch(`${backendUrl}/api/ocr/scan`, { method: "POST", headers: await purchaseAuthHeaders(), body: form });
    const data = await response.json().catch(() => ({})); if (!response.ok || data.success === false) throw new Error(backendOcrErrorDetail(data, "Could not read bill clearly. Please upload a clearer image or enter manually."));
    reviewedPurchaseFileUrl = data.file?.fileUrl || "";
    applyPurchaseOcrResult(data); rescanPurchaseBillBtn?.classList.remove("hidden");
    if (!data.items?.length) showPurchaseOcrMessage("OCR text was received but no item rows matched. Review the raw text, try parsing again, or enter the bill manually.");
  } catch (error) { const rawMessage = error.message === "Failed to fetch" || /Unexpected token|not valid JSON/i.test(error.message) ? "Backend unavailable" : (error.message || "OCR scan failed."); const message = /permission|not permitted|access/i.test(rawMessage) ? "Permission error: You are logged in as this restaurant but access check failed. Please refresh or login again." : rawMessage; showPurchaseOcrMessage(message); rescanPurchaseBillBtn?.classList.remove("hidden"); ensureRawOcrReview(); document.getElementById("purchaseRawOcrReview")?.classList.remove("hidden"); }
  finally { scanPurchaseBillBtn.disabled = false; scanPurchaseBillBtn.textContent = "Scan Bill for Review"; }
}

async function saveReviewedPurchase() {
  const items = reviewedPurchaseItems(); if (!items.length) return alert("Review the bill and provide at least one valid item.");
  const backendUrl = purchaseBackendUrl(); showPurchaseOcrMessage("");
  savePurchaseBillBtn.disabled = true; savePurchaseBillBtn.textContent = "Saving…";
  try {
    const response = await fetch(`${backendUrl}/api/inventory/purchase-review/save`, { method: "POST", headers: { ...(await purchaseAuthHeaders()), "Content-Type": "application/json" }, body: JSON.stringify({ restaurantId, supplierName: purchaseSupplierNameEl?.value.trim() || "", billNumber: purchaseBillNumberEl?.value.trim() || "", billDate: purchaseBillDateEl?.value || "", gstTax: Number(purchaseTaxAmountEl?.value || 0), total: Number(purchaseGrandTotalEl?.value || 0), fileUrl: reviewedPurchaseFileUrl, items }) });
    const data = await response.json().catch(() => ({})); if (!response.ok || data.ok === false) throw new Error(backendOcrErrorDetail(data, data.error || "Could not save the reviewed purchase."));
    alert("Purchase saved and stock updated."); purchaseReviewEl?.classList.add("hidden"); purchaseBillFileEl.value = ""; reviewedPurchaseFileUrl = ""; previewPurchaseFile();
  } catch (error) { showPurchaseOcrMessage(error.message || "Could not save the reviewed purchase."); }
  finally { savePurchaseBillBtn.disabled = false; savePurchaseBillBtn.textContent = "Save to Inventory"; }
}

function renderPurchaseHistory() {
  if (!purchaseHistoryRowsEl) return;
  purchaseHistoryRowsEl.innerHTML = purchaseBills.length ? purchaseBills.map(bill => `<tr><td>${escapeHtml(formatDateTime(bill.uploadedAt))}</td><td>${escapeHtml(bill.supplierName || "-")}</td><td>${escapeHtml(bill.billDate || "-")}</td><td>${money(bill.grandTotal || 0)}</td><td><span class="status-badge success">${escapeHtml(bill.status || "saved")}</span></td></tr>`).join("") : `<tr><td colspan="5" class="muted">No purchase bills yet.</td></tr>`;
}

async function saveInventoryAdjustment() {
  const inventoryItemId = adjustmentItemEl?.value || "";
  const quantity = Number(adjustmentQuantityEl?.value);
  const item = allInventoryItems.find(x => x.id === inventoryItemId);
  if (!item || !Number.isFinite(quantity) || quantity <= 0) return alert("Select an item and enter a valid quantity.");
  const type = adjustmentTypeEl?.value === "stock_out" ? "stock_out" : "stock_in";
  if (type === "stock_out" && quantity > Number(item.currentStock || 0)) return alert("Stock out quantity cannot exceed available stock.");
  try {
    await runTransaction(db, async transaction => {
      const ref = doc(db, "restaurants", restaurantId, "inventory", inventoryItemId);
      const fresh = await transaction.get(ref);
      if (!fresh.exists()) throw new Error("Inventory item no longer exists.");
      const data = fresh.data();
      const nextStock = Number(data.currentStock || 0) + (type === "stock_in" ? quantity : -quantity);
      if (nextStock < 0) throw new Error("Insufficient stock.");
      transaction.update(ref, { currentStock: nextStock, lastUpdated: serverTimestamp() });
      transaction.set(doc(collection(db, "restaurants", restaurantId, "inventory_logs")), { inventoryItemId, itemName: data.itemName, type, quantity, unit: data.unit, reason: adjustmentReasonEl?.value.trim() || "Manual adjustment", createdAt: serverTimestamp(), createdBy: currentUser.email || currentUser.name || currentUser.uid || "admin" });
    });
    if (adjustmentQuantityEl) adjustmentQuantityEl.value = "";
    if (adjustmentReasonEl) adjustmentReasonEl.value = "";
  } catch (error) { devError("saveInventoryAdjustment error", error); alert("Could not save this stock adjustment. Please try again."); }
}

async function deductInventoryForCompletedOrder(orderDocId) {
  const orderRef = doc(db, "orders", orderDocId);
  try {
    await runTransaction(db, async transaction => {
      const orderSnap = await transaction.get(orderRef);
      if (!orderSnap.exists()) return;
      const order = orderSnap.data();
      if (String(order.restaurantId || "") !== restaurantId || !["completed", "served"].includes(String(order.status || "").toLowerCase()) || order.inventoryDeductedAt) return;
      const usages = [];
      for (const orderedItem of (order.items || [])) {
        const menuItemId = orderedItem.menuItemId || orderedItem.itemId || orderedItem.id;
        if (!menuItemId) continue;
        const menuSnap = await transaction.get(doc(db, "restaurants", restaurantId, "menu", menuItemId));
        if (!menuSnap.exists()) continue;
        const variantFactor = String(orderedItem.variantName || "").toLowerCase() === "half" ? 0.5 : 1;
        (menuSnap.data().inventoryUsage || []).forEach(usage => usages.push({ ...usage, orderedQty: Number(orderedItem.qty || 0) * variantFactor }));
      }
      const combinedUsages = [...usages.reduce((map, usage) => {
        const id = usage.inventoryItemId;
        if (!id) return map;
        const existing = map.get(id) || { ...usage, quantity: 0 };
        existing.quantity += Number(usage.quantity || 0) * Number(usage.orderedQty || 0);
        map.set(id, existing);
        return map;
      }, new Map()).values()];
      const inventoryReads = await Promise.all(combinedUsages.map(usage => transaction.get(doc(db, "restaurants", restaurantId, "inventory", usage.inventoryItemId))));
      transaction.update(orderRef, { inventoryDeductedAt: serverTimestamp() });
      combinedUsages.forEach((usage, index) => {
        const inventorySnap = inventoryReads[index];
        if (!inventorySnap.exists()) return;
        const inventory = inventorySnap.data();
        const quantity = Number(usage.quantity || 0);
        const nextStock = Math.max(0, Number(inventory.currentStock || 0) - quantity);
        const inventoryRef = inventorySnap.ref;
        transaction.update(inventoryRef, { currentStock: nextStock, lastUpdated: serverTimestamp() });
        transaction.set(doc(collection(db, "restaurants", restaurantId, "inventory_logs")), { inventoryItemId: usage.inventoryItemId, itemName: usage.itemName || inventory.itemName, type: "stock_out", quantity, unit: usage.unit || inventory.unit, reason: "Completed order", orderId: order.orderId || orderDocId, createdAt: serverTimestamp(), createdBy: "system" });
      });
    });
  } catch (error) { console.error("Inventory deduction error", error); }
}

function startInventoryListeners() {
  cleanupFirestoreListeners(inventoryUnsubscribe, inventoryLogsUnsubscribe);
  inventoryUnsubscribe = null;
  inventoryLogsUnsubscribe = null;
  inventoryUnsubscribe = registerCleanup(onSnapshot(collection(db, "restaurants", restaurantId, "inventory"), snap => {
    allInventoryItems = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => String(a.itemName).localeCompare(String(b.itemName)));
    renderInventory();
  }, error => showLoadingNotice("Unable to load data. Please retry.", error)));
  inventoryLogsUnsubscribe = registerCleanup(onSnapshot(collection(db, "restaurants", restaurantId, "inventory_logs"), snap => {
    inventoryLogs = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    renderInventoryHistory();
    renderInventoryReports(allInventoryItems.filter(inventoryStatus));
  }, error => showLoadingNotice("Unable to load data. Please retry.", error)));
  registerCleanup(onSnapshot(collection(db, "restaurants", restaurantId, "purchase_bills"), snap => {
    purchaseBills = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => (b.uploadedAt?.seconds || 0) - (a.uploadedAt?.seconds || 0));
    renderPurchaseHistory();
  }, error => showLoadingNotice("Unable to load data. Please retry.", error)));
}

/* =========================================================
   TABLES
========================================================= */
function tableBusinessDayRange(now = new Date()) {
  return { businessDate: todayDateStr(now) };
}

function orderInRange(order = {}, range = tableBusinessDayRange()) {
  return orderBusinessDate(order) === range.businessDate;
}

function isTableOccupyingOrder(order = {}, range = tableBusinessDayRange()) {
  if (!order) return false;
  const status = String(order.status || "pending").toLowerCase();
  const payment = String(order.paymentStatus || "unpaid").toLowerCase();
  const closedStatuses = new Set(["completed", "closed", "cancelled", "rejected", "bill_closed"]);
  if (order.billClosed === true || closedStatuses.has(payment) || closedStatuses.has(status)) return false;
  const activeUnpaid = payment !== "paid";
  return activeUnpaid;
}

function getTableStatus(tableNo, tableOrders = [], managedTable = {}, range = tableBusinessDayRange()) {
  const disabled = managedTable.disabled === true || managedTable.active === false;
  const sorted = [...tableOrders].sort((a, b) => tsToMs(orderCreatedDate(b)) - tsToMs(orderCreatedDate(a)));
  const activeOrder = sorted.find(order => isTableOccupyingOrder(order, range));
  const recentOrder = sorted.find(order => orderInRange(order, range));
  if (disabled) return { state: "disabled", disabled: true, occupied: false, label: "Disabled", order: activeOrder || null, lastOrder: recentOrder || null };
  if (activeOrder) return { state: "occupied", disabled: false, occupied: true, label: "Customer Sitting", order: activeOrder, lastOrder: recentOrder || activeOrder };
  if (recentOrder && (recentOrder.billClosed === true || ["paid", "completed", "closed", "bill_closed"].includes(String(recentOrder.status || "").toLowerCase()) || String(recentOrder.paymentStatus || "").toLowerCase() === "paid")) {
    return { state: "available", disabled: false, occupied: false, label: "Available", order: null, lastOrder: recentOrder };
  }
  return { state: "available", disabled: false, occupied: false, label: "Available", order: null, lastOrder: null };
}

function renderTablesSection() {
  if (!tablesGridEl || !tableSummaryEl) return;

  const tableOrdersByNo = new Map();
  const businessRange = tableBusinessDayRange();

  allOrders.forEach(order => {
    const tableNo = String(order.tableNo || "").trim().padStart(2, "0");
    if (!tableNo) return;
    const orders = tableOrdersByNo.get(tableNo) || [];
    orders.push(order);
    tableOrdersByNo.set(tableNo, orders);
  });

  const tableOptions = getTableOptions();
  const managedTableByNo = new Map(managedTables.map(table => [String(table.tableNo || table.id).padStart(2, "0"), table]));
  const tableStatuses = tableOptions.map(tableNo => ({
    tableNo,
    ...getTableStatus(tableNo, tableOrdersByNo.get(tableNo) || [], managedTableByNo.get(tableNo) || {}, businessRange)
  }));

  const openCount = tableStatuses.filter(table => table.occupied).length;
  const disabledCount = tableStatuses.filter(table => table.disabled).length;
  const availableCount = tableStatuses.length - openCount - disabledCount;

  setHtmlIfChanged(tableSummaryEl, `
    <div class="stat-card">
      <div class="stat-icon orange"><i class="fas fa-chair"></i></div>
      <div class="stat-info"><h3>Occupied Tables</h3><div class="value">${openCount}</div></div>
    </div>
    <div class="stat-card">
      <div class="stat-icon green"><i class="fas fa-check-circle"></i></div>
      <div class="stat-info"><h3>Available Tables</h3><div class="value">${availableCount}</div></div>
    </div>
    <div class="stat-card"><div class="stat-icon blue"><i class="fas fa-table"></i></div><div class="stat-info"><h3>Total Tables</h3><div class="value">${tableOptions.length}</div></div></div>
    <div class="stat-card"><div class="stat-icon danger"><i class="fas fa-ban"></i></div><div class="stat-info"><h3>Disabled Tables</h3><div class="value">${disabledCount}</div></div></div>
  `);

  const tableSearch = String(tableSearchEl?.value || "").trim().toLowerCase();
  const visibleTableStatuses = tableStatuses.filter(table => {
    const managedTable = managedTableByNo.get(table.tableNo) || {};
    const order = table.order;
    const searchText = `table ${table.tableNo} ${managedTable.name || managedTable.tableName || ""} ${table.label} ${order?.customerName || ""} ${order?.orderId || ""}`.toLowerCase();
    return !tableSearch || searchText.includes(tableSearch);
  });

  if (!visibleTableStatuses.length) {
    resetKeyedList(tablesGridEl);
    setHtmlIfChanged(tablesGridEl, `
      <div class="empty-state" style="grid-column:1/-1;">
        <i class="fas fa-table"></i>
        <h4>No matching tables found.</h4>
      </div>
    `);
    bindTableGridActions();
    return;
  }

  // Per-card update: when Table 07 changes state, only Table 07's card is
  // replaced. The other cards are left in the DOM untouched.
  const tableCardHtml = table => {
    const { tableNo, order, occupied, disabled, lastOrder } = table;
    const cardClass = table.state;
    const statusText = table.label;
    const isPaid = String(order?.paymentStatus || "").toLowerCase() === "paid";
    const canMarkPaid = Boolean(order?.id && !isPaid && !disabled && (isOwnerLike() || canAccessModule(currentRole(), "billing") || canAccessModule(currentRole(), "tables")));
    const orderText = order?.orderId ? `Order: ${order.orderId}` : "No active bill";
    const customerText = order?.customerName || (order ? "Walk-in" : "Ready for next customer");
    const billStatus = isPaid ? "Paid" : order ? "Unpaid / Open" : statusText;
    const amountText = order ? money(withEffectiveOrderTotals(order).grandTotal || 0) : money(0);
    const lastPaidOrder = !order && lastOrder && String(lastOrder.paymentStatus || "").toLowerCase() === "paid" ? withEffectiveOrderTotals(lastOrder) : null;
    const lastPaidText = lastPaidOrder ? money(lastPaidOrder.grandTotal || 0) : "";

    const actionBtn = disabled
      ? `<button class="btn btn-sm btn-outline table-toggle-btn" data-table="${escapeHtml(tableNo)}" data-disabled="false">Enable Table</button>`
      : order
      ? `<button class="btn btn-sm btn-outline table-open-bill-btn" data-id="${order.id}"><i class="fas fa-edit"></i> Open Bill</button>`
      : `<button class="btn btn-sm btn-primary table-new-bill-btn" data-table="${escapeHtml(tableNo)}"><i class="fas fa-plus"></i> New Bill</button>`;
    const paymentAction = isPaid
      ? `<span class="table-paid-badge"><i class="fas fa-check"></i> Paid</span>`
      : canMarkPaid
        ? `<button class="btn btn-sm btn-success table-paid-btn" data-id="${order.id}"><i class="fas fa-check"></i> Paid</button>`
        : "";

    return `
      <div class="table-card ${cardClass}">
        <div class="table-card-head">
          <div>
            <div class="table-title">Table ${escapeHtml(tableNo)}</div>
            <div class="table-subtitle">${escapeHtml(orderText)}</div>
          </div>
          <span class="table-state">${escapeHtml(statusText)}</span>
        </div>
        <div class="table-customer">${escapeHtml(customerText)}</div>
        <div class="table-meta">
          <span>Bill: <strong>${escapeHtml(billStatus)}</strong></span>
          ${order ? `<span>Amount: <strong>${amountText}</strong></span>` : ""}
          ${lastPaidOrder ? `<span>Last Paid: <strong>${lastPaidText}</strong></span>` : ""}
        </div>
        <div class="table-actions">${actionBtn}${paymentAction}${disabled ? "" : `<button class="btn btn-sm btn-outline table-toggle-btn" data-table="${escapeHtml(tableNo)}" data-disabled="true">Disable</button>`}<button class="btn btn-sm btn-outline table-qr-btn" data-table="${escapeHtml(tableNo)}">QR</button></div>
      </div>
    `;
  };

  reconcileKeyedList(tablesGridEl, visibleTableStatuses, table => table.tableNo, tableCardHtml);
  bindTableGridActions();
  // The Quick Billing picker shows the same free/running state, so it is
  // refreshed from the same snapshot rather than going stale behind a tab.
  if (tablePickPanelEl && !tablePickPanelEl.classList.contains("hidden")) renderTablePicker();
}

// Bound ONCE on the grid. The grid used to re-attach a click handler to every
// table card on every order write; combined with the write guard above (which
// keeps the existing nodes when nothing changed) that would have stacked
// duplicate handlers and fired "Paid" twice. Delegation makes both safe.
function bindTableGridActions() {
  if (!tablesGridEl || tablesGridEl.dataset.s2pActionsBound === "true") return;
  tablesGridEl.dataset.s2pActionsBound = "true";
  tablesGridEl.addEventListener("click", async event => {
    const openBill = event.target.closest(".table-open-bill-btn");
    if (openBill) return loadOrderIntoManualBill(openBill.dataset.id || "");

    const paid = event.target.closest(".table-paid-btn");
    if (paid) return showPaymentMethodModal(paid.dataset.id || "");

    const newBill = event.target.closest(".table-new-bill-btn");
    if (newBill) {
      // One tap: dine-in, that table, billing screen, cursor in the menu
      // search box. Nothing else to click before the first item goes on.
      startQuickOrder("dine_in", String(newBill.dataset.table || "01").padStart(2, "0"));
      return;
    }

    const toggle = event.target.closest(".table-toggle-btn");
    if (toggle) {
      const tableNo = String(toggle.dataset.table || "").padStart(2, "0");
      try {
        await setDoc(doc(db, "restaurants", restaurantId, "tables", tableNo), { tableNo, disabled: toggle.dataset.disabled === "true", active: toggle.dataset.disabled !== "true", updatedAt: serverTimestamp() }, { merge: true });
      } catch (error) {
        devError("table toggle failed", error);
        showAdminToast("Could not update this table. Please try again.", "danger");
      }
      return;
    }

    const qr = event.target.closest(".table-qr-btn");
    if (qr) {
      const tableNo = String(qr.dataset.table || "").padStart(2, "0");
      const url = `${location.origin}/index.html?restaurantId=${encodeURIComponent(restaurantId)}&table=${encodeURIComponent(tableNo)}`;
      const link = document.createElement("a");
      link.href = `https://api.qrserver.com/v1/create-qr-code/?size=600x600&data=${encodeURIComponent(url)}`;
      link.download = `${restaurantId}-table-${tableNo}-qr.png`;
      link.target = "_blank";
      link.click();
    }
  });
}

/* =========================================================
   MANUAL BILLING
========================================================= */
/* ---------------------------------------------------------
   ORDER TYPE: dine-in / takeaway / delivery
   Dine-in keeps the table picker. Takeaway drops it and asks
   for a pickup time. Delivery drops it and asks where the food
   is going. Nothing here changes what a dine-in bill does.
--------------------------------------------------------- */
/* ---------------------------------------------------------
   TABLE PICKER
   Stepping from table 01 to table 14 used to mean fourteen
   taps on "+". This is a tap-to-pick grid that also shows
   which tables already have a running bill, so the counter
   never has to leave Quick Billing to find out.

   Tapping a table marked Running opens that bill, items and
   all. It used to change only the number and leave the cart
   empty, which made the Running label something to work
   around rather than something to use.
--------------------------------------------------------- */
function tableHasOpenBill(tableNo) {
  return openBillForTable(allOrders, tableNo) !== null;
}

function selectedManualTable() {
  return String(manualTableNoEl?.value || "01").padStart(2, "0");
}

function renderTablePicker() {
  if (!tablePickGridEl) return;
  const selected = selectedManualTable();
  if (tablePickLabelEl) tablePickLabelEl.textContent = `Table ${selected}`;
  tablePickGridEl.innerHTML = getTableOptions().map(value => {
    const tableNo = String(value).padStart(2, "0");
    const busy = tableHasOpenBill(tableNo);
    return `<button type="button" class="s2p-table-chip ${busy ? "busy" : "free"}${tableNo === selected ? " selected" : ""}" data-pick-table="${escapeHtml(tableNo)}">${escapeHtml(tableNo)}<small>${busy ? "Running" : "Free"}</small></button>`;
  }).join("");
}

/**
 * Pick a table.
 *
 * loadOpenBill is off by default and on only for a deliberate tap on a chip
 * in the picker. Stepping through tables with the +/- buttons passes over
 * every table in between, and each one must stay a number change — loading a
 * bill on the way past would be unusable.
 */
async function setManualTable(tableNo, { closePanel = true, loadOpenBill = false } = {}) {
  const value = String(tableNo).padStart(2, "0");

  if (loadOpenBill) {
    const plan = tableSelectionPlan({
      orders: allOrders,
      tableNo: value,
      editingOrderDocId,
      cart: manualCart
    });
    // Refusing the prompt changes nothing at all: the counter keeps the cart
    // it was warned about rather than silently landing on another table.
    if (plan.action === "load") {
      if (plan.confirmMessage && !confirm(plan.confirmMessage)) return;
      if (tablePickLabelEl) tablePickLabelEl.textContent = `Table ${value}`;
      if (closePanel) tablePickPanelEl?.classList.add("hidden");
      await loadOrderIntoManualBill(plan.orderDocId);
      renderTablePicker();
      return;
    }
  }

  renderTableNumberOptions(value);
  if (tablePickLabelEl) tablePickLabelEl.textContent = `Table ${value}`;
  if (closePanel) tablePickPanelEl?.classList.add("hidden");
  renderTablePicker();
}

function toggleTablePicker(force) {
  if (!tablePickPanelEl) return;
  const show = force === undefined ? tablePickPanelEl.classList.contains("hidden") : force;
  tablePickPanelEl.classList.toggle("hidden", !show);
  if (show) renderTablePicker();
}

function stepManualTable(delta) {
  const options = getTableOptions().map(value => String(value).padStart(2, "0"));
  if (!options.length) return;
  const index = options.indexOf(selectedManualTable());
  const next = options[(((index < 0 ? 0 : index) + delta) % options.length + options.length) % options.length];
  setManualTable(next, { closePanel: false });
}

/**
 * Start a fresh order of one type and land on the billing screen ready to
 * take items. One tap from the Tables screen instead of switch-section,
 * pick-order-type, clear-cart.
 */
function startQuickOrder(orderType, tableNo = "") {
  resetManualBillForm();
  setManualOrderType(orderType, { silent: true });
  if (needsTable(orderType) && tableNo) setManualTable(tableNo);
  if (typeof window.switchSection === "function") window.switchSection("billing");
  window.scrollTo({ top: 0, behavior: "smooth" });
  manualMenuSearchEl?.focus();
}

function applyManualOrderTypeUi() {
  const type = normalizeOrderType(manualOrderType);
  manualOrderTypeTabsEl?.querySelectorAll("[data-order-type]").forEach(btn => {
    btn.classList.toggle("active", normalizeOrderType(btn.dataset.orderType) === type);
  });
  manualTableGroupEl?.classList.toggle("hidden", !needsTable(type));
  manualDeliveryDetailsEl?.classList.toggle("hidden", type !== "delivery");
  manualTakeawayDetailsEl?.classList.toggle("hidden", type !== "takeaway");
  if (manualCustomerPhoneEl) {
    manualCustomerPhoneEl.required = type !== "dine_in";
    manualCustomerPhoneEl.placeholder = type === "dine_in" ? "+91..." : "+91... (required)";
  }
}

function setManualOrderType(nextType, { silent = false } = {}) {
  const type = normalizeOrderType(nextType);
  if (type === "delivery" && !silent && restaurantSettings.deliveryEnabled === false && restaurantSettings.enableDelivery === false) {
    setNotice("Delivery is switched off in Settings. Turn on Delivery Settings to take delivery orders.", "info");
  }
  manualOrderType = type;
  // A blank fee box on a delivery order picks up the restaurant's own
  // default rather than silently billing nothing.
  if (type === "delivery" && manualDeliveryFeeEl && manualDeliveryFeeEl.value.trim() === "") {
    const itemsTotal = manualCart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);
    const suggested = deliveryFeeFor("delivery", itemsTotal, restaurantSettings);
    if (suggested > 0) manualDeliveryFeeEl.value = String(suggested);
  }
  applyManualOrderTypeUi();
  renderManualTotals();
}

function manualDeliveryFeeValue() {
  if (normalizeOrderType(manualOrderType) !== "delivery") return 0;
  const typed = Number(manualDeliveryFeeEl?.value);
  if (Number.isFinite(typed) && typed >= 0) return typed;
  return 0;
}

function renderManualTotals() {
  renderManualSettleRow();
  const itemsTotal = manualCart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);
  const discountAmount = calculateDiscountAmount(itemsTotal, manualDiscount);
  const taxableAmount = Math.max(0, itemsTotal - discountAmount);
  const tax = taxableAmount * (getTaxPercent() / 100);
  const deliveryFee = manualDeliveryFeeValue();
  const grandTotal = taxableAmount + tax + deliveryFee;

  if (manualItemsTotalEl) manualItemsTotalEl.textContent = money(itemsTotal);
  if (manualTaxTotalEl) manualTaxTotalEl.textContent = money(tax);
  if (manualDeliveryFeeRowEl) manualDeliveryFeeRowEl.classList.toggle("hidden", deliveryFee <= 0);
  if (manualDeliveryFeeTextEl) manualDeliveryFeeTextEl.textContent = money(deliveryFee);
  if (manualGrandTotalTextEl) manualGrandTotalTextEl.textContent = money(grandTotal);
  const discountEl = document.getElementById("manualDiscountTotal");
  if (discountEl) discountEl.textContent = discountAmount ? `-${money(discountAmount)}` : money(0);

  return { itemsTotal, subtotal: itemsTotal, discountAmount, taxableAmount, tax, deliveryFee, grandTotal };
}

function calculateDiscountAmount(subtotal, discount = {}) {
  const type = String(discount.discountType || "").toLowerCase();
  const value = Number(discount.discountValue || 0);
  if (value < 0) return 0;
  if (type === "flat") return Math.min(Number(subtotal || 0), value);
  if (type === "percent") return Number(subtotal || 0) * Math.min(100, value) / 100;
  return Number(discount.discountAmount || 0);
}

function ensureManualDiscountUi() {
  if (document.getElementById("manualDiscountPanel") || !manualGrandTotalTextEl) return;
  manualGrandTotalTextEl.closest(".bill-summary")?.querySelector(".bill-row.total")?.insertAdjacentHTML("beforebegin", `<div class="bill-row"><span>Discount</span><span id="manualDiscountTotal">₹0</span></div>`);
  manualGrandTotalTextEl.closest(".bill-summary")?.insertAdjacentHTML("afterend", `
    <div id="manualDiscountPanel" style="margin-top:12px;padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);">
      <div class="form-row">
        <div class="form-group"><label class="form-label">Discount Type</label><select class="form-select" id="manualDiscountType"><option value="">No discount</option><option value="flat">Flat amount</option><option value="percent">Percentage</option></select></div>
        <div class="form-group"><label class="form-label">Discount Value</label><input class="form-input" id="manualDiscountValue" type="number" min="0" step="0.01" placeholder="0" /></div>
      </div>
      <div class="form-group"><label class="form-label">Discount Reason</label><input class="form-input" id="manualDiscountReason" placeholder="Owner approved" /></div>
      <div class="btn-group"><button class="btn btn-sm btn-primary" id="applyManualDiscountBtn" type="button">Apply Discount</button><button class="btn btn-sm btn-outline" id="removeManualDiscountBtn" type="button">Remove Discount</button></div>
    </div>
  `);
  document.getElementById("applyManualDiscountBtn")?.addEventListener("click", applyManualDiscount);
  document.getElementById("removeManualDiscountBtn")?.addEventListener("click", removeManualDiscount);
}

function applyManualDiscount() {
  if (!isOwnerLike() && !["manager", "cashier"].includes(currentRole())) return alert("Owner access required. Please login with owner account.");
  const type = document.getElementById("manualDiscountType")?.value || "";
  const value = Number(document.getElementById("manualDiscountValue")?.value || 0);
  const subtotal = manualCart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);
  if (!type) return removeManualDiscount();
  if (value < 0) return alert("Discount value cannot be negative.");
  if (type === "flat" && value > subtotal) return alert("Flat discount cannot be greater than subtotal.");
  if (type === "percent" && value > 100) return alert("Percentage discount cannot be greater than 100.");
  if (!confirm(`Apply ${type === "flat" ? money(value) : `${value}%`} discount?`)) return;
  manualDiscount = {
    discountType: type,
    discountValue: value,
    discountReason: document.getElementById("manualDiscountReason")?.value.trim() || "",
    discountBy: currentUser.email || currentUser.name || "admin",
    discountAt: new Date().toISOString()
  };
  renderManualTotals();
  auditLog("discount_applied", manualDiscount);
}

function removeManualDiscount() {
  if (manualDiscount.discountType) auditLog("discount_removed", manualDiscount);
  manualDiscount = { discountType: "", discountValue: 0, discountReason: "" };
  const typeEl = document.getElementById("manualDiscountType");
  const valueEl = document.getElementById("manualDiscountValue");
  const reasonEl = document.getElementById("manualDiscountReason");
  if (typeEl) typeEl.value = "";
  if (valueEl) valueEl.value = "";
  if (reasonEl) reasonEl.value = "";
  renderManualTotals();
}

function manualItemLineId() {
  return `MIL${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeManualCartItem(item = {}) {
  const variantName = String(item.variantName || "").trim();
  const price = Number(item.price || item.variantPrice || item.unitPrice || 0);
  const isAddon = item.isAddon === true || item.isNewAddon === true;
  return {
    id: item.id || item.menuItemId || "",
    menuItemId: item.menuItemId || item.id || "",
    itemId: item.itemId || item.menuItemId || item.id || "",
    itemLineId: item.itemLineId || manualItemLineId(),
    name: item.name || "",
    itemName: item.itemName || item.name || "",
    price,
    unitPrice: Number(item.unitPrice || price),
    qty: Number(item.qty || 1),
    variantName,
    variantPrice: variantName ? Number(item.variantPrice || price) : null,
    hasVariants: item.hasVariants === true || Boolean(variantName),
    isAddon,
    isNewAddon: item.isNewAddon === true || item.isAddon === true,
    seenByKitchen: item.seenByKitchen ?? !isAddon,
    addonBatchId: item.addonBatchId || "",
    addedFrom: item.addedFrom || "",
    addedByPhone: item.addedByPhone || "",
    existingBillItem: item.existingBillItem === true,
    addedAt: item.addedAt || nowIso(),
    kotPrinted: item.kotPrinted === true,
    kotPrintedAt: item.kotPrintedAt || null
  };
}

function manualCartPayload(items = manualCart) {
  return items.map(normalizeManualCartItem);
}

function isAddonOrderItem(item = {}) {
  return item.isAddon === true || item.isNewAddon === true;
}

function updateManualQty(lineId, delta) {
  const found = manualCart.find(x => x.itemLineId === lineId);
  if (!found) return;
  if (found.kotPrinted === true && delta > 0) {
    manualCart.push({
      ...found,
      itemLineId: manualItemLineId(),
      qty: 1,
      addedAt: nowIso(),
      kotPrinted: false,
      kotPrintedAt: null
    });
    renderManualCart();
    return;
  }
  found.qty += delta;
  if (found.qty <= 0) manualCart = manualCart.filter(x => x.itemLineId !== lineId);
  renderManualCart();
}

function addManualItem(id, variantName = "") {
  const item = manualMenuItems.find(x => x.id === id);
  if (!item) return;
  const variant = validMenuVariants(item).find(v => v.name === variantName) || null;
  if (hasMenuVariants(item) && !variant) return;

  const key = `${id}::${variant?.name || ""}`;
  const found = manualCart.find(x => cartKeyForItem(x) === key && x.kotPrinted !== true);
  if (found) found.qty += 1;
  else {
    manualCart.push(makeOrderItemFromMenu(item, variant));
  }
  renderManualCart();
}

/* ---------------------------------------------------------
   SETTLING THE BILL FROM THIS SCREEN

   Hidden entirely until the order is saved. A disabled row
   of buttons on a screen where nothing can yet be settled is
   noise; the row appearing is itself the signal that the
   order now exists.
--------------------------------------------------------- */
function renderManualSettleRow() {
  if (!manualSettleRowEl) return;

  const state = billActionState({
    savedOrderId: editingOrderDocId,
    cartCount: manualCart.length,
    paymentStatus: manualPaymentStatusEl?.value
  });

  manualSettleRowEl.classList.toggle("hidden", !state.saved);
  if (manualPrintBillBtn) manualPrintBillBtn.disabled = !state.canPrint;
  if (manualMarkPaidBtn) {
    manualMarkPaidBtn.disabled = !state.canMarkPaid;
    manualMarkPaidBtn.innerHTML = state.paid
      ? `<i class="fas fa-check"></i> Paid`
      : `<i class="fas fa-indian-rupee-sign"></i> Mark Paid`;
  }
  if (manualMarkUnpaidBtn) manualMarkUnpaidBtn.classList.toggle("hidden", !state.canMarkUnpaid);
}

/**
 * Ask about paper, once the money is already recorded.
 *
 * Resolves false on Escape, on the backdrop and on Cancel, because every way
 * of dismissing this means "no slip" — the payment is saved either way, so
 * the safe default here is the quiet one.
 */
function askPrintBill(summary = "") {
  return new Promise(resolve => {
    document.getElementById("printBillAskModal")?.remove();

    const overlay = document.createElement("div");
    overlay.id = "printBillAskModal";
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.62);z-index:999999;display:flex;align-items:center;justify-content:center;padding:18px;";
    overlay.innerHTML = `
      <div style="width:min(92vw,400px);background:#fff;border-radius:22px;padding:22px;box-shadow:0 20px 60px rgba(0,0,0,.22);">
        <div style="font-size:22px;font-weight:800;margin-bottom:6px;">Payment saved</div>
        <div style="color:#666;font-size:14px;line-height:1.6;margin-bottom:18px;">
          ${escapeHtml(summary)}Print a bill for the customer?
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
          <button type="button" data-print="no" style="border:none;background:#f3f4f6;color:#111;border-radius:14px;padding:14px 10px;font-size:15px;font-weight:800;cursor:pointer;">No, skip</button>
          <button type="button" data-print="yes" style="border:none;background:#111827;color:#fff;border-radius:14px;padding:14px 10px;font-size:15px;font-weight:800;cursor:pointer;">Print bill</button>
        </div>
      </div>`;

    const finish = answer => {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      resolve(answer);
    };
    const onKey = event => { if (event.key === "Escape") finish(false); };

    overlay.addEventListener("click", event => {
      if (event.target === overlay) return finish(false);
      const choice = event.target.closest("[data-print]")?.dataset.print;
      if (choice) finish(choice === "yes");
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    overlay.querySelector('[data-print="yes"]')?.focus();
  });
}

/** Open the printable bill for an order id, reading it fresh if needed. */
async function openBillPreviewFor(orderDocId) {
  let order = (allOrders || []).find(item => item.id === orderDocId);
  if (!order) {
    // The live listener has not caught up yet, which is normal straight
    // after a write. Printing a stale total is worse than one extra read.
    const snap = await getDoc(doc(db, "orders", orderDocId));
    if (!snap.exists()) return showAdminToast("Order not found.", "danger");
    order = { id: snap.id, ...snap.data() };
  }
  fillBillPreview(order);
  billModal?.classList.add("active");
}

function renderManualCart() {
  if (!manualCartListEl) return;

  if (!manualCart.length) {
    manualCartListEl.innerHTML = `
      <div class="empty-state" style="padding:24px 10px;">
        <i class="fas fa-shopping-cart"></i>
        <h4>Cart is empty</h4>
        <p>Select items from the menu</p>
      </div>
    `;
    renderManualTotals();
    return;
  }

  manualCartListEl.innerHTML = manualCart.map(item => `
    <div class="cart-item">
      <div class="cart-item-info">
        <div class="cart-item-name">${escapeHtml(itemDisplayName(item))}</div>
        <div class="cart-item-price">${money(item.price)} each</div>
      </div>

      <div class="cart-qty-control">
        <button class="cart-qty-btn manual-minus" data-line-id="${escapeHtml(item.itemLineId)}">-</button>
        <div class="cart-qty-value">${item.qty}</div>
        <button class="cart-qty-btn manual-plus" data-line-id="${escapeHtml(item.itemLineId)}">+</button>
      </div>

      <div class="cart-item-total">${money(item.price * item.qty)}</div>

      <button class="cart-item-remove manual-remove" data-line-id="${escapeHtml(item.itemLineId)}">
        <i class="fas fa-trash"></i>
      </button>
    </div>
  `).join("");

  manualCartListEl.querySelectorAll(".manual-minus").forEach(btn => {
    btn.addEventListener("click", () => updateManualQty(btn.dataset.lineId || "", -1));
  });

  manualCartListEl.querySelectorAll(".manual-plus").forEach(btn => {
    btn.addEventListener("click", () => updateManualQty(btn.dataset.lineId || "", 1));
  });

  manualCartListEl.querySelectorAll(".manual-remove").forEach(btn => {
    btn.addEventListener("click", () => {
      manualCart = manualCart.filter(item => item.itemLineId !== (btn.dataset.lineId || ""));
      renderManualCart();
    });
  });

  renderManualTotals();
}

function renderManualMenuPicker() {
  if (!manualMenuPickerEl) return;

  if (!manualMenuItems.length) {
    manualMenuPickerEl.innerHTML = `
      <div class="empty-state">
        <i class="fas fa-utensils"></i>
        <h4>No menu items found</h4>
        <p>Add menu items first</p>
      </div>
    `;
    if (manualCategoryTabsEl) manualCategoryTabsEl.innerHTML = "";
    return;
  }

  selectedManualCategory = resolveSelectedCategory(manualMenuItems, selectedManualCategory);

  renderCategoryList(manualCategoryTabsEl, manualMenuItems, selectedManualCategory, category => {
    selectedManualCategory = category;
    renderManualMenuPicker();
  });

  const search = String(manualMenuSearchEl?.value || "");
  const filteredItems = manualMenuItems.filter(item => itemMatches(item, selectedManualCategory, search));

  if (!filteredItems.length) {
    manualMenuPickerEl.innerHTML = `
      <div class="empty-state">
        <i class="fas fa-filter"></i>
        <h4>${search ? "No matching menu items found" : "No items in this category"}</h4>
        <p>${search ? "Clear search or choose another category" : "Choose another category"}</p>
      </div>
    `;
    return;
  }

  manualMenuPickerEl.innerHTML = filteredItems.map(item => `
    <div class="menu-item-card">
      <img
        class="menu-item-img"
        loading="lazy"
        decoding="async"
        src="${escapeHtml(item.imageUrl || item.image || "./assets/menu-placeholder.svg")}"
        alt="${escapeHtml(item.name || "Item")}"
        onerror="this.src='./assets/menu-placeholder.svg'"
      />
      <div class="menu-item-info">
        <div class="menu-item-name">${escapeHtml(item.name)}</div>
        <div class="menu-item-category">${escapeHtml(normalizeCategory(item.category))}</div>
        <div class="menu-item-footer">
          <div class="menu-item-price">${menuPriceLabel(item)}</div>
          ${hasMenuVariants(item)
            ? `<div class="btn-group">${validMenuVariants(item).map(variant => `<button class="btn btn-sm btn-primary manual-add-btn" data-id="${item.id}" data-variant="${escapeHtml(variant.name)}">${escapeHtml(variant.name)}</button>`).join("")}</div>`
            : `<button class="btn btn-sm btn-primary manual-add-btn" data-id="${item.id}">Add</button>`}
        </div>
      </div>
    </div>
  `).join("");

  manualMenuPickerEl.querySelectorAll(".manual-add-btn").forEach(btn => {
    btn.addEventListener("click", () => addManualItem(btn.dataset.id || "", btn.dataset.variant || ""));
  });
}

function resetManualBillForm() {
  if (manualCustomerNameEl) manualCustomerNameEl.value = "";
  if (manualCustomerPhoneEl) manualCustomerPhoneEl.value = "";
  renderTableNumberOptions();
  if (manualPaymentMethodEl) manualPaymentMethodEl.value = "cash";
  if (manualPaymentStatusEl) manualPaymentStatusEl.value = "unpaid";
  [manualDeliveryAddressEl, manualDeliveryLandmarkEl, manualDeliveryPincodeEl, manualDeliveryFeeEl, manualDeliveryRiderEl, manualDeliveryNoteEl, manualPickupTimeEl]
    .forEach(el => { if (el) el.value = ""; });
  manualOrderType = "dine_in";
  applyManualOrderTypeUi();

  manualCart = [];
  editingOrderDocId = null;
  editingOrderPublicId = null;
  manualDiscount = { discountType: "", discountValue: 0, discountReason: "" };
  ["manualDiscountType", "manualDiscountValue", "manualDiscountReason"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });

  if (createManualBillBtn) createManualBillBtn.innerHTML = `<i class="fas fa-check"></i> Create Order`;
  manualUpiQrWrap?.classList.add("hidden");
  setNotice("");
  renderManualCart();
}

async function loadOrderIntoManualBill(orderDocId) {
  if (!canUseOrdering) { alert("Your Basic plan supports digital menu only. Upgrade to Advance to use billing."); return; }
  try {
    const snap = await getDoc(doc(db, "orders", orderDocId));
    if (!snap.exists()) return alert("Order not found.");

    const order = snap.data();

    editingOrderDocId = orderDocId;
    editingOrderPublicId = order.orderId || "";

    if (manualCustomerNameEl) manualCustomerNameEl.value = order.customerName || "";
    if (manualCustomerPhoneEl) manualCustomerPhoneEl.value = order.customerPhone || "";
    manualOrderType = orderTypeOf(order);
    if (manualDeliveryAddressEl) manualDeliveryAddressEl.value = order.deliveryAddress || "";
    if (manualDeliveryLandmarkEl) manualDeliveryLandmarkEl.value = order.landmark || "";
    if (manualDeliveryPincodeEl) manualDeliveryPincodeEl.value = order.postalCode || "";
    if (manualDeliveryFeeEl) manualDeliveryFeeEl.value = Number(order.deliveryFee || 0) ? String(Number(order.deliveryFee)) : "";
    if (manualDeliveryRiderEl) manualDeliveryRiderEl.value = order.deliveryRider || "";
    if (manualDeliveryNoteEl) manualDeliveryNoteEl.value = order.deliveryNote || "";
    if (manualPickupTimeEl) manualPickupTimeEl.value = order.pickupTime || "";
    applyManualOrderTypeUi();
    renderTableNumberOptions(order.tableNo || "01");
    if (manualPaymentMethodEl) manualPaymentMethodEl.value = order.paymentMethod || "cash";
    if (manualPaymentStatusEl) manualPaymentStatusEl.value = order.paymentStatus || "unpaid";

    manualCart = Array.isArray(order.items)
      ? order.items.map(item => {
        const normalized = normalizeManualCartItem(item);
        const isAddon = normalized.isAddon === true || normalized.isNewAddon === true;
        return { ...normalized, existingBillItem: true, seenByKitchen: isAddon ? normalized.seenByKitchen : true, kotPrinted: isAddon ? normalized.kotPrinted : true };
      })
      : [];
    manualDiscount = {
      discountType: order.discountType || "",
      discountValue: Number(order.discountValue || 0),
      discountAmount: Number(order.discountAmount || 0),
      discountReason: order.discountReason || "",
      discountBy: order.discountBy || "",
      discountAt: order.discountAt || null
    };
    const typeEl = document.getElementById("manualDiscountType");
    const valueEl = document.getElementById("manualDiscountValue");
    const reasonEl = document.getElementById("manualDiscountReason");
    if (typeEl) typeEl.value = manualDiscount.discountType || "";
    if (valueEl) valueEl.value = manualDiscount.discountValue || "";
    if (reasonEl) reasonEl.value = manualDiscount.discountReason || "";

    if (createManualBillBtn) createManualBillBtn.innerHTML = `<i class="fas fa-check"></i> Update Order`;

    manualUpiQrWrap?.classList.add("hidden");
    renderManualCart();
    setNotice(`Editing order: ${editingOrderPublicId}`, "info");

    if (typeof window.switchSection === "function") window.switchSection("billing");
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (err) {
    devError("loadOrderIntoManualBill error", err);
    showAdminToast("Could not open this order. Please try again.", "danger");
  }
}

function openManualUpi() {
  const upiId = upiFieldEl?.value.trim() || restaurantSettings.upiId || "";
  if (!upiId) return alert("Save restaurant UPI ID first in settings.");
  if (!manualCart.length) return alert("Select items first.");

  const { grandTotal } = renderManualTotals();
  const refId = editingOrderPublicId || "MANUAL" + Date.now();

  const upiUrl = buildUpiUrl({
    upiId,
    name: restaurantFieldEl?.value.trim() || restaurantSettings.restaurantName || "Restaurant",
    amount: grandTotal,
    orderId: refId
  });

  if (manualUpiQrImg) manualUpiQrImg.src = buildQrUrl(upiUrl);
  manualUpiQrWrap?.classList.remove("hidden");

  if (isMobileDevice()) {
    window.location.href = upiUrl;
  } else {
    setNotice(`Scan QR to collect UPI payment for ${refId}`, "info");
  }
}

function setPrintText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(value ?? "");
}

/** Fills a print row and hides the whole row when there is nothing to print. */
function setPrintRow(rowId, valueId, value) {
  const text = String(value ?? "").trim();
  setPrintText(valueId, text);
  const row = document.getElementById(rowId);
  if (row) row.style.display = text ? "" : "none";
}

function fillKotPreviewFromCart(orderId = "") {
  const now = new Date();
  const restaurantName =
    restaurantFieldEl?.value.trim() ||
    restaurantSettings.restaurantName ||
    "Restaurant";

  const orderType = normalizeOrderType(manualOrderType);
  const tableNo = needsTable(orderType) ? (manualTableNoEl?.value.trim() || "01") : "-";
  const deliveryAddress = orderType === "delivery"
    ? formatDeliveryAddress({
      deliveryAddress: manualDeliveryAddressEl?.value.trim() || "",
      landmark: manualDeliveryLandmarkEl?.value.trim() || "",
      postalCode: manualDeliveryPincodeEl?.value.trim() || ""
    })
    : "";

  if (kotRestaurantNameEl) kotRestaurantNameEl.textContent = restaurantName;
  if (kotNumberEl) kotNumberEl.textContent = orderId || "KOT" + Date.now();
  setPrintText("kotOrderType", orderTypeLabel(orderType));
  // The kitchen needs the address on the ticket that rides with the food.
  setPrintRow("kotDeliveryRow", "kotDeliveryAddress", deliveryAddress);
  if (kotTableEl) kotTableEl.textContent = tableNo;
  if (kotDateEl) kotDateEl.textContent = now.toLocaleDateString();
  if (kotTimeEl) kotTimeEl.textContent = now.toLocaleTimeString();
  if (kotServerEl) kotServerEl.textContent = currentUser.name || "Admin";
  if (kotNotesEl) kotNotesEl.textContent = `Source: Manual Order • ${orderTypeLabel(orderType)}`;

  if (kotItemsEl) {
    kotItemsEl.innerHTML = manualCart.length
      ? manualCart.map(item => `
          <div class="kot-item">
            <span><strong>${item.qty}x</strong> ${escapeHtml(itemDisplayName(item))}</span>
          </div>
        `).join("")
      : "<div>No items</div>";
  }

}

function fillBillPreview(order) {
  order = withEffectiveOrderTotals(order);
  currentBillOrder = order;
  const restaurantName = restaurantFieldEl?.value.trim() || restaurantSettings.restaurantName || "Restaurant";
  const address = addressFieldEl?.value.trim() || restaurantSettings.address || "";
  const phone = phoneFieldEl?.value.trim() || restaurantSettings.phone || "";
  const upiId = upiFieldEl?.value.trim() || restaurantSettings.upiId || "";
  const signature = cleanSettingText(restaurantSettings.restaurantSignatureMessage);
  const footer = cleanSettingText(restaurantSettings.billFooterMessage);

  if (billRestaurantNameEl) billRestaurantNameEl.textContent = restaurantName;
  if (billLogoEl) {
    applyBillLogoSource(cachedLogoForCurrentUrl());
    resolveBillLogoSource().then(applyBillLogoSource).catch(() => applyBillLogoSource(""));
  }
  const gst = String(restaurantSettings.gstNumber || "").trim().toUpperCase();

  if (billAddressEl) billAddressEl.textContent = address;
  if (billGstNumberEl) {
    billGstNumberEl.textContent = gst ? `GSTIN: ${gst}` : "";
    billGstNumberEl.style.display = gst ? "block" : "none";
  }
  if (billPhoneEl) billPhoneEl.textContent = phone;
  if (billSignatureMessageEl) {
    billSignatureMessageEl.textContent = signature;
    billSignatureMessageEl.style.display = signature ? "block" : "none";
  }
  if (billFooterMessageEl) {
    billFooterMessageEl.textContent = footer;
    billFooterMessageEl.style.display = footer ? "block" : "none";
  }
  if (billNumberEl) billNumberEl.textContent = billSerialText(order);
  const billOrderType = orderTypeOf(order);
  setPrintText("billOrderType", orderTypeLabel(billOrderType));
  const billTableRow = document.getElementById("billTableRow");
  if (billTableRow) billTableRow.style.display = needsTable(billOrderType) ? "" : "none";
  setPrintRow("billDeliveryRow", "billDeliveryAddress", billOrderType === "delivery" ? formatDeliveryAddress(order) : "");
  if (billTableEl) billTableEl.textContent = order.tableNo || "-";
  if (billDateEl) billDateEl.textContent = formatDateTime(order.createdAt);
  if (billCustomerEl) billCustomerEl.textContent = displayCustomerName(order);
  if (billContactEl) billContactEl.textContent = displayCustomerPhone(order) || "-";

  if (billItemsEl) {
    billItemsEl.innerHTML = `<div class="thermal-bill-head"><span>Item</span><span>Qty</span><span>Amt</span></div>${thermalBillRows(order.items || []) || "<div class='thermal-item-row'><span>No items</span><span>0</span><span>₹0</span></div>"}`;
  }

  if (billSubtotalEl) billSubtotalEl.textContent = money(order.itemsTotal || 0);
  let billDiscountEl = document.getElementById("billDiscountAmount");
  let billDiscountReasonEl = document.getElementById("billDiscountReason");
  if (!billDiscountEl && billTaxEl) {
    billTaxEl.closest(".bill-row")?.insertAdjacentHTML("beforebegin", `<div class="bill-row" id="billDiscountRow"><span>Discount</span><span id="billDiscountAmount">₹0</span></div><div class="bill-row" id="billDiscountReasonRow" style="display:none"><span>Discount Reason</span><span id="billDiscountReason"></span></div>`);
    billDiscountEl = document.getElementById("billDiscountAmount");
    billDiscountReasonEl = document.getElementById("billDiscountReason");
  }
  if (billDiscountEl) billDiscountEl.textContent = Number(order.discountAmount || 0) ? `-${money(order.discountAmount || 0)}` : money(0);
  if (billDiscountReasonEl) {
    billDiscountReasonEl.textContent = order.discountReason || "";
    document.getElementById("billDiscountReasonRow").style.display = order.discountReason ? "" : "none";
  }
  if (billTaxEl) billTaxEl.textContent = money(order.tax || 0);
  // Without this line a delivery bill's rows would not add up to its total.
  const billFee = Number(order.deliveryFee || 0);
  let billDeliveryFeeEl = document.getElementById("billDeliveryFeeAmount");
  if (!billDeliveryFeeEl && billTotalEl) {
    billTotalEl.closest(".kot-item")?.insertAdjacentHTML("beforebegin", `<div class="kot-item" id="billDeliveryFeeRow"><span>Delivery Fee:</span><span id="billDeliveryFeeAmount">₹0</span></div>`);
    billDeliveryFeeEl = document.getElementById("billDeliveryFeeAmount");
  }
  if (billDeliveryFeeEl) billDeliveryFeeEl.textContent = money(billFee);
  const billDeliveryFeeRow = document.getElementById("billDeliveryFeeRow");
  if (billDeliveryFeeRow) billDeliveryFeeRow.style.display = billFee > 0 ? "" : "none";
  if (billTotalEl) billTotalEl.textContent = money(order.grandTotal || 0);

  if (billPaymentMethodEl) {
    const pm = String(order.paymentMethod || "cash").toLowerCase();
    const pmLabels = {
      cash: "Cash",
      upi: "UPI / Online",
      debit_card: "Debit Card",
      credit_card: "Credit Card"
    };
    const pmLabel = pmLabels[pm] || order.paymentMethod || "Cash";
    const psLabel = String(order.paymentStatus || "unpaid").toLowerCase() === "paid" ? "PAID" : "UNPAID";
    billPaymentMethodEl.innerHTML = `<span>${escapeHtml(pmLabel)}</span><span style="font-weight:800;">${escapeHtml(psLabel)}</span>`;
  }

  const isPaid = String(order.paymentStatus || "").toLowerCase() === "paid";
  const showQr = Boolean(upiId) && (!isPaid || restaurantSettings.showQrOnPaidBills !== false);

  if (billUpiQrSectionEl && billUpiQrImgEl) {
    if (showQr) {
      const grandTotal = Number(order.grandTotal || 0);
      const upiUrl = buildUpiUrl({
        upiId,
        name: restaurantName,
        amount: grandTotal,
        orderId: order.orderId || ""
      });

      billUpiQrImgEl.src = buildQrUrl(upiUrl);
      billUpiQrImgEl.dataset.upi = upiUrl;

      if (billQrUpiIdEl) billQrUpiIdEl.textContent = upiId;
      if (billQrAmountEl) billQrAmountEl.textContent = money(grandTotal);
      if (billQrRestaurantEl) billQrRestaurantEl.textContent = restaurantName;

      billUpiQrSectionEl.style.display = "block";
      if (billUpiMissingEl) billUpiMissingEl.style.display = "none";
      billUpiQrImgEl.style.display = "block";
      billUpiQrImgEl.onclick = () => {
        if (isMobileDevice()) window.location.href = upiUrl;
      };
      billUpiQrImgEl.style.cursor = isMobileDevice() ? "pointer" : "default";
    } else {
      billUpiQrSectionEl.style.display = upiId ? "none" : "block";
      billUpiQrImgEl.style.display = "none";
      if (billUpiMissingEl) billUpiMissingEl.style.display = upiId ? "none" : "block";
    }
  }

  devLog("[Bill UPI QR]", { restaurantId, upiId, billAmount: Number(order.grandTotal || 0), qrGenerated: showQr });

  // Refresh a UPI ID saved elsewhere without changing the order document.
  getDoc(doc(db, "restaurants", restaurantId, "settings", "general")).then(snap => {
    const latest = snap.exists() ? String(snap.data().upiId || "").trim() : "";
    if (latest && latest !== upiId) {
      restaurantSettings = { ...restaurantSettings, upiId: latest };
      if (upiFieldEl) upiFieldEl.value = latest;
      fillBillPreview(order);
    }
  }).catch(() => {});
}

function billDisplayOrderNo(order = {}) {
  return order.displayOrderNo || order.dailyOrderNo || "-";
}

// The serial that prints as "Bill No: 024". Old documents without
// billSerialNumber fall back to their daily order number (which is what the
// bill number effectively was before), then to the order ID — an old bill
// must still open and print, never blank out or throw.
function billSerialText(order = {}) {
  return billDisplayNumber(order);
}

function thermalBillItemRows(items = []) {
  return (items || []).map(item => {
    const qty = Number(item.qty || 0);
    const amount = Number(item.price || 0) * qty;
    return `<div class="item-row"><div class="item-name">${escapeHtml(itemDisplayName(item))}</div><div class="item-qty">${qty}</div><div class="item-amt">${money(amount)}</div></div>`;
  }).join("");
}

function buildThermalBillHtml(order, qrDataUrl = "", logoSrc = "") {
  order = withEffectiveOrderTotals(order);
  const restaurantName = restaurantFieldEl?.value.trim() || restaurantSettings.restaurantName || "Restaurant";
  const address = addressFieldEl?.value.trim() || restaurantSettings.address || "";
  const phone = phoneFieldEl?.value.trim() || restaurantSettings.phone || "";
  const gst = String(restaurantSettings.gstNumber || "").trim().toUpperCase();
  const signature = cleanSettingText(restaurantSettings.restaurantSignatureMessage);
  const footer = cleanSettingText(restaurantSettings.billFooterMessage);
  const isPaid = String(order.paymentStatus || "unpaid").toLowerCase() === "paid";
  const pm = String(order.paymentMethod || "cash").toLowerCase();
  const pmLabels = { cash: "Cash", upi: "UPI", debit_card: "Debit Card", credit_card: "Credit Card" };
  const upiId = upiFieldEl?.value.trim() || restaurantSettings.upiId || "";
  const showQr = Boolean(qrDataUrl && upiId);
  const totalQty = (order.items || []).reduce((sum, item) => sum + Number(item.qty || 0), 0);

  return `<!DOCTYPE html>
<html>
<head>
  <title>Bill</title>
  <style>
    @page{size:80mm auto;margin:0}
    *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    body{margin:0;padding:0;background:#fff;color:#000}
    .thermal-bill{width:72mm;margin:0 auto;padding:2mm;font-family:"Courier New",monospace,Arial,sans-serif;color:#000;background:#fff;font-size:12px;line-height:1.35;font-weight:600}
    .center{text-align:center}.right{text-align:right}.strong{font-weight:900}.muted{font-size:10.5px}
    .logo{display:block!important;width:58px;max-width:58px;max-height:58px;margin:0 auto 6px;object-fit:contain}
    .bill-logo{image-rendering:crisp-edges;filter:grayscale(1) contrast(1.35)}
    .bill-title{font-size:18px;font-weight:900;text-align:center;line-height:1.1;margin:1mm 0 0}
    .bill-signature{font-size:11px;text-align:center;font-style:italic;margin-top:1mm}
    .bill-meta-small{font-size:10.5px;text-align:center;overflow-wrap:anywhere}
    .bill-divider{border-top:1px dashed #000;margin:2mm 0}
    .invoice-title{font-size:13px;font-weight:900;letter-spacing:.08em;text-align:center}
    .detail-row,.sum-row,.pay-row{display:grid;grid-template-columns:22mm 1fr;gap:2mm;margin:.6mm 0}
    .detail-row span:last-child,.sum-row span:last-child,.pay-row span:last-child{text-align:right;overflow-wrap:anywhere}
    .order-no{font-size:16px;font-weight:900;text-align:center;letter-spacing:.08em;margin:1mm 0}
    .item-head,.item-row{display:grid;grid-template-columns:minmax(0,1fr) 11mm 19mm;gap:2mm;align-items:start}
    .item-head{font-weight:900;border-bottom:1px solid #000;padding-bottom:1mm;margin-bottom:1mm}
    .item-row{padding:1mm 0;border-bottom:1px dotted #777;break-inside:avoid}
    .item-name{min-width:0;white-space:normal;overflow-wrap:anywhere;word-break:break-word}
    .item-qty{text-align:center}.item-amt{text-align:right}
    .total-row{font-size:16px;font-weight:900;letter-spacing:.08em}
    .upi-title{font-size:15px;font-weight:900;text-align:center;letter-spacing:.08em;margin:2mm 0 1mm}
    .upi-qr{width:42mm!important;height:42mm!important;padding:4mm!important;background:#fff!important;display:block;margin:2mm auto 1mm!important;object-fit:contain!important;image-rendering:pixelated;image-rendering:crisp-edges}
    .upi-details{font-size:9px;line-height:1.2;text-align:center;word-break:break-all;overflow-wrap:anywhere}
    .footer{font-size:12px;text-align:center;font-weight:800;margin-top:2mm}
    @media print{body{margin:0;padding:0;background:#fff}.thermal-bill{width:72mm;margin:0 auto;padding:2mm}.logo{display:block!important;width:58px;max-width:58px;max-height:58px}.upi-qr{width:42mm!important;height:42mm!important;padding:4mm!important}}
  </style>
</head>
<body>
  <main class="thermal-bill">
    <header class="center">
      ${logoSrc ? `<img class="restaurant-logo bill-logo logo" src="${escapeHtml(logoSrc)}" alt="Restaurant Logo">` : ""}
      <div class="bill-title">${escapeHtml(restaurantName)}</div>
      ${address ? `<div class="bill-meta-small">${escapeHtml(address)}</div>` : ""}
      ${gst ? `<div class="bill-meta-small"><span class="strong">GSTIN:</span> ${escapeHtml(gst)}</div>` : ""}
      ${phone ? `<div class="bill-meta-small"><span class="strong">Phone:</span> ${escapeHtml(phone)}</div>` : ""}
      ${signature ? `<div class="bill-signature">${escapeHtml(signature)}</div>` : ""}
      <div class="bill-divider"></div>
      <div class="invoice-title">TAX INVOICE</div>
      <div class="bill-divider"></div>
    </header>

    <section>
      <div class="detail-row"><span>Bill No:</span><span>${escapeHtml(billSerialText(order))}</span></div>
      <div class="detail-row"><span>Order No:</span><span>${escapeHtml(billDisplayOrderNo(order))}</span></div>
      <div class="detail-row"><span>Table:</span><span>${escapeHtml(order.tableNo || order.tokenNo || "-")}</span></div>
      <div class="detail-row"><span>Date:</span><span>${escapeHtml(formatBillDate(order.createdAt))}</span></div>
      <div class="detail-row"><span>Time:</span><span>${escapeHtml(formatBillTime(order.createdAt))}</span></div>
      <div class="detail-row"><span>Customer:</span><span>${escapeHtml(displayCustomerName(order))}</span></div>
      <div class="detail-row"><span>Contact:</span><span>${escapeHtml(displayCustomerPhone(order) || "-")}</span></div>
      <div class="order-no">Order# ${escapeHtml(billDisplayOrderNo(order))}</div>
    </section>

    <div class="bill-divider"></div>
    <section>
      <div class="item-head"><span>ITEM</span><span class="center">QTY</span><span class="right">AMT</span></div>
      ${thermalBillItemRows(order.items || []) || `<div class="item-row"><div class="item-name">No items</div><div class="item-qty">0</div><div class="item-amt">${money(0)}</div></div>`}
    </section>
    <div class="bill-divider"></div>

    <section>
      <div class="sum-row"><span>Subtotal:</span><span>${money(order.itemsTotal || 0)}</span></div>
      <div class="sum-row"><span>Discount:</span><span>-${money(order.discountAmount || 0)}</span></div>
      ${order.discountReason ? `<div class="sum-row"><span>Reason:</span><span>${escapeHtml(order.discountReason)}</span></div>` : ""}
      <div class="sum-row"><span>Tax:</span><span>${money(order.tax || 0)}</span></div>
      <div class="sum-row total-row"><span>TOTAL:</span><span>${money(order.grandTotal || 0)}</span></div>
      <div class="muted">Total Qty: ${Number(totalQty || 0)}</div>
    </section>
    <div class="bill-divider"></div>

    <section>
      <div class="pay-row"><span>${escapeHtml(pmLabels[pm] || order.paymentMethod || "Cash")}</span><span class="strong">${isPaid ? "PAID" : "UNPAID"}</span></div>
    </section>

    ${showQr ? `<section>
      <div class="upi-title">Scan &amp; Pay</div>
      <img class="upi-qr" src="${qrDataUrl}" alt="UPI QR">
      <div class="upi-details">UPI ID: <strong>${escapeHtml(upiId)}</strong></div>
      <div class="upi-details">Amount: <strong>${money(order.grandTotal || 0)}</strong></div>
      <div class="upi-details">Restaurant: <strong>${escapeHtml(restaurantName)}</strong></div>
    </section>` : ""}

    <div class="bill-divider"></div>
    <footer class="footer">
      ${footer ? `<div>${escapeHtml(footer)}</div>` : ""}
      <div>Visit Again</div>
    </footer>
  </main>
</body>
</html>`;
}

async function createManualBill() {
  if (!canUseOrdering) { alert("Your Basic plan supports digital menu only. Upgrade to Advance to enable ordering and billing."); return; }
  try {
    const customerName = manualCustomerNameEl?.value.trim() || "";
    const customerPhone = manualCustomerPhoneEl?.value.trim() || "";
    const orderType = normalizeOrderType(manualOrderType);
    const tableNo = needsTable(orderType) ? String(manualTableNoEl?.value || "01").trim().padStart(2, "0") : "";
    const paymentMethod = manualPaymentMethodEl?.value || "cash";
    const paymentStatus = manualPaymentStatusEl?.value || "unpaid";

    if (!manualCart.length) return alert("Select at least one menu item.");

    const deliveryAddress = needsDeliveryAddress(orderType) ? (manualDeliveryAddressEl?.value.trim() || "") : "";
    const detailError = validateOrderTypeDetails(orderType, { tableNo, customerPhone, deliveryAddress });
    if (detailError) return alert(detailError);

    const orderTypeFields = {
      orderType,
      orderMode: orderType === "delivery" ? "delivery" : orderType === "takeaway" ? "takeaway" : "table",
      tableNo,
      tableNumber: tableNo || null,
      deliveryAddress,
      landmark: orderType === "delivery" ? (manualDeliveryLandmarkEl?.value.trim() || "") : "",
      postalCode: orderType === "delivery" ? (manualDeliveryPincodeEl?.value.trim() || "") : "",
      deliveryRider: orderType === "delivery" ? (manualDeliveryRiderEl?.value.trim() || "") : "",
      deliveryNote: orderType === "delivery" ? (manualDeliveryNoteEl?.value.trim() || "") : "",
      pickupTime: orderType === "takeaway" ? (manualPickupTimeEl?.value || "") : ""
    };

    const { itemsTotal, subtotal, discountAmount, taxableAmount, tax, deliveryFee, grandTotal } = renderManualTotals();
    const taxPercentSnapshot = taxPercentFromSettings(restaurantSettings);
    let cartItems = manualCartPayload();
    if (editingOrderDocId) {
      const batchId = `ADDON${Date.now()}${Math.random().toString(36).slice(2, 7)}`;
      const addedAt = nowIso();
      cartItems = cartItems.map(item => item.kotPrinted !== true ? {
        ...item,
        quantity: Number(item.quantity || item.qty || 0),
        total: Number(item.price || 0) * Number(item.qty || item.quantity || 0),
        isAddon: true,
        isNewAddon: true,
        seenByKitchen: false,
        addonBatchId: item.addonBatchId || batchId,
        addedAt: item.addedAt || addedAt,
        addedFrom: "staff",
        addedByPhone: customerPhone
      } : item);
    }
    manualCart = cartItems;
    const newKotItems = cartItems.filter(item => item.kotPrinted !== true);
    const wasEditingOrder = Boolean(editingOrderDocId);

    if (editingOrderDocId) {
      const orderRef = doc(db, "orders", editingOrderDocId);
      const oldSnap = await getDoc(orderRef);
      if (!oldSnap.exists()) return alert("Original order not found.");

      const oldData = oldSnap.data();
      const oldStatus = String(oldData.status || "pending").toLowerCase();

      await updateDoc(orderRef, {
        customerName,
        customerPhone,
        ...orderTypeFields,
        deliveryFee,
        items: cartItems,
        itemsText: cartItems.map(i => `${itemDisplayName(i)} x${i.qty}`).join(", "),
        note: "Bill updated by admin",
        paymentStatus,
        paymentMethod,
        grandTotal,
        tax,
        taxPercentSnapshot: Number.isFinite(Number(oldData.taxPercentSnapshot)) ? Number(oldData.taxPercentSnapshot) : taxPercentSnapshot,
        itemsTotal,
        subtotal,
        taxableAmount,
        discountType: manualDiscount.discountType || "",
        discountValue: Number(manualDiscount.discountValue || 0),
        discountAmount,
        discountReason: manualDiscount.discountReason || "",
        discountBy: manualDiscount.discountBy || "",
        discountAt: manualDiscount.discountAt || null,
        paidAmount: paymentStatus === "paid" ? grandTotal : 0,
        remainingAmount: paymentStatus === "paid" ? 0 : grandTotal,
        billClosed: paymentStatus === "paid",
        status: oldData.status || "pending",
        etaMinutes: Number(oldData.etaMinutes || 10),
        etaStartedAt: oldData.etaStartedAt || null,
        hasNewItems: newKotItems.length > 0,
        newlyAddedItems: newKotItems,
        newlyAddedItemsText: newKotItems.map(i => `${itemDisplayName(i)} x${i.qty}`).join(", "),
        newlyAddedNote: "Updated from admin billing",
        kitchenAlertAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        isManualBill: true,
        isManualOrder: oldData.isManualOrder === true,
        source: oldData.source || "manual_admin",
        updatedBy: currentUser.email || currentUser.name || currentUser.uid || ""
      });
      if (newKotItems.length) await auditLog("add_more_items", { orderId: editingOrderPublicId, tableNo, addonCount: newKotItems.length, addedFrom: "admin_open_bill" });

      fillKotPreviewFromCart(editingOrderPublicId || "");
      setNotice(`Order updated: ${editingOrderPublicId}`, "success");
    } else {
      const orderId = "ORD" + Date.now();
      const dailyOrder = await nextDailyOrderMeta();

      await addDoc(collection(db, "orders"), {
        orderId,
        ...dailyOrder,
        restaurantId,
        customerName,
        customerPhone,
        ...orderTypeFields,
        deliveryFee,
        createdBy: currentUser.email || currentUser.name || currentUser.uid || "",
        staffId: currentUser.uid || "",
        items: cartItems,
        itemsText: cartItems.map(i => `${itemDisplayName(i)} x${i.qty}`).join(", "),
        note: "Manual order from admin",
        status: "pending",
        paymentStatus,
        paymentMethod,
        grandTotal,
        tax,
        taxPercentSnapshot,
        itemsTotal,
        subtotal,
        taxableAmount,
        discountType: manualDiscount.discountType || "",
        discountValue: Number(manualDiscount.discountValue || 0),
        discountAmount,
        discountReason: manualDiscount.discountReason || "",
        discountBy: manualDiscount.discountBy || "",
        discountAt: manualDiscount.discountAt || null,
        paidAmount: paymentStatus === "paid" ? grandTotal : 0,
        remainingAmount: paymentStatus === "paid" ? 0 : grandTotal,
        billClosed: false,
        etaMinutes: 10,
        etaStartedAt: null,
        hasNewItems: false,
        newlyAddedItems: [],
        newlyAddedItemsText: "",
        newlyAddedNote: "",
        kitchenAlertAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        isManualBill: true,
        isManualOrder: true,
        source: "manual_admin"
      });

      fillKotPreviewFromCart(orderId);
      setNotice(`Order created and sent to kitchen: Bill No ${dailyOrder.billSerialLabel}`, "success");
    }

    // No reload here. The shared orders listener already delivers this write
    // back (Firestore applies the local change immediately, before the server
    // even acknowledges it), so the order card, the table grid and the
    // dashboard counters update on their own within the same frame.
    if (!wasEditingOrder) setTimeout(() => resetManualBillForm(), 700);
  } catch (err) {
    devError("createManualBill error", err);
    showAdminToast("Could not save this bill. Please check your connection and try again.", "danger");
  }
}

/* =========================================================
   ORDER ACTIONS
========================================================= */
async function handleAdminOrderAction(orderDocId, action) {
  if (!canUseOrdering) { alert("Your Basic plan supports digital menu only. Upgrade to Advance to manage orders."); return; }
  stopAdminAlert();

  try {
    const orderRef = doc(db, "orders", orderDocId);
    const snap = await getDoc(orderRef);
    if (!snap.exists()) {
      alert("Order not found.");
      return;
    }

    const order = snap.data();

    // Defense in depth: a stale browser tab can still render a closed order's
    // action buttons. Block kitchen-workflow transitions server-side too, not
    // just by hiding buttons in renderOrdersList.
    const kitchenWorkflowActions = ["accept", "preparing", "ready", "reject", "add10", "printkot", "printnewkot", "seenupdate", "suggesttime", "readyforpickup", "dispatch", "delivered"];
    if (isOrderWorkflowClosed(order) && kitchenWorkflowActions.includes(action)) {
      showAdminToast("This order is already closed. Its kitchen workflow can no longer be changed.", "danger");
      return;
    }

    const currentEta = Number(order.etaMinutes || 10);
    const currentItems = order.items || [];

    if (action === "accept") {
      const onlineType = String(order.orderType || "").toLowerCase();
      const isScheduledOnline = ["preorder_dine_in", "takeaway", "delivery"].includes(onlineType);
      const payload = {
        status: isScheduledOnline ? "confirmed" : "accepted",
        restaurantConfirmationStatus: "confirmed",
        confirmedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };

      if (!order.etaStartedAt && !isScheduledOnline) payload.etaStartedAt = serverTimestamp();

      await updateDoc(orderRef, payload);
      if (!isScheduledOnline) printKOTFromOrder(order, currentItems);
      adminAcceptedSnapshots.set(orderDocId, buildOrderItemSnapshot(currentItems));
      seenSnapshotMap.set(orderDocId, buildOrderItemSnapshot(currentItems));
      return;
    }

    if (action === "preparing") {
      await updateDoc(orderRef, {
        status: "preparing",
        restaurantConfirmationStatus: order.restaurantConfirmationStatus || "confirmed",
        scheduledPreparationTime: order.scheduledPreparationTime || order.expectedArrivalTime || null,
        etaStartedAt: order.etaStartedAt || serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      return;
    }

    if (action === "ready") {
      await updateDoc(orderRef, {
        status: String(order.orderType || "").toLowerCase() === "delivery" ? "ready_for_dispatch" : String(order.orderType || "").toLowerCase() === "takeaway" ? "ready_for_pickup" : "ready",
        updatedAt: serverTimestamp()
      });
      return;
    }

    if (action === "reject") {
      await updateDoc(orderRef, {
        status: "rejected",
        restaurantConfirmationStatus: "rejected",
        rejectedAt: serverTimestamp(),
        billClosed: true,
        tableHoldExpiresAt: null,
        refundStatus: Number(order.amountPaid || order.paidAmount || 0) > 0 ? "refund_required" : "not_applicable",
        updatedAt: serverTimestamp()
      });
      return;
    }

    if (action === "add10") {
      await updateDoc(orderRef, {
        etaMinutes: currentEta + 10,
        preparationEstimateMinutes: currentEta + 10,
        updatedAt: serverTimestamp()
      });
      return;
    }

    if (action === "suggesttime") {
      const value = prompt("Suggest new expected time (YYYY-MM-DDTHH:mm):", order.expectedArrivalTime || "");
      if (!value) return;
      await updateDoc(orderRef, {
        suggestedArrivalTime: value,
        restaurantConfirmationStatus: "time_suggested",
        updatedAt: serverTimestamp()
      });
      return;
    }

    if (action === "readyforpickup") {
      await updateDoc(orderRef, { status: "ready_for_pickup", updatedAt: serverTimestamp() });
      return;
    }

    if (action === "dispatch") {
      await updateDoc(orderRef, { status: "out_for_delivery", updatedAt: serverTimestamp() });
      return;
    }

    if (action === "delivered") {
      await updateDoc(orderRef, { status: "delivered", billClosed: true, updatedAt: serverTimestamp() });
      return;
    }

    if (action === "printkot") {
      printKOTFromOrder(order, currentItems);
      return;
    }

    if (action === "printnewkot") {
      const itemsToPrint = currentItems.filter(item => isAddonOrderItem(item) && item.kotPrinted !== true);
      if (!itemsToPrint.length) return alert("No new add-on items to print.");
      const printed = printKOTFromOrder(order, itemsToPrint, "NEW ITEMS ONLY");
      if (printed) {
        const printedAt = nowIso();
        await updateDoc(orderRef, {
          items: currentItems.map(item => isAddonOrderItem(item) && item.kotPrinted !== true ? { ...item, kotPrinted: true, kotPrintedAt: printedAt } : item),
          updatedAt: serverTimestamp()
        });
      }
      return;
    }

    if (action === "seenupdate") {
      const oldSnapMap = seenSnapshotMap.get(orderDocId) || buildOrderItemSnapshot(currentItems);
      let deltaItems = [];

      currentItems.forEach(item => {
        const key = String(item.id || item.name || "");
        const oldQty = oldSnapMap.get(key) || 0;
        const newQty = Number(item.qty || 0);

        if (newQty > oldQty) {
          deltaItems.push({
            ...item,
            qty: newQty - oldQty
          });
        }
      });

      if (!deltaItems.length && Array.isArray(order.newlyAddedItems) && order.newlyAddedItems.length) {
        deltaItems = order.newlyAddedItems;
      }

      if (!deltaItems.length) {
        deltaItems = currentItems;
      }

      printKOTFromOrder(order, deltaItems, "NEW ITEMS ADDED");

      seenSnapshotMap.set(orderDocId, buildOrderItemSnapshot(currentItems));

      await updateDoc(orderRef, {
        items: currentItems.map(item => isAddonOrderItem(item) ? { ...item, seenByKitchen: true } : item),
        hasNewItems: false,
        newlyAddedItems: [],
        newlyAddedItemsText: "",
        newlyAddedNote: "",
        updatedAt: serverTimestamp()
      });

      return;
    }
  } catch (err) {
    devError("handleAdminOrderAction error", err);
    showAdminToast("Could not update this order. Please check your connection and try again.", "danger");
  }
}

async function updatePaymentStatus(orderDocId, status, selectedMethod = "cash") {
  if (!canUseOrdering) { alert("Your Basic plan supports digital menu only. Upgrade to Advance to manage payments."); return; }
  if (!orderDocId || paymentUpdateLocks.has(orderDocId)) return false;
  paymentUpdateLocks.add(orderDocId);
  try {
    const orderRef = doc(db, "orders", orderDocId);
    const snap = await getDoc(orderRef);
    if (!snap.exists()) {
      showAdminToast("Order not found.", "danger");
      return false;
    }

    const data = snap.data();
    const effective = withEffectiveOrderTotals(data);
    const grandTotal = Number(effective.grandTotal || 0);
    const currentStatus = String(data.status || "").toLowerCase();

    const payload = {
      paymentStatus: status,
      paymentMethod: status === "paid" ? selectedMethod : (data.paymentMethod || "cash"),
      paidAmount: status === "paid" ? grandTotal : 0,
      remainingAmount: status === "paid" ? 0 : grandTotal,
      updatedAt: serverTimestamp()
    };

    if (status === "paid") {
      payload.billClosed = true;
      payload.paidAt = serverTimestamp();
      if (["pending", "accepted", "preparing", "ready"].includes(currentStatus)) {
        payload.status = "completed";
      } else if (!currentStatus) {
        payload.status = "completed";
      }
    } else {
      payload.billClosed = false;
      if (currentStatus === "completed") {
        payload.status = "ready";
      }
    }

    await updateDoc(orderRef, payload);
    showAdminToast(status === "paid" ? `Bill marked paid by ${selectedMethod.replace("_", " ")}.` : "Bill marked unpaid.", "success");
    renderTablesSection();
    return true;
  } catch (err) {
    devError("updatePaymentStatus error", err);
    showAdminToast("Could not update the payment status. Please try again.", "danger");
    return false;
  } finally {
    paymentUpdateLocks.delete(orderDocId);
  }
}

/* =========================================================
   PAYMENT METHOD PILL
========================================================= */
function getPaymentMethodPill(o) {
  const pm = String(o.paymentMethod || "cash").toLowerCase();

  const methods = {
    cash: { icon: "fa-money-bill-wave", label: "Cash", color: "#16a34a" },
    upi: { icon: "fa-qrcode", label: "UPI / Online", color: "#7c3aed" },
    card: { icon: "fa-credit-card", label: "Card", color: "#2563eb" },
    debit_card: { icon: "fa-credit-card", label: "Debit Card", color: "#2563eb" },
    credit_card: { icon: "fa-credit-card", label: "Credit Card", color: "#dc2626" },
    other: { icon: "fa-circle-dot", label: "Other", color: "#64748b" }
  };

  const m = methods[pm] || {
    icon: "fa-wallet",
    label: o.paymentMethod || "Cash",
    color: "#78716c"
  };

  const paid = String(o.paymentStatus || "").toLowerCase() === "paid";

  return (
    `<span style="display:inline-flex;align-items:center;gap:5px;background:${m.color}18;color:${m.color};padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid ${m.color}30;">` +
    `<i class="fas ${m.icon}" style="font-size:11px;"></i>${m.label}</span>` +
    `<span style="font-size:13px;font-weight:700;color:${paid ? "#16a34a" : "#ef4444"};">${paid ? "PAID" : "UNPAID"}</span>`
  );
}

/* =========================================================
   PRINT KOT DIRECT
========================================================= */
function printItemExtras(item = {}) {
  const groups = [item.addons, item.addOns, item.modifiers, item.customizations, item.variants, item.selectedAddons, item.options];
  return groups.flatMap(group => Array.isArray(group) ? group : []).map(extra => {
    if (typeof extra === "string") return { name: extra, qty: 1, price: 0 };
    return { name: extra?.name || extra?.title || extra?.label || "Customisation", qty: Number(extra?.qty || extra?.quantity || extra?.count || 1), price: Number(extra?.price || extra?.amount || 0) };
  });
}

function thermalKotRows(items = []) {
  return items.map(item => {
    const extras = printItemExtras(item);
    return `<div class="kot-item-row"><div class="kot-item-name">${escapeHtml(itemDisplayName(item))}${extras.map(extra => `<div class="kot-modifier">* ${escapeHtml(String(extra.name))}${extra.qty > 1 ? ` x${extra.qty}` : ""}</div>`).join("")}</div><div class="kot-item-qty">${Number(item.qty || 0)}</div></div>`;
  }).join("");
}

function kotSourceLabel(order = {}) {
  if (isManualOrder(order)) return "Manual Order";
  const source = String(order.source || "").toLowerCase();
  if (["customer_qr", "qr_order", "qr-order", "online_customer", "customer"].includes(source)) return "QR Order";
  return "QR Order";
}

function kotLocationLabel(order = {}) {
  return order.businessMode === "vendor" || order.orderMode === "token" ? "Token" : "Table";
}

function kotLocationValue(order = {}) {
  return order.businessMode === "vendor" || order.orderMode === "token"
    ? (order.tokenNo || `T-${order.tokenNumber || "-"}`)
    : (order.tableNo || "-");
}

function kotPrintCss() {
  return `
    body{margin:0;padding:0;background:#fff;}
    .kot-ticket{width:72mm;margin:0 auto;padding:3mm 2mm;box-sizing:border-box;font-family:"Courier New",monospace;color:#000;background:#fff;font-size:13px;line-height:1.35;font-weight:600;}
    .kot-center{text-align:center;}
    .kot-restaurant{font-size:17px;font-weight:800;text-align:center;word-break:break-word;}
    .kot-title{font-size:15px;font-weight:800;text-align:center;letter-spacing:0.5px;}
    .kot-divider{border-top:1px dashed #000;margin:2mm 0;}
    .kot-label-banner{background:#000;color:#fff;text-align:center;padding:2mm;font-weight:800;margin-bottom:2mm;}
    .kot-row{display:flex;justify-content:space-between;gap:2mm;margin:1mm 0;}
    .kot-label{min-width:20mm;}
    .kot-value{text-align:right;flex:1;word-break:break-word;}
    .kot-items-header,.kot-item-row{display:grid;grid-template-columns:1fr 12mm;column-gap:2mm;align-items:start;}
    .kot-items-header{font-weight:800;text-transform:uppercase;}
    .kot-item-row{padding:1mm 0;break-inside:avoid;}
    .kot-item-name{word-break:break-word;overflow-wrap:anywhere;}
    .kot-modifier{padding-top:1mm;padding-left:3mm;font-size:12px;font-weight:600;}
    .kot-item-qty{text-align:right;font-weight:800;}
    .kot-end{text-align:center;font-size:14px;font-weight:800;margin-top:2mm;}
    @media print{
      @page{size:80mm auto;margin:0;}
      html,body{width:80mm;margin:0!important;padding:0!important;background:#fff!important;}
      .kot-ticket{width:72mm;margin:0 auto;padding:3mm 2mm;box-sizing:border-box;font-family:"Courier New",monospace;color:#000;background:#fff;font-size:13px;line-height:1.35;font-weight:600;}
      .kot-center{text-align:center;}
      .kot-restaurant{font-size:17px;font-weight:800;text-align:center;}
      .kot-title{font-size:15px;font-weight:800;text-align:center;letter-spacing:0.5px;}
      .kot-divider{border-top:1px dashed #000;margin:2mm 0;}
      .kot-row{display:flex;justify-content:space-between;gap:2mm;margin:1mm 0;}
      .kot-label{min-width:20mm;}
      .kot-value{text-align:right;flex:1;word-break:break-word;}
      .kot-items-header,.kot-item-row{display:grid;grid-template-columns:1fr 12mm;column-gap:2mm;align-items:start;}
      .kot-item-name{word-break:break-word;overflow-wrap:anywhere;}
      .kot-item-qty{text-align:right;font-weight:800;}
      .kot-end{text-align:center;font-size:14px;font-weight:800;margin-top:2mm;}
      *{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
    }
  `;
}

function buildKotPrintHtml(order = {}, items = [], label = "") {
  const now = new Date();
  const restaurantName = restaurantFieldEl?.value.trim() || restaurantSettings.restaurantName || "Restaurant";
  const kotNumber = order.kotNo || order.kotNumber || order.orderId || `KOT${Date.now()}`;
  const rows = thermalKotRows(items);
  const kotType = String(label || "").toUpperCase();
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>KOT</title>
  <style>${kotPrintCss()}</style>
</head>
<body>
  <div class="kot-ticket">
    <div class="kot-restaurant">${escapeHtml(restaurantName)}</div>
    <div class="kot-title">KITCHEN ORDER TICKET</div>
    <div class="kot-divider"></div>
    ${label ? `<div class="kot-label-banner">${escapeHtml(label)}</div><div class="kot-row"><span class="kot-label">KOT Type:</span><span class="kot-value">${escapeHtml(kotType)}</span></div>${kotType.includes("NEW") ? `<div class="kot-center" style="font-weight:800;">Add-on KOT</div>` : ""}<div class="kot-divider"></div>` : ""}
    <div class="kot-row"><span class="kot-label">Order No:</span><span class="kot-value">${escapeHtml(billDisplayOrderNo(order))}</span></div>
    <div class="kot-row"><span class="kot-label">KOT #:</span><span class="kot-value">${escapeHtml(kotNumber)}</span></div>
    <div class="kot-row"><span class="kot-label">${escapeHtml(kotLocationLabel(order))}:</span><span class="kot-value">${escapeHtml(kotLocationValue(order))}</span></div>
    <div class="kot-row"><span class="kot-label">Customer:</span><span class="kot-value">${escapeHtml(order.customerName || "-")}</span></div>
    <div class="kot-row"><span class="kot-label">Source:</span><span class="kot-value">${escapeHtml(kotSourceLabel(order))}</span></div>
    <div class="kot-row"><span class="kot-label">Date:</span><span class="kot-value">${escapeHtml(now.toLocaleDateString())}</span></div>
    <div class="kot-row"><span class="kot-label">Time:</span><span class="kot-value">${escapeHtml(now.toLocaleTimeString())}</span></div>
    <div class="kot-divider"></div>
    <div class="kot-items-header"><span>ITEM</span><span class="kot-item-qty">QTY</span></div>
    <div class="kot-divider"></div>
    ${rows || `<div class="kot-item-row"><span class="kot-item-name">No items</span><span class="kot-item-qty">0</span></div>`}
    <div class="kot-divider"></div>
    <div class="kot-end">--- END OF KOT ---</div>
  </div>
</body>
</html>`;
}

function thermalBillRows(items = []) {
  return items.map(item => {
    const qty = Number(item.qty || 0), price = Number(item.price || 0), extras = printItemExtras(item);
    const parent = `<div class="thermal-item-row"><div class="thermal-item-name">${escapeHtml(itemDisplayName(item))}</div><div class="thermal-item-qty">${qty}</div><div class="thermal-item-amount">${money(price * qty)}</div></div>`;
    const modifierRows = extras.map(extra => `<div class="thermal-item-row thermal-modifier-row"><div class="thermal-item-name">↳ ${escapeHtml(String(extra.name))}</div><div class="thermal-item-qty">${extra.qty}</div><div class="thermal-item-amount">${extra.price ? money(extra.price * extra.qty) : ""}</div></div>`).join("");
    return parent + modifierRows;
  }).join("");
}

function printKOTFromOrder(order, itemsToPrint = null, label = "") {
  const items = itemsToPrint || order.items || [];
  const kotHtml = buildKotPrintHtml(order, items, label);
  const autoClose = restaurantSettings.autoClosePrintWindow !== false;

  const win = window.open("", "_blank", "width=360,height=600");
  if (!win) {
    alert("Allow popups to print KOT.");
    return false;
  }

  win.document.open();
  win.document.write(kotHtml);
  win.document.close();
  win.onafterprint = () => { if (autoClose) win.close(); };
  let printStarted = false;
  const startPrint = () => {
    if (printStarted) return;
    printStarted = true;
    win.focus();
    win.print();
    if (autoClose) setTimeout(() => win.close(), 500);
  };

  win.onload = () => {
    setTimeout(startPrint, 300);
  };

  setTimeout(startPrint, 900);
  return true;
}

async function markManualKotItemsPrinted(itemsToMark = []) {
  const printedLineIds = new Set(itemsToMark.map(item => item.itemLineId).filter(Boolean));
  const printedAt = nowIso();
  manualCart = manualCart.map(item => printedLineIds.has(item.itemLineId)
    ? { ...item, kotPrinted: true, kotPrintedAt: printedAt }
    : item);
  renderManualCart();
  if (!editingOrderDocId) return;
  await updateDoc(doc(db, "orders", editingOrderDocId), {
    items: manualCartPayload(),
    hasNewItems: manualCart.some(item => item.kotPrinted !== true),
    newlyAddedItems: manualCart.filter(item => item.kotPrinted !== true),
    newlyAddedItemsText: manualCart.filter(item => item.kotPrinted !== true).map(i => `${itemDisplayName(i)} x${i.qty}`).join(", "),
    updatedAt: serverTimestamp()
  });
}

async function printManualKotItems(mode = "all") {
  if (!manualCart.length) return alert("No items in current bill.");
  if (!editingOrderDocId) {
    const kotOrder = {
      orderId: editingOrderPublicId || `KOT${Date.now()}`,
      tableNo: manualTableNoEl?.value || "01",
      customerName: manualCustomerNameEl?.value.trim() || "",
      source: "manual_admin",
      isManualOrder: true,
      items: manualCart
    };
    printKOTFromOrder(kotOrder, manualCartPayload(), mode === "new" ? "NEW ITEMS ONLY" : "ALL ITEMS");
    return;
  }

  const itemsToPrint = mode === "new"
    ? manualCart.filter(item => item.kotPrinted !== true)
    : manualCart;
  if (!itemsToPrint.length) return alert("No new items to print for KOT. Use Print All Items if needed.");

  const kotOrder = {
    orderId: editingOrderPublicId || `KOT${Date.now()}`,
    tableNo: manualTableNoEl?.value || "01",
    customerName: manualCustomerNameEl?.value.trim() || "",
    source: "manual_admin",
    isManualOrder: true,
    items: manualCart
  };
  const printed = printKOTFromOrder(kotOrder, itemsToPrint, mode === "new" ? "NEW ITEMS ONLY" : "ALL ITEMS");
  if (!printed) return;
  try {
    await markManualKotItemsPrinted(itemsToPrint);
    setNotice(mode === "new" ? "New item KOT printed." : "All item KOT printed.", "success");
  } catch (error) {
    devError("markManualKotItemsPrinted error", error);
    // The print itself succeeded — only the "already printed" flag failed, so
    // say exactly that rather than implying the KOT did not print.
    showAdminToast("KOT printed, but its printed status could not be saved. Please refresh before reprinting.", "warning");
  }
}

/* =========================================================
   ORDER RENDER
========================================================= */
function getFilteredActiveOrders() {
  return allOrders.filter(o => {
    if (selectedOrderFilter === "all") return true;
    if (selectedOrderFilter === "today") return isOrderToday(o);
    if (selectedOrderFilter === "completed") return isOrderCompleted(o);
    return isOrderActive(o);
  });
}

// Handlers are attached ONCE per container and resolve their target from the
// clicked button, so re-rendering a list can never stack duplicate listeners
// (which is what previously made a single click fire an action several times).
function bindOrderListActions(targetEl) {
  if (!targetEl || targetEl.dataset.s2pActionsBound === "true") return;
  targetEl.dataset.s2pActionsBound = "true";
  bindShowMore(targetEl, () => renderOrdersList(targetEl, targetEl === allOrdersListEl ? getFilteredActiveOrders() : dashboardOrdersCache));
  targetEl.addEventListener("click", async event => {
    const paymentBtn = event.target.closest(".payment-btn");
    if (paymentBtn) {
      const orderId = paymentBtn.dataset.id || "";
      if (paymentBtn.dataset.status === "paid") showPaymentMethodModal(orderId);
      else updatePaymentStatus(orderId, "unpaid");
      return;
    }
    const payBillBtn = event.target.closest(".pay-bill-btn");
    if (payBillBtn) return loadOrderIntoManualBill(payBillBtn.dataset.id || "");

    const printBtn = event.target.closest(".print-bill-btn");
    if (printBtn) {
      // Print from the copy already in memory — the live listener keeps it
      // current, so there is nothing to re-read from Firestore here.
      const order = allOrders.find(item => item.id === printBtn.dataset.id);
      if (!order) return;
      fillBillPreview(order);
      billModal?.classList.add("active");
      return;
    }
    const actionBtn = event.target.closest(".admin-order-action");
    if (actionBtn) handleAdminOrderAction(actionBtn.dataset.id || "", actionBtn.dataset.action || "");
  });
}

/**
 * Short destination for the badge on an order card. Delivery and takeaway
 * say so; dine-in keeps the Table/Token wording the counter already knows.
 */
function orderCardDestination(order = {}) {
  const type = orderTypeOf(order);
  if (type === "delivery") return "Delivery";
  if (type === "takeaway") return "Takeaway";
  return orderDestinationText(order);
}

/**
 * The delivery / pickup strip under the customer row. Dine-in orders get
 * nothing, so existing table orders look exactly as they did before.
 */
function orderFulfilmentBlock(order = {}) {
  const type = orderTypeOf(order);
  if (type === "dine_in") return "";

  const phone = displayCustomerPhone(order) || "";
  const fee = Number(order.deliveryFee || 0);
  const rows = [];

  if (type === "delivery") {
    const address = formatDeliveryAddress(order);
    if (address) rows.push(["Address", address]);
    if (order.deliveryNote) rows.push(["Delivery note", order.deliveryNote]);
    if (order.deliveryRider) rows.push(["Rider / partner", order.deliveryRider]);
    if (fee > 0) rows.push(["Delivery fee", money(fee)]);
  } else if (order.pickupTime) {
    rows.push(["Pickup time", order.pickupTime]);
  }
  if (phone) rows.push(["Contact", phone]);

  const callButton = phone
    ? `<a class="btn btn-sm btn-outline" href="tel:${escapeHtml(phone.replace(/[^+\d]/g, ""))}" style="margin-top:8px;display:inline-flex;"><i class="fas fa-phone"></i> Call</a>`
    : "";

  return `
    <div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:${type === "delivery" ? "#eef6ff" : "#f4f1ff"};border:1px solid ${type === "delivery" ? "#c9e0fb" : "#ded6fb"};">
      <div style="font-weight:800;font-size:13px;margin-bottom:6px;color:${type === "delivery" ? "#1d4ed8" : "#5b21b6"};">
        <i class="fas fa-${type === "delivery" ? "motorcycle" : "bag-shopping"}"></i> ${escapeHtml(orderTypeLabel(type))}
      </div>
      ${rows.map(([label, value]) => `<div style="font-size:13px;color:#444;margin-bottom:3px;"><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(value))}</div>`).join("")}
      ${callButton}
    </div>`;
}

function renderOrdersList(targetEl, orders) {
  if (!targetEl) return;
  bindOrderListActions(targetEl);

  if (!orders.length) {
    setHtmlIfChanged(targetEl, `
      <div class="empty-state">
        <i class="fas fa-inbox"></i>
        <h4>No orders found</h4>
        <p>Orders will appear here</p>
      </div>
    `);
    return;
  }

  const windowed = takeWindow(targetEl, orders);
  const html = windowed.visible.map(o => {
    const remaining = getRemainingSeconds(o);
    const hasNewItems = o.hasNewItems === true;
    const workflowClosed = isOrderWorkflowClosed(o);
    const isPaidOrder = String(o.paymentStatus || "").toLowerCase() === "paid";
    const readOnlyOrder = workflowClosed && isPaidOrder;

    return `
      <div class="order-card">
        <div class="order-header">
          <div>
            <div class="order-id">Order No: ${escapeHtml(billDisplayOrderNo(o))}</div>
            <div class="order-time">Order ID: ${escapeHtml(o.orderId || o.id)}</div>
            <div class="order-time">${escapeHtml(formatDateTime(o.createdAt))}</div>
          </div>
          <div class="order-status ${getStatusClass(o.status)}">${escapeHtml(o.businessMode === "vendor" && String(o.status || "").toLowerCase() === "pending" ? "New" : o.status || "pending")}${readOnlyOrder ? " • PAID" : ""}</div>
        </div>

        <div class="order-customer">
          <div class="customer-avatar">${escapeHtml(String(displayCustomerName(o) || "C").charAt(0).toUpperCase())}</div>
          <div class="customer-details">
            <h4>${escapeHtml(displayCustomerName(o))}</h4>
            <span>${escapeHtml(displayCustomerPhone(o) || "-")}</span>
          </div>
          <div class="table-badge">${escapeHtml(orderCardDestination(o))}</div>
        </div>

        ${orderFulfilmentBlock(o)}

        <div class="order-items">
          ${(o.items || []).map(item => `
            <div class="order-item">
              <span><span class="qty">${Number(item.qty || 0)}</span>${escapeHtml(itemDisplayName(item))}</span>
              <span>${money(Number(item.price || 0) * Number(item.qty || 0))}</span>
            </div>
          `).join("")}
        </div>

        ${o.note ? `<div style="margin-top:10px;font-size:13px;color:#555;"><strong>Note:</strong> ${escapeHtml(o.note)}</div>` : ""}

        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding-top:10px;border-top:1px solid var(--gray-200);margin-top:10px;flex-wrap:wrap;">
          <div style="font-size:13px;font-weight:700;">ETA: ${Number(o.etaMinutes || 10)} min</div>
          <div style="font-size:13px;font-weight:800;color:${remaining === null ? "#666" : remaining <= 0 ? "#dc2626" : "#16a34a"};">
            ${remaining === null ? "Not Started" : remaining > 0 ? formatRemaining(remaining) : "Time Over"}
          </div>
        </div>

        ${
          hasNewItems
            ? `
              <div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:#fff7e6;border:1px solid #f4d9a6;">
                <div style="font-weight:800;color:#b96f09;font-size:13px;margin-bottom:6px;">🆕 New items added</div>
                ${o.newlyAddedItemsText ? `<div style="font-size:13px;">${escapeHtml(o.newlyAddedItemsText)}</div>` : ""}
                ${o.newlyAddedNote ? `<div style="font-size:12px;color:#666;margin-top:4px;"><strong>Note:</strong> ${escapeHtml(o.newlyAddedNote)}</div>` : ""}
              </div>
            `
            : ""
        }

        <div class="order-total" style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;">
          <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${getPaymentMethodPill(o)}</span>
          <span style="font-size:18px;font-weight:800;">${money(o.grandTotal || 0)}</span>
        </div>

        <div class="order-actions">
          ${workflowClosed ? "" : `
          <button class="btn btn-outline admin-order-action" data-id="${o.id}" data-action="accept">Accept</button>
          <button class="btn btn-outline admin-order-action" data-id="${o.id}" data-action="preparing">Preparing</button>
          <button class="btn btn-outline admin-order-action" data-id="${o.id}" data-action="ready">Ready</button>
          <button class="btn btn-danger admin-order-action" data-id="${o.id}" data-action="reject">Reject</button>
          <button class="btn btn-outline admin-order-action" data-id="${o.id}" data-action="add10">+10 min</button>
          <button class="btn btn-outline admin-order-action" data-id="${o.id}" data-action="printkot">Print KOT</button>
          ${
            hasNewItems
              ? `<button class="btn btn-outline admin-order-action" data-id="${o.id}" data-action="printnewkot">Print New KOT</button><button class="btn btn-success admin-order-action" data-id="${o.id}" data-action="seenupdate">Seen Update</button>`
              : ""
          }
          `}
        </div>

        <div class="order-actions">
          ${readOnlyOrder ? "" : `
          <button class="btn ${isPaidOrder ? "btn-success" : "btn-outline"} payment-btn"
            data-id="${o.id}" data-status="paid"><i class="fas fa-check"></i> Paid</button>

          <button class="btn ${!isPaidOrder ? "btn-danger" : "btn-outline"} payment-btn"
            data-id="${o.id}" data-status="unpaid"><i class="fas fa-times"></i> Unpaid</button>

          <button class="btn btn-outline pay-bill-btn" data-id="${o.id}"><i class="fas fa-edit"></i> Edit Bill</button>
          <button class="btn btn-primary pay-bill-btn" data-id="${o.id}"><i class="fas fa-plus"></i> Add Items</button>
          `}
          <button class="btn btn-primary print-bill-btn" data-id="${o.id}"><i class="fas fa-print"></i> Print Bill</button>
        </div>
      </div>
    `;
  }).join("");

  // Skips the write entirely when this snapshot did not change what this list
  // shows: no flicker, no lost scroll position, no rebuilt DOM.
  setHtmlIfChanged(targetEl, html + showMoreMarkup(windowed.hidden, windowed.total, "orders"));
}

/* =========================================================
   BEST SELLING
========================================================= */
function renderBestSelling(orders) {
  if (!bestSellingListEl) return;

  const counter = new Map();
  orders.forEach(order => {
    (order.items || []).forEach(item => {
      const key = itemDisplayName(item);
      counter.set(key, (counter.get(key) || 0) + Number(item.qty || 0));
    });
  });

  const arr = [...counter.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);

  if (!arr.length) {
    bestSellingListEl.innerHTML = `
      <div class="empty-state">
        <i class="fas fa-chart-bar"></i>
        <h4>No sales data yet</h4>
        <p>Best selling items will appear here</p>
      </div>
    `;
    return;
  }

  bestSellingListEl.innerHTML = arr.map(([name, qty], index) => {
    const rankClass = index === 0 ? "gold" : index === 1 ? "silver" : index === 2 ? "bronze" : "";
    return `
      <div class="best-selling-item">
        <div class="best-selling-rank ${rankClass}">${index + 1}</div>
        <div class="best-selling-info">
          <div class="best-selling-name">${escapeHtml(name)}</div>
          <div class="best-selling-count">${qty} sold</div>
        </div>
      </div>
    `;
  }).join("");
}

/* =========================================================
   REPORTS
========================================================= */
function filterOrdersByReportType(type, date, month, year, startDate, endDate) {
  return allOrders.filter(order => {
    const day = orderBusinessDate(order);
    if (!day) return false;
    const orderMonth = day.slice(0, 7);
    const orderYear = day.slice(0, 4);
    if (type === "daily") return !date || day === date;
    if (type === "monthly") return !month || orderMonth === month;
    if (type === "yearly") return !year || orderYear === String(year);
    if (type === "custom") return (!startDate || day >= startDate) && (!endDate || day <= endDate);
    return true;
  });
}

function getFilteredReportOrders() {
  const filters = { type: selectedReportType, date: reportDateEl?.value, month: reportMonthEl?.value, year: reportYearEl?.value, startDate: reportStartDateEl?.value, endDate: reportEndDateEl?.value };
  const result = filterOrdersByReportType(filters.type, filters.date, filters.month, filters.year, filters.startDate, filters.endDate);
  devLog("report filter applied", { ...filters, restaurantId, totalOrdersInMemory: allOrders.length, matchedCount: result.length });
  return result;
}

function renderReportSummary(filteredOrders) {
  const effectiveOrders = filteredOrders.map(withEffectiveOrderTotals);
  const grossSales = effectiveOrders.reduce((sum, order) => sum + Number(order.itemsTotal || order.subtotal || order.grandTotal || 0), 0);
  const totalDiscounts = effectiveOrders.reduce((sum, order) => sum + Number(order.discountAmount || 0), 0);
  const totalSales = effectiveOrders.reduce((sum, order) => sum + Number(order.grandTotal || 0), 0);
  const paidOrders = filteredOrders.filter(order => String(order.paymentStatus || "").toLowerCase() === "paid");
  const paidSales = paidOrders.map(withEffectiveOrderTotals).reduce((sum, order) => sum + Number(order.grandTotal || 0), 0);
  const unpaidOrders = filteredOrders.filter(order => String(order.paymentStatus || "").toLowerCase() !== "paid");
  const completed = filteredOrders.filter(order => ["completed", "served"].includes(String(order.status || "").toLowerCase())).length;
  const cancelled = filteredOrders.filter(order => ["cancelled", "rejected"].includes(String(order.status || "").toLowerCase())).length;
  const cards = [
    ["blue", "fa-receipt", "Total Orders", filteredOrders.length], ["green", "fa-indian-rupee-sign", "Gross Sales", money(grossSales)],
    ["orange", "fa-tags", "Total Discounts Given", money(totalDiscounts)], ["green", "fa-wallet", "Net Sales", money(totalSales)],
    ["orange", "fa-wallet", "Paid Sales", money(paidSales)], ["purple", "fa-clock", "Unpaid Orders", unpaidOrders.length],
    ["green", "fa-check-circle", "Completed Orders", completed], ["red", "fa-ban", "Cancelled Orders", cancelled],
    ["blue", "fa-calculator", "Average Order Value", money(filteredOrders.length ? totalSales / filteredOrders.length : 0)]
  ];
  reportSummaryEl.innerHTML = cards.map(([tone, icon, label, value]) => `<div class="stat-card"><div class="stat-icon ${tone}"><i class="fas ${icon}"></i></div><div class="stat-info"><h3>${label}</h3><div class="value">${value}</div></div></div>`).join("");
}

function renderPaymentBreakdown(filteredOrders) {
  const paid = filteredOrders.filter(order => String(order.paymentStatus || "").toLowerCase() === "paid").map(withEffectiveOrderTotals);
  const amountFor = test => paid.filter(order => test(String(order.paymentMethod || "cash").toLowerCase())).reduce((sum, order) => sum + Number(order.grandTotal || 0), 0);
  const unpaid = filteredOrders.filter(order => String(order.paymentStatus || "").toLowerCase() !== "paid").map(withEffectiveOrderTotals).reduce((sum, order) => sum + Number(order.grandTotal || 0), 0);
  const discountTotal = filteredOrders.map(withEffectiveOrderTotals).reduce((sum, order) => sum + Number(order.discountAmount || 0), 0);
  reportPaymentBreakdownEl.innerHTML = [["Cash Sales", amountFor(method => method === "cash")], ["UPI Sales", amountFor(method => method === "upi" || method.includes("upi"))], ["Card Sales", amountFor(method => method.includes("card"))], ["Total Discounts", discountTotal], ["Unpaid Amount", unpaid]].map(([label, value]) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid var(--border);"><span>${label}</span><strong>${money(value)}</strong></div>`).join("");
}

function renderBestSellingReport(filteredOrders) {
  const items = new Map();
  filteredOrders.forEach(order => orderItemsArray(order).forEach(item => {
    const name = itemDisplayName(item || {});
    const current = items.get(name) || { quantity: 0, revenue: 0 };
    current.quantity += Number(item?.qty || 0);
    current.revenue += Number(item?.price || 0) * Number(item?.qty || 0);
    items.set(name, current);
  }));
  const rows = [...items.entries()].sort((a, b) => b[1].quantity - a[1].quantity).slice(0, 8);
  reportBestSellingEl.innerHTML = rows.length ? rows.map(([name, values]) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid var(--border);"><span>${escapeHtml(name)} <small class="muted">${values.quantity} sold</small></span><strong>${money(values.revenue)}</strong></div>`).join("") : `<div class="empty-state" style="padding:12px;"><p>No items sold in this period.</p></div>`;
}

function renderTableWiseReport(filteredOrders) {
  const tables = new Map();
  filteredOrders.forEach(order => {
    const table = order.tableNo || "-";
    const current = tables.get(table) || { count: 0, sales: 0 };
    const effective = withEffectiveOrderTotals(order);
    current.count += 1; current.sales += Number(effective.grandTotal || 0); tables.set(table, current);
  });
  reportTableWiseEl.innerHTML = tables.size ? [...tables.entries()].sort((a,b) => String(a[0]).localeCompare(String(b[0]), undefined, { numeric: true })).map(([table, values]) => `<tr><td>${escapeHtml(table)}</td><td>${values.count}</td><td>${money(values.sales)}</td></tr>`).join("") : `<tr><td colspan="3" class="muted">No table orders found for this period.</td></tr>`;
}

function renderReportRowsError(error) {
  devError("report render failed", error);
  if (!reportRowsEl) return;
  reportRowsEl.innerHTML = `<tr><td colspan="10"><div class="empty-state" style="padding:22px;"><i class="fas fa-triangle-exclamation"></i><h4>Could not load this report period.</h4><p class="muted">Try again, or pick a different period.</p><button type="button" class="btn btn-sm btn-outline" id="reportRetryBtn">Retry</button></div></td></tr>`;
  document.getElementById("reportRetryBtn")?.addEventListener("click", () => renderReportRows());
}

function renderReportRows(filteredOrders = getFilteredReportOrders()) {
  if (!reportRowsEl || !reportSummaryEl) return;
  try {
    renderReportSummary(filteredOrders);
    renderPaymentBreakdown(filteredOrders);
    renderBestSellingReport(filteredOrders);
    renderTableWiseReport(filteredOrders);
    const windowed = takeWindow(reportRowsEl, filteredOrders);
    const rowsHtml = filteredOrders.length ? windowed.visible.map(rawOrder => { const order = withEffectiveOrderTotals(rawOrder); return `<tr><td>${escapeHtml(billDisplayOrderNo(order))}</td><td>${escapeHtml(order.orderId || order.id)}</td><td>${escapeHtml(order.businessDate || order.dailyOrderDate || "-")}</td><td>${escapeHtml(order.customerName || "-")}</td><td>${escapeHtml(order.tableNo || "-")}</td><td>${escapeHtml(orderItemsArray(order).map(item => `${itemDisplayName(item || {})} x${item?.qty ?? 0}`).join(", "))}</td><td><span class="status-badge info">${escapeHtml(order.status || "pending")}</span></td><td><span class="status-badge ${String(order.paymentStatus || "").toLowerCase() === "paid" ? "success" : "warning"}">${escapeHtml(order.paymentStatus || "unpaid")}</span></td><td>${money(order.grandTotal || 0)}${Number(order.discountAmount || 0) ? `<br><small class="muted">Discount ${money(order.discountAmount || 0)}</small>` : ""}</td><td><button class="btn btn-sm btn-outline report-edit-btn" data-id="${order.id}">Edit</button></td></tr>`; }).join("") + showMoreMarkup(windowed.hidden, windowed.total, "orders", true, 10) : `<tr><td colspan="10"><div class="empty-state" style="padding:22px;"><i class="fas fa-inbox"></i><h4>No orders found for selected report period.</h4></div></td></tr>`;
    setHtmlIfChanged(reportRowsEl, rowsHtml);
    bindReportRowActions();
  } catch (error) {
    renderReportRowsError(error);
  }
}

function bindReportRowActions() {
  if (!reportRowsEl || reportRowsEl.dataset.s2pActionsBound === "true") return;
  reportRowsEl.dataset.s2pActionsBound = "true";
  bindShowMore(reportRowsEl, () => renderReportRows());
  reportRowsEl.addEventListener("click", event => {
    const button = event.target.closest(".report-edit-btn");
    if (button) loadOrderIntoManualBill(button.dataset.id || "");
  });
}

function reportLabel() {
  if (selectedReportType === "monthly") return reportMonthEl?.value || "All months";
  if (selectedReportType === "yearly") return reportYearEl?.value || "All years";
  if (selectedReportType === "custom") return `${reportStartDateEl?.value || "Start"} to ${reportEndDateEl?.value || "End"}`;
  return reportDateEl?.value || "All dates";
}

// Renders every row, runs `work`, then restores the on-screen window. Both
// calls are synchronous, so the expanded table is never painted.
function withFullReportRows(work) {
  const filtered = getFilteredReportOrders();
  openWindowFully(reportRowsEl, filtered.length);
  renderReportRows(filtered);
  try {
    return work(filtered);
  } finally {
    resetWindow(reportRowsEl);
    renderReportRows(filtered);
  }
}

function exportReportCSV(filteredOrders = getFilteredReportOrders()) {
  const rows = [["Order No", "Order ID", "Business Date", "Date", "Customer", "Table", "Items", "Status", "Payment", "Method", "Total"], ...filteredOrders.map(rawOrder => { const order = withEffectiveOrderTotals(rawOrder); return [billDisplayOrderNo(order), order.orderId || order.id, order.businessDate || order.dailyOrderDate || "", formatDateOnly(order.createdAt), order.customerName || "", order.tableNo || "", orderItemsArray(order).map(item => `${itemDisplayName(item || {})} x${item?.qty ?? 0}`).join("; "), order.status || "pending", order.paymentStatus || "unpaid", order.paymentMethod || "", Number(order.grandTotal || 0)]; })];
  const csv = rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = `scan2plate-report-${reportLabel().replaceAll(/[^a-z0-9]+/gi, "-")}.csv`;
  link.click(); URL.revokeObjectURL(link.href);
}

function printReport() {
  const report = document.getElementById("section-reports");
  if (!report) return;
  return withFullReportRows(() => printReportDocument(report));
}

function printReportDocument(report) {
  const win = window.open("", "_blank", "width=1100,height=800");
  if (!win) return alert("Allow popups to print the report.");
  win.document.write(`<html><head><title>Scan2Plate Report - ${escapeHtml(reportLabel())}</title><style>body{font-family:Arial;padding:24px;color:#111}table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #ddd;padding:8px;text-align:left}.btn,.tab-pills,#reportFilterInputs{display:none}.stats-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.stat-card,.card{border:1px solid #ddd;padding:12px;margin-bottom:14px}h3{margin:0 0 10px}</style></head><body><h1>Scan2Plate Report</h1><p>${escapeHtml(reportLabel())}</p>${report.innerHTML}</body></html>`);
  win.document.close(); win.focus(); setTimeout(() => win.print(), 300);
}

/* =========================================================
   KOT SECTION
========================================================= */
function renderKotSections() {
  if (!pendingKotListEl || !kotHistoryListEl) return;

  const pendingOrders = allOrders.filter(o => {
    const status = String(o.status || "").toLowerCase();
    const payment = String(o.paymentStatus || "").toLowerCase();
    return ["pending", "accepted", "preparing", "ready"].includes(status) && payment !== "paid";
  });

  const selectedDate = kotHistoryDateEl?.value || "";
  const historyOrders = !selectedDate
    ? allOrders.slice(0, 20)
    : allOrders.filter(o => formatDateOnly(o.createdAt) === selectedDate);

  if (!pendingOrders.length) {
    setHtmlIfChanged(pendingKotListEl, `
      <div class="empty-state">
        <i class="fas fa-print"></i>
        <h4>No Pending KOTs</h4>
        <p>All kitchen orders are done</p>
      </div>
    `);
  } else {
    const kotWindow = takeWindow(pendingKotListEl, pendingOrders);
    setHtmlIfChanged(pendingKotListEl, kotWindow.visible.map(order => `
      <div class="order-card">
        <div class="order-header">
          <div>
            <div class="order-id">${escapeHtml(order.orderId || order.id)}</div>
            <div class="order-time">${order.businessMode === "vendor" ? `Token #${escapeHtml(order.tokenNumber || "-")}` : `Table ${escapeHtml(order.tableNo || "-")}`} • ${escapeHtml(order.customerName || "Customer")}</div>
          </div>
          <button class="btn btn-sm btn-primary kot-print-one" data-id="${order.id}">Print KOT</button>
        </div>

        <div class="order-items">
          ${(order.items || []).map(item => `
            <div class="order-item">
              <span><span class="qty">${Number(item.qty || 0)}</span>${escapeHtml(itemDisplayName(item))}</span>
              <span>${money(Number(item.price || 0) * Number(item.qty || 0))}</span>
            </div>
          `).join("")}
        </div>
      </div>
    `).join("") + showMoreMarkup(kotWindow.hidden, kotWindow.total, "KOTs"));
  }
  bindPendingKotActions();

  if (!historyOrders.length) {
    setHtmlIfChanged(kotHistoryListEl, `
      <div class="empty-state">
        <i class="fas fa-history"></i>
        <h4>No KOT history</h4>
        <p>No orders found for selected date</p>
      </div>
    `);
  } else {
    setHtmlIfChanged(kotHistoryListEl, historyOrders.slice(0, 15).map(order => `
      <div class="order-card">
        <div class="order-header">
          <div>
            <div class="order-id">${escapeHtml(order.orderId || order.id)}</div>
            <div class="order-time">${escapeHtml(formatDateTime(order.createdAt))}</div>
          </div>
          <div class="order-status ${getStatusClass(order.status)}">${escapeHtml(order.status || "pending")}</div>
        </div>
      </div>
    `).join(""));
  }
}

// Delegated once; prints from the copy already in memory instead of a
// per-click getDoc.
function bindPendingKotActions() {
  if (!pendingKotListEl || pendingKotListEl.dataset.s2pActionsBound === "true") return;
  pendingKotListEl.dataset.s2pActionsBound = "true";
  bindShowMore(pendingKotListEl, renderKotSections);
  pendingKotListEl.addEventListener("click", event => {
    const button = event.target.closest(".kot-print-one");
    if (!button) return;
    const order = allOrders.find(item => item.id === button.dataset.id);
    if (order) printKOTFromOrder(order, order.items || []);
  });
}

/* =========================================================
   SNAPSHOT PROCESSOR
========================================================= */
/* ---------------------------------------------------------
   A snapshot used to re-render EVERY section synchronously —
   dashboard, all-orders, best sellers, reports, KOT, tables and
   online orders — even though at most one of them is on screen.
   With a few hundred orders that is hundreds of milliseconds of
   DOM work per write, which is exactly what made the dashboard
   feel like it was constantly reloading.

   Now a hidden section is only marked dirty and re-rendered the
   moment it is opened, and every write goes through
   setHtmlIfChanged so a section whose markup did not actually
   change is left alone (no flicker, no lost scroll position).
--------------------------------------------------------- */
const orderSectionRenderers = {
  dashboard: () => {
    renderOrdersList(orderListEl, dashboardOrdersCache);
    if (!dashboardOrdersCache.length && orderListEl) {
      setHtmlIfChanged(orderListEl, `
        <div class="empty-state">
          <i class="fas fa-inbox"></i>
          <h4>No orders today yet</h4>
          <p>New orders appear here automatically</p>
        </div>
      `);
    }
    renderBestSelling(todayOrdersCache);
  },
  orders: () => renderOrdersList(allOrdersListEl, getFilteredActiveOrders()),
  reports: () => renderReportRows(),
  kot: () => renderKotSections(),
  tables: () => renderTablesSection(),
  "online-orders": () => renderOnlineOrders()
};

const dirtyOrderSections = new Set();
let dashboardOrdersCache = [];
let todayOrdersCache = [];

function isSectionVisible(name) {
  const el = document.getElementById(`section-${name}`);
  return Boolean(el && el.classList.contains("active"));
}

function runSectionRenderer(name) {
  const render = orderSectionRenderers[name];
  if (!render) return;
  // One bad/legacy record in a section must never stop the others — most
  // importantly the live orders and tables views — from updating.
  try {
    render();
  } catch (error) {
    devError(`Section render failed: ${name}`, error);
  }
}

function renderOrderSections() {
  Object.keys(orderSectionRenderers).forEach(name => {
    if (isSectionVisible(name) || name === "dashboard") {
      dirtyOrderSections.delete(name);
      runSectionRenderer(name);
    } else {
      dirtyOrderSections.add(name);
    }
  });
}

// Called when a section is opened: render it immediately if an order update
// arrived while it was hidden.
function flushDirtyOrderSection(name) {
  if (!dirtyOrderSections.has(name)) return;
  dirtyOrderSections.delete(name);
  runSectionRenderer(name);
}
window.scan2plateFlushSection = flushDirtyOrderSection;

function processOrdersSnapshot(orderDocs) {
  allOrders = (orderDocs || [])
    .filter(o => String(o.restaurantId || "") === restaurantId)
    .sort((a, b) => tsToMs(orderCreatedDate(b)) - tsToMs(orderCreatedDate(a)));

  const todayOrders = allOrders.filter(isOrderToday);
  const activeOrders = allOrders.filter(isOrderActive);
  const todayActiveOrders = todayOrders.filter(isOrderActive);
  const completedOrders = todayOrders.filter(isOrderCompleted);
  const paidTodayOrders = todayOrders.filter(isOrderCompleted);

  const amountForMethod = matcher => paidTodayOrders
    .filter(order => matcher(normalizedPaymentMethod(order)))
    .reduce((sum, order) => sum + orderAmount(order), 0);
  const todayRevenue = paidTodayOrders.reduce((sum, o) => sum + orderAmount(o), 0);
  const todayCashCollection = amountForMethod(method => method === "cash" || method.includes("cash"));
  const todayUpiCollection = amountForMethod(method => method === "upi" || method.includes("upi"));
  const todayRazorpayCollection = amountForMethod(method => method.includes("razorpay") || method.includes("online") || method.includes("card"));

  todayOrdersCache = todayOrders;
  dashboardOrdersCache = todayOrders.length ? todayOrders.slice(0, 5) : activeOrders.slice(0, 5);

  // Counters are single text nodes — always cheap, and they must stay live
  // even while the user is looking at another section.
  const setText = (el, value) => { if (el && el.textContent !== value) el.textContent = value; };
  setText(todayOrdersEl, String(todayOrders.length));
  setText(pendingOrdersEl, String(todayActiveOrders.length));
  setText(todayRevenueEl, money(todayRevenue));
  setText(completedOrdersEl, String(completedOrders.length));
  setText(todayCashCollectionEl, money(todayCashCollection));
  setText(todayUpiCollectionEl, money(todayUpiCollection));
  setText(todayRazorpayCollectionEl, money(todayRazorpayCollection));
  setText(pendingOrdersBadgeEl, String(activeOrders.length));

  renderOrderSections();
  markInitialLoadDone();
  devLog("orders snapshot applied", { restaurantId, count: allOrders.length, today: todayOrders.length, active: activeOrders.length });

  try {
    allOrders.filter(order => ["completed", "served"].includes(String(order.status || "").toLowerCase()) && !order.inventoryDeductedAt)
      .forEach(order => deductInventoryForCompletedOrder(order.id));
  } catch (error) {
    devError("deductInventoryForCompletedOrder failed", error);
  }

  try {
    handleRealtimeAdminAlerts(activeOrders);
  } catch (error) {
    devError("handleRealtimeAdminAlerts failed", error);
  }
}

/* =========================================================
   REALTIME LOADER
   One shared listener for the whole dashboard (see
   orders-store.js). admin.js and admin-modules.js used to run
   two separate live queries over the same collection.
========================================================= */
let ordersStoreUnsubscribe = null;

async function loadOrders() {
  try {
    if (ordersStoreUnsubscribe) {
      // Already subscribed: ask the shared store for a fresh stream rather
      // than stacking a second listener on top of the first.
      refreshOrders();
      return;
    }
    devLog("orders subscription started", { uid: auth.currentUser?.uid || null, role: currentUser?.role || null, restaurantId });
    ordersStoreUnsubscribe = subscribeOrders(
      restaurantId,
      processOrdersSnapshot,
      error => markInitialLoadFailed("Unable to load data. Please retry.", error)
    );
  } catch (err) {
    devError("loadOrders error", err);
    markInitialLoadFailed("Unable to load data. Please retry.", err);
  }
}

/* =========================================================
   FILTER BUTTONS
========================================================= */
function bindOrderFilterButtons() {
  document.querySelectorAll("[data-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      selectedOrderFilter = btn.dataset.filter || "all";

      document.querySelectorAll("[data-filter]").forEach(x => x.classList.remove("active"));
      btn.classList.add("active");

      resetWindow(allOrdersListEl);
      renderOrdersList(allOrdersListEl, getFilteredActiveOrders());
    });
  });
}

/* =========================================================
   EVENTS
========================================================= */
logoutBtn?.addEventListener("click", async () => {
  try {
    await signOut(auth);
  } catch (e) {
    console.error(e);
  }

  localStorage.removeItem("scan2plate_user");
  localStorage.removeItem("scan2serve_user");
  localStorage.removeItem("scan2plate_last_restaurant_id");
  window.location.href = "./admin-login.html";
});

// Menu, orders and tables are all live listeners now, so this button only has
// to re-render from data already in memory — instant, and with no visible
// "Refreshing..." state, because nothing is actually being re-fetched.
refreshBtn?.addEventListener("click", () => {
  stopAdminAlert();
  renderMenuManagement();
  renderManualMenuPicker();
  renderOrderSections();
});

saveMenuBtn?.addEventListener("click", () => guardedAction(saveMenuBtn, saveMenuItem, { loadingText: "Saving...", timeoutMs: 25000 }));
deleteMenuBtn?.addEventListener("click", () => guardedAction(deleteMenuBtn, deleteMenuItem, { loadingText: "Deleting...", timeoutMs: 25000 }));
clearMenuFormBtn?.addEventListener("click", clearMenuForm);
bindMenuImageControls();
itemHasVariantsEl?.addEventListener("change", () => setVariantFieldsEnabled(itemHasVariantsEl.checked === true));
menuSearchEl?.addEventListener("input", debounce(renderMenuManagement, 180));
menuFoodTypeFilterEl?.addEventListener("change", renderMenuManagement);
menuPriceFilterEl?.addEventListener("change", renderMenuManagement);
menuMinPriceFilterEl?.addEventListener("input", debounce(renderMenuManagement, 180));
menuMaxPriceFilterEl?.addEventListener("input", debounce(renderMenuManagement, 180));
menuSortFilterEl?.addEventListener("change", renderMenuManagement);
clearMenuSearchBtn?.addEventListener("click", () => {
  if (menuSearchEl) menuSearchEl.value = "";
  if (menuFoodTypeFilterEl) menuFoodTypeFilterEl.value = "all";
  if (menuPriceFilterEl) menuPriceFilterEl.value = "all";
  if (menuMinPriceFilterEl) menuMinPriceFilterEl.value = "";
  if (menuMaxPriceFilterEl) menuMaxPriceFilterEl.value = "";
  if (menuSortFilterEl) menuSortFilterEl.value = "default";
  renderMenuManagement();
});
tableSearchEl?.addEventListener("input", debounce(renderTablesSection, 180));
manualMenuSearchEl?.addEventListener("input", debounce(renderManualMenuPicker, 180));
clearManualMenuSearchBtn?.addEventListener("click", () => {
  if (manualMenuSearchEl) manualMenuSearchEl.value = "";
  renderManualMenuPicker();
});
uploadMenuPdfBtn?.addEventListener("click", () => menuPdfInput?.click());
downloadMenuExcelFormatBtn?.addEventListener("click", downloadMenuExcelFormat);
uploadMenuExcelBtn?.addEventListener("click", () => menuExcelInput?.click());
menuImportPreviewBtn?.addEventListener("click", () => {
  if (menuImportItems.length) renderMenuImportReview();
  else if (menuExcelInput?.files?.[0]) menuExcelInput.dispatchEvent(new Event("change"));
  else alert("Upload Excel menu first.");
});
menuExcelInput?.addEventListener("change", async () => {
  const file = menuExcelInput.files?.[0];
  if (!file) return;
  try {
    if (menuImportStatusEl) menuImportStatusEl.textContent = "Reading Excel menu...";
    menuImportItems = await readMenuExcelFile(file);
    menuImportInvalidCount = 0;
    menuImportWarning = "Review valid/invalid rows before confirming import.";
    renderMenuImportReview();
  } catch (error) {
    console.error("Menu Excel import failed", error);
    menuImportItems = []; menuImportInvalidCount = 0; menuImportWarning = ""; renderMenuImportReview();
    alert("Menu import failed. Please check Excel format and try again.");
  }
});
menuPdfInput?.addEventListener("change", async () => {
  const file = menuPdfInput.files?.[0];
  if (!file) return;
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) { menuPdfInput.value = ""; return alert("Please upload a PDF menu file."); }
  try {
    if (menuImportStatusEl) menuImportStatusEl.textContent = "Reading menu PDF…";
    const extracted = await extractMenuPdf(file);
    if (!extracted.items.length) throw new Error("No menu items detected");
    menuImportItems = extracted.items.map(item => normalizeImportedMenuItem({ ...item, foodType: "veg", available: true, hasVariants: false }));
    menuImportInvalidCount = extracted.invalid;
    menuImportWarning = extracted.headings ? "Some items may need review. Please check category, item name and price before import." : "Category headings were not confidently detected. Please review categories before import.";
    renderMenuImportReview();
  } catch (error) {
    console.error("Menu PDF extraction failed", error);
    menuImportItems = []; menuImportInvalidCount = 0; menuImportWarning = ""; renderMenuImportReview();
    alert("PDF is image based and could not be read accurately. Please use Excel menu upload format.");
  }
});
uploadMenuImageBtn?.addEventListener("click", () => menuImageInput?.click());
menuImageInput?.addEventListener("change", async () => {
  const file = menuImageInput.files?.[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) { menuImageInput.value = ""; return alert("Please upload a JPG, PNG, or WEBP menu image."); }
  try {
    if (menuImportStatusEl) menuImportStatusEl.textContent = "Scanning menu image…";
    const uploadFile = await preparePurchaseBillForUpload(file);
    const form = new FormData();
    form.append("file", uploadFile, uploadFile.name || file.name || "menu.jpg");
    form.append("restaurantId", restaurantId);
    const response = await fetch(`${purchaseBackendUrl()}/api/ocr/scan`, { method: "POST", headers: await purchaseAuthHeaders(), body: form });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) throw new Error(backendOcrErrorDetail(data, "Couldn't confidently read this menu image. Please try a clearer photo or use Excel/PDF upload."));
    const extracted = extractMenuFromOcrText(data.parsedText || "");
    if (!extracted.items.length) throw new Error("Couldn't confidently detect menu items in this image. Please try a clearer, well-lit photo, or use Excel/PDF upload instead.");
    menuImportItems = extracted.items.map(item => normalizeImportedMenuItem({ ...item, foodType: "veg", available: true, hasVariants: false }));
    menuImportInvalidCount = extracted.invalid;
    menuImportWarning = "Detected from image scan — please review category, name and price carefully before import.";
    renderMenuImportReview();
  } catch (error) {
    console.error("Menu image OCR failed", error);
    menuImportItems = []; menuImportInvalidCount = 0; menuImportWarning = ""; renderMenuImportReview();
    alert(error.message || "Couldn't read this menu image. Please try a clearer photo or use Excel/PDF upload.");
  } finally {
    menuImageInput.value = "";
  }
});
importMenuBtn?.addEventListener("click", importReviewedMenuItems);
cancelMenuImportBtn?.addEventListener("click", () => { menuImportItems = []; menuImportInvalidCount = 0; menuImportWarning = ""; if (menuPdfInput) menuPdfInput.value = ""; if (menuExcelInput) menuExcelInput.value = ""; renderMenuImportReview(); });
downloadMenuPdfSampleBtn?.addEventListener("click", downloadSampleMenuPdf);
addInventoryUsageBtn?.addEventListener("click", () => renderInventoryUsageRows([
  ...(inventoryUsageRowsEl ? [...inventoryUsageRowsEl.querySelectorAll(".inventory-usage-row")].map(row => ({
    inventoryItemId: row.querySelector(".usage-item")?.value || "",
    quantity: row.querySelector(".usage-qty")?.value || "",
    unit: row.querySelector(".usage-unit")?.value || ""
  })) : []),
  {}
]));
saveInventoryBtn?.addEventListener("click", () => guardedAction(saveInventoryBtn, saveInventoryItem, { loadingText: "Saving...", timeoutMs: 25000 }));
clearInventoryBtn?.addEventListener("click", clearInventoryForm);
saveAdjustmentBtn?.addEventListener("click", () => guardedAction(saveAdjustmentBtn, saveInventoryAdjustment, { loadingText: "Saving...", timeoutMs: 25000 }));
addTablesBtn?.addEventListener("click", () => guardedAction(addTablesBtn, async () => {
  const addCount = Number(addTablesCountEl?.value || 0);
  if (!Number.isInteger(addCount) || addCount < 1) return alert("Enter the number of tables to add.");
  const currentCount = Math.max(Number(restaurantSettings.tableCount || 20), ...managedTables.map(t => Number(t.tableNo || t.id) || 0), ...getTableOptions().map(Number));
  const tableGate = checkLimitFor("maxTables", currentCount, addCount);
  if (!tableGate.allowed) return alert(tableGate.message);
  const batch = [];
  for (let index = 1; index <= addCount; index++) {
    const tableNo = String(currentCount + index).padStart(2, "0");
    const qrUrl = `${location.origin}/index.html?restaurantId=${encodeURIComponent(restaurantId)}&table=${encodeURIComponent(tableNo)}`;
    batch.push(setDoc(doc(db, "restaurants", restaurantId, "tables", tableNo), { tableNo, active: true, disabled: false, qrUrl, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, { merge: true }));
  }
  await Promise.all(batch);
  const nextCount = currentCount + addCount;
  await setDoc(doc(db, "restaurants", restaurantId, "settings", "general"), { tableCount: nextCount, updatedAt: serverTimestamp() }, { merge: true });
  await setDoc(doc(db, "restaurants", restaurantId), { tableCount: nextCount, updatedAt: serverTimestamp() }, { merge: true });
  restaurantSettings.tableCount = nextCount;
  if (addTablesCountEl) addTablesCountEl.value = "";
  renderTableNumberOptions(); renderTablesSection();
  alert(`${addCount} new table${addCount === 1 ? "" : "s"} added (Table ${String(currentCount + 1).padStart(2,"0")}–${String(nextCount).padStart(2,"0")}).`);
}, { loadingText: "Adding...", timeoutMs: 30000 }));
downloadAllTableQrsBtn?.addEventListener("click", () => {
  const rows = getTableOptions().map(tableNo => [`Table ${tableNo}`, `${location.origin}/index.html?restaurantId=${encodeURIComponent(restaurantId)}&table=${encodeURIComponent(tableNo)}`]);
  const csv = [["Table", "QR Link"], ...rows].map(row => row.map(value => `"${String(value).replaceAll('"','""')}"`).join(",")).join("\n");
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); link.download = `${restaurantId}-table-qr-links.csv`; link.click(); URL.revokeObjectURL(link.href);
});
purchaseBillFileEl?.addEventListener("change", previewPurchaseFile);
scanPurchaseBillBtn?.addEventListener("click", scanPurchaseBill);
rescanPurchaseBillBtn?.addEventListener("click", () => { purchaseReviewEl?.classList.add("hidden"); purchaseBillFileEl?.click(); });
uploadInventoryExcelBtn?.addEventListener("click", () => inventoryExcelInput?.click());
inventoryExcelInput?.addEventListener("change", async () => {
  const file = inventoryExcelInput.files?.[0];
  if (!file) return;
  showPurchaseOcrMessage("");
  try {
    const items = await readInventorySpreadsheetFile(file);
    if (!items.length) throw new Error("No stock rows detected. Check the sheet has Item Name and Quantity columns.");
    reviewedPurchaseFileUrl = "";
    applyPurchaseOcrResult({ items, rawText: "", parseWarnings: [] });
    rescanPurchaseBillBtn?.classList.remove("hidden");
    showPurchaseOcrMessage(`${items.length} row(s) read from the sheet. Review before adding to inventory.`, true);
  } catch (error) {
    console.error("Inventory spreadsheet import failed", error);
    showPurchaseOcrMessage(error.message || "Could not read this Excel/CSV file. Please check the format and try again.");
  } finally {
    inventoryExcelInput.value = "";
  }
});
addPurchaseReviewRowBtn?.addEventListener("click", () => { purchaseReviewRowsEl?.insertAdjacentHTML("beforeend", purchaseReviewRow()); bindPurchaseReviewRowActions(); });
savePurchaseBillBtn?.addEventListener("click", saveReviewedPurchase);

saveSettingsBtn?.addEventListener("click", () => guardedAction(saveSettingsBtn, saveSettings, { loadingText: "Saving...", timeoutMs: 45000, errorMessage: false }));
useCurrentLocationBtn?.addEventListener("click", useAdminCurrentLocation);
restaurantLogoUploadEl?.addEventListener("change", async () => {
  restaurantLogoMarkedForRemoval = false;
  const file = restaurantLogoUploadEl.files?.[0];
  if (!file) return;
  try {
    validateLogoFile(file);
    setSaveSettingsProgress("Compressing logo...", true);
    const compressedFile = await compressLogoFile(file);
    selectedRestaurantLogoFile = compressedFile;
    window.scan2plateSelectedRestaurantLogoFile = compressedFile;
    if (restaurantLogoPreviewObjectUrl) URL.revokeObjectURL(restaurantLogoPreviewObjectUrl);
    restaurantLogoPreviewObjectUrl = URL.createObjectURL(compressedFile);
    setLogoPreview(restaurantLogoPreviewObjectUrl);
    devLog("[Settings Save] logo compressed", {
      originalName: file.name || "",
      originalType: file.type || "",
      originalSize: file.size || 0,
      fileName: compressedFile?.name || "",
      fileType: compressedFile?.type || "",
      fileSize: compressedFile?.size || 0
    });
  } catch (error) {
    selectedRestaurantLogoFile = null;
    window.scan2plateSelectedRestaurantLogoFile = null;
    restaurantLogoUploadEl.value = "";
    devError("Logo upload failed", error);
    alert(logoUploadErrorMessage(error));
  } finally {
    setSaveSettingsProgress("Save Settings", false);
  }
});
removeRestaurantLogoBtn?.addEventListener("click", markRestaurantLogoRemoved);

createManualBillBtn?.addEventListener("click", () => guardedAction(createManualBillBtn, createManualBill, { loadingText: "Saving...", timeoutMs: 30000 }));
manualUpiBtn?.addEventListener("click", openManualUpi);
clearCartBtn?.addEventListener("click", resetManualBillForm);

/* ---- settle the bill without leaving Quick Billing ----
   Paid -> how the money arrived -> print or not. The payment is recorded
   before the print is offered, so a cancelled print dialog or an empty
   paper roll never loses the payment. */
manualMarkPaidBtn?.addEventListener("click", () => {
  if (!editingOrderDocId) return;
  showPaymentMethodModal(editingOrderDocId, {
    onPaid: async method => {
      if (manualPaymentStatusEl) manualPaymentStatusEl.value = "paid";
      if (manualPaymentMethodEl) manualPaymentMethodEl.value = method;
      const { grandTotal } = renderManualTotals();
      if (await askPrintBill(`${money(grandTotal)} by ${paymentMethodLabel(method)}. `)) {
        await openBillPreviewFor(editingOrderDocId);
      }
    }
  });
});

manualMarkUnpaidBtn?.addEventListener("click", () => guardedAction(manualMarkUnpaidBtn, async () => {
  if (!editingOrderDocId) return;
  if (!confirm("Mark this bill unpaid again?")) return;
  if (await updatePaymentStatus(editingOrderDocId, "unpaid")) {
    if (manualPaymentStatusEl) manualPaymentStatusEl.value = "unpaid";
    renderManualSettleRow();
  }
}, { timeoutMs: 20000, errorMessage: false }));

manualPrintBillBtn?.addEventListener("click", () => {
  if (editingOrderDocId) openBillPreviewFor(editingOrderDocId);
});

// The status dropdown and the buttons describe the same fact, so moving
// either one has to repaint the other.
manualPaymentStatusEl?.addEventListener("change", renderManualSettleRow);

/* =========================================================
   CONNECT OFFLINE POS
   ---------------------------------------------------------
   Issues and revokes the device API keys the Scan2Plate
   Billing app authenticates with. The key itself crosses the
   wire once, in the response to the POST that creates it:
   only a SHA-256 of it is stored, so it can never be shown
   again and a copy of the database yields no usable keys.
========================================================= */
async function offlinePosFetch(path, options = {}) {
  const token = await auth.currentUser?.getIdToken();
  const response = await fetch(`${getBackendBaseUrl()}/api/offline-pos/${encodeURIComponent(restaurantId)}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || ""}`, ...(options.headers || {}) }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) throw new Error(body.error || body.message || "Request failed.");
  return body;
}

function setOfflinePosNotice(message, type = "info") {
  const box = document.getElementById("posKeyNotice");
  if (!box) return;
  box.className = `notice-box ${type}${message ? "" : " hidden"}`;
  const span = box.querySelector("span");
  if (span) span.textContent = message;
}

function renderOfflinePosKeys(keys = [], devices = []) {
  const keyRows = document.getElementById("posKeyRows");
  if (keyRows) {
    keyRows.innerHTML = keys.length ? keys.map(key => `
      <tr${key.revoked_at ? ' style="opacity:.5"' : ""}>
        <td>${escapeHtml(key.label || "Device")}</td>
        <td style="font-family:monospace;font-size:12px;">${escapeHtml(key.masked || "—")}</td>
        <td>${escapeHtml(String(key.created_at || "—").slice(0, 10))}</td>
        <td>${key.last_seen_at ? escapeHtml(String(key.last_seen_at).slice(0, 16).replace("T", " ")) : "Never"}</td>
        <td>${key.revoked_at
          ? '<span class="muted">Revoked</span>'
          : `<button class="btn btn-sm btn-danger pos-revoke-btn" data-hash="${escapeHtml(key.hash)}">Revoke</button>`}</td>
      </tr>`).join("") : '<tr><td colspan="5" class="muted">No keys yet. Generate one for each device.</td></tr>';
    keyRows.querySelectorAll(".pos-revoke-btn").forEach(button => {
      button.addEventListener("click", async () => {
        if (!confirm("Revoke this key? The device using it will stop syncing immediately.")) return;
        try {
          await offlinePosFetch(`/keys/${encodeURIComponent(button.dataset.hash)}`, { method: "DELETE" });
          setOfflinePosNotice("Key revoked.", "info");
          loadOfflinePos();
        } catch (error) { setOfflinePosNotice(error.message, "danger"); }
      });
    });
  }

  const deviceRows = document.getElementById("posDeviceRows");
  if (deviceRows) {
    deviceRows.innerHTML = devices.length ? devices.map(device => `
      <tr>
        <td style="font-family:monospace;font-size:12px;">${escapeHtml(device.device_id)}</td>
        <td>${escapeHtml(device.app_version || "—")}</td>
        <td>${device.last_seen_at ? escapeHtml(String(device.last_seen_at).slice(0, 16).replace("T", " ")) : "Never"}</td>
        <td>${Number(device.orders_synced || 0)}</td>
      </tr>`).join("") : '<tr><td colspan="4" class="muted">No device has connected yet.</td></tr>';
  }
}

async function loadOfflinePos() {
  const urlField = document.getElementById("posServerUrl");
  const codeField = document.getElementById("posRestaurantCode");
  if (!urlField || !codeField) return;
  urlField.value = getBackendBaseUrl();
  codeField.value = restaurantId;
  try {
    const data = await offlinePosFetch("/keys");
    codeField.value = data.restaurantCode || restaurantId;
    renderOfflinePosKeys(data.keys || [], data.devices || []);
  } catch (error) {
    setOfflinePosNotice(`Could not load keys: ${error.message}`, "danger");
    renderOfflinePosKeys([], []);
  }
}

window.scan2plateLoadOfflinePos = loadOfflinePos;

document.getElementById("posGenerateKeyBtn")?.addEventListener("click", async () => {
  if (!isOwnerLike()) return alert("Owner access required to generate an API key.");
  try {
    const data = await offlinePosFetch("/keys", {
      method: "POST",
      body: JSON.stringify({ label: prompt("Name this device (e.g. Counter till)", "Offline POS device") || "Offline POS device" })
    });
    const field = document.getElementById("posApiKey");
    if (field) field.value = data.apiKey;
    setOfflinePosNotice(data.notice || "Copy this key now — it cannot be shown again.", "warning");
    loadOfflinePos();
  } catch (error) { setOfflinePosNotice(error.message, "danger"); }
});

document.querySelectorAll("[data-copy]").forEach(button => {
  button.addEventListener("click", async () => {
    const field = document.getElementById(button.dataset.copy);
    if (!field?.value) return;
    try { await navigator.clipboard.writeText(field.value); button.textContent = "Copied"; setTimeout(() => { button.textContent = "Copy"; }, 1400); }
    catch { field.select(); document.execCommand("copy"); }
  });
});

manualOrderTypeTabsEl?.addEventListener("click", event => {
  const button = event.target.closest("[data-order-type]");
  if (!button) return;
  setManualOrderType(button.dataset.orderType);
});
manualDeliveryFeeEl?.addEventListener("input", renderManualTotals);
applyManualOrderTypeUi();

/* ---- fast table picking ---- */
tablePickBtnEl?.addEventListener("click", () => toggleTablePicker());
tablePickGridEl?.addEventListener("click", event => {
  const chip = event.target.closest("[data-pick-table]");
  if (chip) setManualTable(chip.dataset.pickTable, { loadOpenBill: true });
});
tableDecBtn?.addEventListener("click", () => stepManualTable(-1));
tableIncBtn?.addEventListener("click", () => stepManualTable(1));
// Tapping outside closes the picker, so it never covers the cart.
document.addEventListener("click", event => {
  if (!tablePickPanelEl || tablePickPanelEl.classList.contains("hidden")) return;
  if (tablePickPanelEl.contains(event.target) || tablePickBtnEl?.contains(event.target)) return;
  tablePickPanelEl.classList.add("hidden");
});

/* ---- start a no-table order straight from the Tables screen ---- */
document.getElementById("tablesStartTakeawayBtn")?.addEventListener("click", () => startQuickOrder("takeaway"));
document.getElementById("tablesStartDeliveryBtn")?.addEventListener("click", () => startQuickOrder("delivery"));

printKotFromBillingBtn?.addEventListener("click", () => {
  if (!manualCart.length) return alert("No items in current bill.");
  fillKotPreviewFromCart(editingOrderPublicId || "");
  kotModal?.classList.add("active");
});
printKotNewItemsBtn?.addEventListener("click", () => printManualKotItems("new"));
printKotAllItemsBtn?.addEventListener("click", () => printManualKotItems("all"));

printAllKotBtn?.addEventListener("click", () => {
  if (!canUseOrdering) { alert("Your Basic plan supports digital menu only. Upgrade to Advance to use KOT."); return; }
  const activeOrders = allOrders.filter(o => {
    const status = String(o.status || "").toLowerCase();
    const payment = String(o.paymentStatus || "").toLowerCase();
    return ["pending", "accepted", "preparing", "ready"].includes(status) && payment !== "paid";
  });

  activeOrders.forEach(order => {
    printKOTFromOrder(order, order.items || []);
  });
});

const rerenderReportFromFilters = () => { resetWindow(reportRowsEl); renderReportRows(); };
document.querySelectorAll("[data-report-type]").forEach(button => button.addEventListener("click", () => {
  selectedReportType = button.dataset.reportType || "daily";
  document.querySelectorAll("[data-report-type]").forEach(tab => tab.classList.toggle("active", tab === button));
  document.querySelectorAll("[data-report-input]").forEach(input => input.classList.toggle("hidden", input.dataset.reportInput !== selectedReportType));
  rerenderReportFromFilters();
}));
// Wrapped in arrow functions so the browser's Event object (passed automatically by
// addEventListener) never lands in renderReportRows' filteredOrders parameter and
// suppresses its "recompute from current filters" default.
reportDateEl?.addEventListener("change", rerenderReportFromFilters);
reportMonthEl?.addEventListener("change", rerenderReportFromFilters);
reportYearEl?.addEventListener("change", rerenderReportFromFilters);
applyReportRangeBtn?.addEventListener("click", rerenderReportFromFilters);
exportReportBtn?.addEventListener("click", () => exportReportCSV());
printReportBtn?.addEventListener("click", printReport);
kotHistoryDateEl?.addEventListener("change", renderKotSections);

itemCategoryEl?.addEventListener("input", () => {
  renderMenuCategoryHelpers();
  renderMenuSortSelectors();
});

itemInCategorySortEl?.addEventListener("change", () => {
  if (itemSortOrderEl) itemSortOrderEl.value = itemInCategorySortEl.value;
});

document.getElementById("printKotBtn")?.addEventListener("click", () => {
  const kotOrder = {
    orderId: kotNumberEl?.textContent || editingOrderPublicId || `KOT${Date.now()}`,
    tableNo: kotTableEl?.textContent || manualTableNoEl?.value || "01",
    customerName: manualCustomerNameEl?.value.trim() || "",
    source: "manual_admin",
    isManualOrder: true,
    items: manualCart
  };
  printKOTFromOrder(kotOrder, manualCartPayload(), "ALL ITEMS");
});

document.getElementById("printBillBtn")?.addEventListener("click", event => guardedAction(event.currentTarget, async () => {
  const win = window.open("", "_blank", "width=380,height=700");
  if (!win) return alert("Allow popup to print.");
  const order = currentBillOrder;
  if (!order) { win.close(); return alert("Bill order is unavailable."); }
  let logoSrc = await resolveBillLogoSource().catch(() => "");
  if (logoSrc) {
    try {
      await preloadImageSource(logoSrc, 3000);
    } catch (error) {
      devLog("Bill logo preload failed before print; printing text fallback", error);
      logoSrc = "";
    }
  }
  applyBillLogoSource(logoSrc);
  const needsQr = Boolean((upiFieldEl?.value.trim() || restaurantSettings.upiId || "").trim()) &&
    (String(order.paymentStatus || "unpaid").toLowerCase() !== "paid" || restaurantSettings.showQrOnPaidBills !== false);
  let qrDataUrl = "";
  try {
    if (needsQr) qrDataUrl = await billQrAsPngDataUrl();
  } catch (error) {
    console.warn("Bill QR could not be embedded for printing", error);
    if (needsQr) {
      win.close();
      alert("UPI QR could not be generated. Bill was not printed with a blank QR. Check internet connection or UPI settings and try again.");
      return;
    }
  }
  win.document.write(buildThermalBillHtml(order, qrDataUrl, logoSrc));
  win.document.close();
  const images = [...win.document.images].filter(img => img.src);
  let imagesReady = true;
  await Promise.all(images.map(img => waitForImageLoad(img, img.classList.contains("bill-logo") ? 3000 : 8000).catch(error => {
    if (img.classList.contains("bill-logo")) img.remove();
    else throw error;
  }))).catch(error => {
    console.warn("Bill print image was not ready", error);
    imagesReady = false;
    win.close();
    alert("Bill image/QR was not ready for printing. Please try again.");
  });
  if (!imagesReady) return;
  setTimeout(() => {
    win.print();
    win.close();
  }, 500);
}, { loadingText: "Preparing...", timeoutMs: 30000, errorMessage: false }));

window.fillBillPreview = fillBillPreview;

/* =========================================================
   AI HELP ASSISTANT
========================================================= */
const aiHelpQuickIssues = [
  "QR not opening",
  "Order not showing",
  "KOT print issue",
  "Bill print issue",
  "Logo upload issue",
  "OCR bill scan issue",
  "Dashboard showing zero",
  "WhatsApp message issue",
  "Payment issue",
  "Menu item issue",
  "Table status issue"
];
let aiHelpMessages = [];
let aiHelpDiagnostics = {};
let aiHelpLastAnswer = "";
let aiHelpChatDocId = "";

function injectAiHelpStyles() {
  if (document.getElementById("aiHelpAssistantStyles")) return;
  const style = document.createElement("style");
  style.id = "aiHelpAssistantStyles";
  style.textContent = `
    .ai-help-button{position:fixed;right:22px;bottom:22px;z-index:8000;display:inline-flex;align-items:center;gap:8px;min-height:46px;padding:0 16px;border:0;border-radius:999px;background:#e07c1a;color:#fff;font-weight:900;box-shadow:0 16px 40px rgba(224,124,26,.34);cursor:pointer}
    .ai-help-panel{position:fixed;right:22px;bottom:82px;z-index:8001;display:none;width:380px;height:560px;max-height:calc(100vh - 104px);border:1px solid #eadccf;border-radius:18px;background:#fff;box-shadow:0 28px 80px rgba(15,23,42,.24);overflow:hidden}
    .ai-help-panel.open{display:flex;flex-direction:column}.ai-help-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 15px;background:#fff7ed;border-bottom:1px solid #f2dfca}.ai-help-title{font-weight:900;color:#25170d}.ai-help-close{border:0;background:transparent;font-size:20px;cursor:pointer;color:#7c5b42}.ai-help-diagnostics{padding:9px 14px;border-bottom:1px solid #f2eee8;background:#fffbf7;color:#6b5848;font-size:11px;line-height:1.45}
    .ai-help-messages{flex:1;overflow:auto;padding:14px;background:#f8fafc}.ai-help-bubble{max-width:86%;margin:0 0 10px;padding:10px 12px;border-radius:14px;font-size:13px;line-height:1.45;white-space:pre-wrap}.ai-help-bubble.owner{margin-left:auto;background:#e07c1a;color:#fff;border-bottom-right-radius:4px}.ai-help-bubble.ai{margin-right:auto;background:#fff;color:#1f2937;border:1px solid #e5e7eb;border-bottom-left-radius:4px}.ai-help-quick{display:flex;gap:7px;overflow:auto;padding:9px 12px;border-top:1px solid #eee;background:#fff}.ai-help-quick button{white-space:nowrap;border:1px solid #eadccf;border-radius:999px;background:#fff;padding:7px 10px;color:#604733;font-size:11px;font-weight:800;cursor:pointer}.ai-help-form{display:flex;gap:8px;padding:12px;border-top:1px solid #eee;background:#fff}.ai-help-form input{flex:1;min-width:0;border:1px solid #e3d6ca;border-radius:11px;padding:0 11px;font:inherit}.ai-help-form button,.ai-help-ticket{border:0;border-radius:11px;background:#111827;color:#fff;padding:0 13px;font-weight:900;cursor:pointer}.ai-help-ticket{min-height:38px;margin:0 12px 12px;background:#16a34a}.ai-help-ticket:disabled,.ai-help-form button:disabled{opacity:.6;cursor:not-allowed}
    @media(max-width:640px){.ai-help-button{right:14px;bottom:14px}.ai-help-panel{inset:0;width:auto;height:auto;max-height:none;border-radius:0}.ai-help-panel.open{display:flex}}
  `;
  document.head.appendChild(style);
}

function currentAiPageName() {
  return document.getElementById("pageTitle")?.textContent?.trim() || "Admin Dashboard";
}

function aiDiagnosticText(diag = aiHelpDiagnostics) {
  const backend = diag.backendHealth?.ok ? "Yes" : diag.backendHealth?.ok === false ? "No" : "Not checked";
  const ocr = diag.backendHealth?.ocrKeyConfigured ? "Yes" : diag.backendHealth?.ocrKeyConfigured === false ? "No" : "Not checked";
  return `Backend connected: ${backend}\nRestaurant ID found: ${diag.currentRestaurantIdFound ? "Yes" : "No"}\nInternet: ${diag.browserOnline ? "Online" : "Offline"}\nOCR key configured: ${ocr}`;
}

function localAiHelpFallback(message = "") {
  const text = String(message || "").toLowerCase();
  if (text.includes("kot") || text.includes("print")) return "1. Check printer is connected and selected as default.\n2. Allow browser popups.\n3. Use Browser Print Mode in Settings.\n4. Set 80mm paper and scale 100%.\n5. Try again, then create a support ticket if it still fails.";
  if (text.includes("ocr") || text.includes("scan")) return "1. Test OCR Connection in Settings.\n2. Check Backend URL.\n3. Use a clear bill image/PDF.\n4. If OCR key is missing, add OCR_SPACE_API_KEY on backend.\n5. Create a support ticket with the exact OCR error.";
  if (text.includes("dashboard") || text.includes("zero")) return "1. Dashboard shows today's business data.\n2. Check Daily Order Number Reset Time.\n3. Open Live Orders > All for older orders.\n4. Refresh once.\n5. Create a support ticket if counts remain wrong.";
  if (text.includes("qr")) return "1. Confirm QR has correct restaurantId and table number.\n2. Open link in incognito.\n3. Check restaurant plan/status is active.\n4. Confirm menu items are active.\n5. Create a support ticket with the QR link.";
  return "1. Refresh the page and check internet.\n2. Confirm you are logged in to the correct restaurant.\n3. Check Backend URL in Settings if this uses OCR, WhatsApp, or logo upload.\n4. Try the action again and note the exact error.\n5. Create a support ticket if it continues.";
}

async function collectAiDiagnostics() {
  const diagnostics = {
    backendUrlConfigured: Boolean((backendUrlFieldEl?.value || restaurantSettings.backendUrl || "").trim()),
    currentRestaurantIdFound: Boolean(restaurantId),
    firebaseConnected: Boolean(db),
    browserOnline: navigator.onLine,
    currentPage: currentAiPageName(),
    popupAllowedMaybe: "Unknown",
    localStorageRestaurantId: localStorage.getItem("scan2plate_last_restaurant_id") || "",
    planStatus: restaurantSettings.subscriptionStatus || restaurantSettings.status || currentRestaurantPlan || "",
    timestamp: new Date().toISOString()
  };
  try {
    const backendUrl = purchaseBackendUrl();
    diagnostics.backendHealth = await withTimeout(
      fetch(`${backendUrl}/api/health`, { cache: "no-store" }).then(response => response.json()),
      6000,
      "Backend health check timed out"
    );
  } catch (error) {
    diagnostics.backendHealth = { ok: false, error: error.message || String(error) };
  }
  aiHelpDiagnostics = diagnostics;
  return diagnostics;
}

function renderAiHelpMessages() {
  const list = document.getElementById("aiHelpMessages");
  const diagnosticBox = document.getElementById("aiHelpDiagnostics");
  if (diagnosticBox) diagnosticBox.textContent = aiDiagnosticText();
  if (!list) return;
  list.innerHTML = aiHelpMessages.map(message => `<div class="ai-help-bubble ${message.role === "owner" ? "owner" : "ai"}">${escapeHtml(message.text)}</div>`).join("");
  list.scrollTop = list.scrollHeight;
}

async function saveAiHelpChatHistory() {
  const payload = {
    restaurantId,
    messages: aiHelpMessages.slice(-20),
    updatedAt: serverTimestamp()
  };
  try {
    if (aiHelpChatDocId) await updateDoc(doc(db, "aiHelpChats", aiHelpChatDocId), payload);
    else {
      const created = await addDoc(collection(db, "aiHelpChats"), { ...payload, createdAt: serverTimestamp() });
      aiHelpChatDocId = created.id;
    }
  } catch (error) {
    console.warn("AI help chat history save failed", error);
  }
}

async function askAiHelp(messageText) {
  const text = String(messageText || "").trim();
  if (!text) return;
  const sendBtn = document.getElementById("aiHelpSendBtn");
  const input = document.getElementById("aiHelpInput");
  aiHelpMessages.push({ role: "owner", text, at: new Date().toISOString() });
  aiHelpMessages.push({ role: "ai", text: "AI is checking...", at: new Date().toISOString(), loading: true });
  renderAiHelpMessages();
  if (input) input.value = "";
  if (sendBtn) sendBtn.disabled = true;
  const diagnostics = await collectAiDiagnostics();
  try {
    const backendUrl = purchaseBackendUrl();
    const aiToken = await auth.currentUser?.getIdToken();
    const response = await withTimeout(fetch(`${backendUrl}/api/ai/help`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(aiToken ? { Authorization: `Bearer ${aiToken}` } : {}) },
      body: JSON.stringify({
        restaurantId,
        pageName: currentAiPageName(),
        userMessage: text,
        recentError: diagnostics.backendHealth?.error || "",
        appContext: {
          restaurantId,
          restaurantName: restaurantSettings.restaurantName || restaurantFieldEl?.value || "",
          pageName: currentAiPageName(),
          planType: currentRestaurantPlan,
          backendHealthStatus: diagnostics.backendHealth?.ok === true,
          storageBucketStatus: diagnostics.backendHealth?.storageBucket || "",
          ocrConnected: diagnostics.backendHealth?.ocrKeyConfigured === true,
          lastActionName: "AI Help Assistant"
        },
        diagnostics
      })
    }), 15000, "AI Help request timed out");
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
      const error = new Error(result.error || `HTTP ${response.status}`);
      error.dailyLimit = response.status === 429;
      throw error;
    }
    aiHelpMessages = aiHelpMessages.filter(message => !message.loading);
    aiHelpLastAnswer = result.answer || "I could not generate an answer. Please create a support ticket.";
    aiHelpMessages.push({ role: "ai", text: `${aiDiagnosticText(diagnostics)}\n\n${aiHelpLastAnswer}`, at: new Date().toISOString() });
  } catch (error) {
    aiHelpMessages = aiHelpMessages.filter(message => !message.loading);
    aiHelpLastAnswer = error.dailyLimit
      ? "Daily AI help limit reached. Please create support ticket."
      : `AI service is temporarily unavailable. Here is a standard troubleshooting guide.\n\n${localAiHelpFallback(text)}`;
    aiHelpMessages.push({ role: "ai", text: `${aiDiagnosticText(diagnostics)}\n\n${aiHelpLastAnswer}`, at: new Date().toISOString() });
  } finally {
    if (sendBtn) sendBtn.disabled = false;
    renderAiHelpMessages();
    saveAiHelpChatHistory();
  }
}

async function createAiSupportTicket() {
  const button = document.getElementById("aiHelpTicketBtn");
  const problemText = [...aiHelpMessages].reverse().find(message => message.role === "owner")?.text || document.getElementById("aiHelpInput")?.value || "";
  if (!String(problemText).trim()) return alert("Please type the problem first.");
  try {
    if (button) { button.disabled = true; button.textContent = "Creating ticket..."; }
    const diagnostics = Object.keys(aiHelpDiagnostics).length ? aiHelpDiagnostics : await collectAiDiagnostics();
    await addDoc(collection(db, "supportTickets"), {
      restaurantId,
      restaurantName: restaurantSettings.restaurantName || restaurantFieldEl?.value || restaurantId,
      ownerEmail: currentUser.email || currentUser.adminEmail || restaurantSettings.adminEmail || "",
      ownerPhone: restaurantSettings.phone || phoneFieldEl?.value || currentUser.phone || "",
      pageName: currentAiPageName(),
      problemText: String(problemText).trim(),
      aiAnswer: aiHelpLastAnswer || "",
      diagnostics,
      status: "open",
      priority: "normal",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    aiHelpMessages.push({ role: "ai", text: "Support ticket created. Our team will contact you soon.", at: new Date().toISOString() });
    renderAiHelpMessages();
    saveAiHelpChatHistory();
  } catch (error) {
    devError("createAiSupportTicket failed", error);
    alert("Could not create the support ticket. Please try again in a moment.");
  } finally {
    if (button) { button.disabled = false; button.textContent = "Create Support Ticket"; }
  }
}

function mountAiHelpAssistant() {
  if (document.getElementById("aiHelpButton")) return;
  injectAiHelpStyles();
  const root = document.createElement("div");
  root.innerHTML = `
    <button class="ai-help-button" id="aiHelpButton" type="button"><i class="fas fa-comments"></i> AI Help</button>
    <section class="ai-help-panel" id="aiHelpPanel" aria-label="Scan2Plate AI Help Assistant">
      <div class="ai-help-head"><div class="ai-help-title">Scan2Plate AI Help Assistant</div><button class="ai-help-close" id="aiHelpCloseBtn" type="button">×</button></div>
      <div class="ai-help-diagnostics" id="aiHelpDiagnostics">Diagnostics will appear after first question.</div>
      <div class="ai-help-messages" id="aiHelpMessages"></div>
      <div class="ai-help-quick">${aiHelpQuickIssues.map(issue => `<button type="button" data-ai-issue="${escapeHtml(issue)}">${escapeHtml(issue)}</button>`).join("")}</div>
      <form class="ai-help-form" id="aiHelpForm"><input id="aiHelpInput" placeholder="Type your problem..." autocomplete="off" /><button id="aiHelpSendBtn" type="submit">Send</button></form>
      <button class="ai-help-ticket" id="aiHelpTicketBtn" type="button">Create Support Ticket</button>
    </section>
  `;
  document.body.appendChild(root);
  aiHelpMessages = [{ role: "ai", text: "Namaste! Tell me what is not working in Scan2Plate, or choose a quick issue below.", at: new Date().toISOString() }];
  renderAiHelpMessages();
  document.getElementById("aiHelpButton")?.addEventListener("click", async () => {
    document.getElementById("aiHelpPanel")?.classList.toggle("open");
    if (!Object.keys(aiHelpDiagnostics).length) {
      await collectAiDiagnostics();
      renderAiHelpMessages();
    }
  });
  document.getElementById("aiHelpCloseBtn")?.addEventListener("click", () => document.getElementById("aiHelpPanel")?.classList.remove("open"));
  document.getElementById("aiHelpForm")?.addEventListener("submit", event => {
    event.preventDefault();
    askAiHelp(document.getElementById("aiHelpInput")?.value || "");
  });
  document.querySelectorAll("[data-ai-issue]").forEach(button => button.addEventListener("click", () => askAiHelp(button.dataset.aiIssue || "")));
  document.getElementById("aiHelpTicketBtn")?.addEventListener("click", createAiSupportTicket);
}

/* =========================================================
   INIT
========================================================= */
updateUserCard();
ensureManualDiscountUi();
ensureStaffManagementUi();
ensureOnlineOrdersUi();
applyStaffPermissions();
mountAiHelpAssistant();
renderTableNumberOptions("01");
bindOrderFilterButtons();
if (reportDateEl && !reportDateEl.value) reportDateEl.value = todayDateStr();
if (reportMonthEl && !reportMonthEl.value) reportMonthEl.value = todayDateStr().slice(0, 7);
if (reportYearEl && !reportYearEl.value) reportYearEl.value = todayDateStr().slice(0, 4);

startInitialLoadTimeout("Admin Dashboard");

// Wait for Firebase Auth to finish restoring its persisted session before
// issuing any Firestore query. Without this, the very first request (on a
// cold load / slow network) can race ahead of the ID token and come back
// permission-denied even for a valid, logged-in user.
await auth.authStateReady();
devLog("Firebase Auth session restored", { uid: auth.currentUser?.uid || null, restaurantId });
if (!auth.currentUser) {
  console.error("Admin Dashboard: no Firebase Auth session after restore; treating login as stale.");
  localStorage.removeItem("scan2plate_user");
  localStorage.removeItem("scan2serve_user");
  alert("Your session has expired. Please login again.");
  window.location.href = "./admin-login.html";
  throw new Error("Firebase Auth session missing");
}

try {
  const subscriptionBlocked = await withTimeout(checkRestaurantSubscription(), 15000, "Subscription check timed out");
  setInterval(checkRestaurantSubscription, 5 * 60 * 1000);

  if (!subscriptionBlocked) {
    await withTimeout(loadSettings(), 20000, "Settings load timed out");
    ensureOnlineOrderSettingsUi();
    // Subscription panel, the plans for THIS business type, and the offer
    // popup. Imported lazily and not awaited, so a slow plan read can never
    // delay the dashboard itself.
    import("./business-subscription.js?v=s2p-4b00a4bc9340").then(module => module.mountBusinessSubscription({
      businessId: restaurantId,
      businessType: restaurantSettings.businessType || currentUser.businessType || "restaurant",
      businessName: restaurantSettings.restaurantName || "",
      email: currentUser.email || "",
      phone: restaurantSettings.phone || ""
    })).catch(error => devError("subscription panel failed to mount", error));
    mountSafeReset({ restaurantId, role: currentUser.role, host: document.getElementById("section-settings"), panelName: "Restaurant Admin", defaultTableReset: true });
    if (["admin", "owner"].includes(String(currentUser.role || "").toLowerCase())) {
      const quickActions = document.querySelector(".quick-actions");
      if (quickActions && !document.getElementById("quickResetDataBtn")) { const button=document.createElement("div"); button.id="quickResetDataBtn"; button.className="quick-action"; button.innerHTML="<i class=\"fas fa-triangle-exclamation\"></i>Reset Data"; button.addEventListener("click",()=>{document.querySelector('.nav-item[data-section="settings"]')?.click(); document.getElementById("safeResetZone")?.scrollIntoView({behavior:"smooth"});}); quickActions.append(button); }
    }
    await withTimeout(loadMenuData(), 20000, "Menu load timed out");
    startInventoryListeners();
    registerCleanup(onSnapshot(
      collection(db, "restaurants", restaurantId, "tables"),
      snap => {
        managedTables = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderTableNumberOptions();
        renderTablesSection();
      },
      error => {
        devError("tables listener error", { code: error?.code, message: error?.message, restaurantId });
        showLoadingNotice("Unable to load data. Please retry.", error);
      }
    ));
    renderMenuManagement();
    renderManualMenuPicker();
    renderManualCart();
    await withTimeout(loadOrders(), 20000, "Orders load timed out");
  } else {
    markInitialLoadDone();
  }
} catch (error) {
  devError("Admin startup failed", { code: error?.code, message: error?.message, restaurantId });
  markInitialLoadFailed("Unable to load data. Please retry.", error);
}
