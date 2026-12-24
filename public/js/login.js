import { auth, db } from "./firebase.js?v=s2p-5eacfdcda4ca";
import { signInWithEmailAndPassword, sendPasswordResetEmail, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, getDocs, doc, getDoc, addDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { debugSuperAdminLogin, friendlyAuthError, resolveSuperAdminRole, saveSuperAdminSession } from "./super-admin-auth.js?v=s2p-5eacfdcda4ca";

const $ = id => document.getElementById(id);
const form = $("loginForm"), emailEl = $("email"), passwordEl = $("password"), typeEl = $("businessType"), loginButton = $("loginButton"), messageEl = $("loginMessage"), mismatchModal = $("typeMismatchModal");
const canonical = value => String(value || "Restaurant").trim().toLowerCase().replace(/\s+/g, " ");
const routeByType = { restaurant:"./admin-dashboard.html", cafe:"./cafe-token-panel.html", "street vendor":"./vendor-panel.html", hotel:"./hotel-room-panel.html", "cloud kitchen":"./cloud-kitchen-panel.html", "food court":"./food-court-panel.html", bakery:"./cafe-token-panel.html", "sweet shop":"./cafe-token-panel.html", dhaba:"./cafe-token-panel.html", "fast food":"./cafe-token-panel.html", "juice shop":"./cafe-token-panel.html", "tea stall":"./cafe-token-panel.html", kitchen:"./kitchen-dashboard.html" };
const panelByType = { restaurant:"restaurantadmin", cafe:"cafetoken", "street vendor":"vendormobile", hotel:"hotelroom", "cloud kitchen":"cloudkitchen", "food court":"foodcourttoken", bakery:"cafetoken", "sweet shop":"cafetoken", dhaba:"cafetoken", "fast food":"cafetoken", "juice shop":"cafetoken", "tea stall":"cafetoken" };
function showMessage(text) { if (messageEl) { messageEl.textContent = text; messageEl.classList.add("show"); } }
function setLoading(value) { if (loginButton) { loginButton.disabled = value; loginButton.textContent = value ? "Signing in…" : "Login"; } }
function expired(business = {}) { const status=String(business.status||"").toLowerCase(), subscription=String(business.subscriptionStatus||"").toLowerCase(); if (["expired","suspended"].includes(status)||subscription==="expired") return true; const raw=business.planExpiryDate||business.expiryDate; if(!raw) return false; const date=raw.toDate?raw.toDate():typeof raw.seconds==="number"?new Date(raw.seconds*1000):new Date(raw); if(Number.isNaN(date.getTime())) return false; date.setHours(23,59,59,999); return date.getTime()<Date.now(); }
async function findProfile(email) { const id=email.replaceAll("@","_").replaceAll(".","_"); const restaurants=await getDocs(collection(db,"restaurants")); for(const restaurantDoc of restaurants.docs) { const user=await getDoc(doc(db,"restaurants",restaurantDoc.id,"users",id)); if(user.exists()&&String(user.data().email||"").toLowerCase()===email) return { profile:user.data(), business:{id:restaurantDoc.id,...restaurantDoc.data()} }; } return null; }
// `permissions` is optional: accounts without it keep the role-based access
// they have always had (see resolveAllowedModules in common.js).
function saveSession(credential, profile, business) { const session={uid:credential.user.uid,email:credential.user.email||emailEl.value.trim().toLowerCase(),name:profile.name||"",role:profile.role||"staff",restaurantId:profile.restaurantId||business.id,permissions:Array.isArray(profile.permissions)?profile.permissions:[],assignedSection:profile.assignedSection||"",assignedTable:profile.assignedTable||"",kitchenAccess:profile.kitchenAccess===true}; localStorage.setItem("scan2plate_user",JSON.stringify(session)); localStorage.setItem("scan2serve_user",JSON.stringify(session)); localStorage.setItem("scan2plate_last_restaurant_id",session.restaurantId); return session; }
async function auditLogin(session) { try { await addDoc(collection(db,"auditLogs"),{restaurantId:session.restaurantId,action:"staff_login",performedBy:session.email||session.uid,role:session.role||"staff",details:{email:session.email},createdAt:serverTimestamp()}); } catch(error) { console.warn("login audit failed",error); } }
async function loginSuperAdmin(credential, email, selectedBusinessType) { const result=await resolveSuperAdminRole(credential.user,email); debugSuperAdminLogin({email,selectedBusinessType,loginSuccess:true,roleFound:result.authorized,source:result.source,redirectUrl:result.authorized?"./super-admin-dashboard.html":""}); if(!result.authorized){await signOut(auth); showMessage("You are not authorized as Super Admin."); return false;} saveSuperAdminSession(credential.user,result.profile); window.location.assign("./super-admin-dashboard.html"); return true; }

$("closeTypeMismatch")?.addEventListener("click",()=>mismatchModal?.classList.remove("open")); mismatchModal?.addEventListener("click",event=>{if(event.target===mismatchModal)mismatchModal.classList.remove("open")});
$("forgotPasswordLink")?.addEventListener("click",async event=>{ event.preventDefault(); const email=emailEl?.value.trim().toLowerCase(); if(!email)return showMessage("Enter your email address first, then select Forgot Password."); try { await sendPasswordResetEmail(auth,email); showMessage("Password reset email sent. Follow the secure link in your inbox to set a new password."); } catch(error) { console.error("Password reset error",error); showMessage("Unable to send a password reset email. Check the email address and try again."); } });

form?.addEventListener("submit",async event=>{ event.preventDefault(); const email=emailEl?.value.trim().toLowerCase(), password=passwordEl?.value||"", selected=canonical(typeEl?.value); messageEl?.classList.remove("show"); if(!email||!password)return showMessage("Enter your email and password."); setLoading(true); try { const credential=await signInWithEmailAndPassword(auth,email,password); if(selected==="super admin") { await loginSuperAdmin(credential,email,typeEl?.value || "Super Admin"); return; }
  const result=await findProfile(email); if(!result){await signOut(auth);return showMessage("User profile not found for this account.");} const {profile,business}=result;
  // An expired plan used to end here: signed out, with a message and nowhere
  // to go. A customer who wanted to pay could not. They are sent to the
  // renewal page instead, still signed in, because buying a subscription
  // needs a verified identity. The session below is written with role
  // "expired" so nothing else can use it, and renew.html reads only the
  // restaurantId from it. Every existing gate is untouched: admin.js still
  // locks the dashboard on expiry, and access returns only when Razorpay's
  // webhook confirms the payment.
  if(expired(business)){ localStorage.setItem("scan2plate_user",JSON.stringify({uid:credential.user.uid,email,restaurantId:business.id,role:"expired"})); localStorage.setItem("scan2plate_last_restaurant_id",business.id); return window.location.assign("./renew.html"); }
  const role=String(profile.role||"staff").toLowerCase(), registeredType=canonical(business.businessType||"Restaurant"), registeredPanel=canonical(business.panelType||"RestaurantAdmin").replaceAll(" ",""); const kitchen=selected==="kitchen", staff=selected==="staff"; const staffRoles=["staff","employee","manager","cashier","kitchen","waiter"]; const matches=(kitchen&&role==="kitchen")||(staff&&staffRoles.includes(role))||(!kitchen&&!staff&&(selected===registeredType||panelByType[selected]===registeredPanel)); if(!matches){await signOut(auth);mismatchModal?.classList.add("open");return;}
  const session=saveSession(credential,profile,business); if(staff) await auditLogin(session);
  // A hotel's staff do not belong on the restaurant dashboard. The hotel panel
  // forwards them by role — reception to the front desk, housekeeping to the
  // board — which is the difference between a cleaner's shift starting on
  // their room list and starting on a sales screen they cannot use.
  // Counter-style industry apps (created through the owner portal) have their own screens. A salon only
  // goes there when it was created as the Salon application; older salon records keep their dashboard.
  const counterApp={pharmacy:"./pharmacy.html",retail:"./retail.html",gym:"./gym.html",school:"./school.html",photography:"./photography.html",hospital:"./hospital.html",laboratory:"./lab.html"}[canonical(business.businessType||"")] || (canonical(business.businessType||"")==="salon" && business.productId==="salon" ? "./salon.html" : "");
  if(staff) return window.location.assign(counterApp || (canonical(business.businessType||"")==="hotel" ? "./hotel-room-panel.html" : "./admin-dashboard.html"));
  window.location.assign(routeByType[selected]||routeByType.restaurant);
} catch(error) { console.error("Login error",error); if(selected==="super admin") debugSuperAdminLogin({email,selectedBusinessType:typeEl?.value || "Super Admin",loginSuccess:false,roleFound:false,redirectUrl:""}); showMessage(selected==="super admin"?friendlyAuthError(error):(error?.message||"Login failed. Please try again.")); } finally { setLoading(false); } });
