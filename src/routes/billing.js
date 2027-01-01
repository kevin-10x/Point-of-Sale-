import express from "express";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { db } from "../store.js";
import { flash, getShopId, requireLogin, requireRole } from "../middleware.js";

const router = express.Router();

router.get("/", requireLogin, requireRole("owner"), async (req, res) => {
  const shop = req.currentUser.shop;
  if (!shop) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "No shop associated with this account.",
    });
  }

  if (req.stageRuntime?.backend === "central-test" && req.stageOwner) {
    const central = req.stageRuntime.centralBilling;
    let state = null, serviceUnavailable = false;
    if (central) try {
      state = await central.status(req.stageOwner);
      req.session.centralLastPending = state.pending?.reference || null;
      if (state.testPass.active) delete req.session.centralKeys;
      if (!state.testPass.active && !state.pending && !req.session.centralKeys) {
        req.session.centralKeys = { card:randomUUID(),mobile_money:randomUUID() };
      }
    } catch { serviceUnavailable = true; }
    const canCheckout = Boolean(state && !state.testPass.active && !state.pending && req.session.centralKeys);
    const popupEnabled=Boolean(req.stageRuntime.popupEnabled && state?.pending?.ownerMayResume && state.pending.popupAvailable);
    // Only the authenticated, exact initiating actor's page may load official InlineJS.
    // Keep other routes (including login, operations and JSON) on the strict base CSP.
    if (popupEnabled) res.set("Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://js.paystack.co/v2/inline.js; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; frame-src https://checkout.paystack.com https://standard.paystack.co; form-action 'self' https://checkout.paystack.com; base-uri 'none'; connect-src 'self' https://api.paystack.co https://checkout.paystack.com https://standard.paystack.co https://js.paystack.co");
    return res.render("billing/central-stage", {
      title:"Private central test billing",pageTitle:"Private central test billing",
      enabled:Boolean(central),state,serviceUnavailable,canCheckout,popupEnabled,
      requestKeys:req.session.centralKeys || {}, lastPending:req.session.centralLastPending || null,
      dateEAT:value=>new Intl.DateTimeFormat("en-KE",{dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Nairobi"}).format(new Date(value))+" EAT"
    });
  }
  if (req.stageRuntime && req.stageOwner) {
    const { ledger, billing } = req.stageRuntime;
    const access = ledger.access(req.stageOwner.tenantId);
    return res.render("billing/stage", {
      title: "Private test billing", pageTitle: "Private test billing",
      plans: config.SUBSCRIPTION_PLANS, requestKeys: Object.fromEntries(Object.keys(config.SUBSCRIPTION_PLANS).map(k => [k,randomUUID()])),
      enabled: Boolean(billing), access: access && access.expiresAt > Date.now() ? access : null,
      payments: ledger.history(req.stageOwner.tenantId),
    });
  }

  const recentPayments = db.mpesaPayments
    .filter((p) => p.shop_id === shop.id && p.payment_type === "subscription")
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 10);

  return res.render("billing/index", {
    title: "Billing",
    pageTitle: "Subscription & Billing",
    shop,
    plans: config.SUBSCRIPTION_PLANS,
    recentPayments,
    mpesaEnabled: config.MPESA_ENABLED,
  });
});

// SaaS money handling is deliberately disabled: the demo reuses numeric tenant IDs
// and stores all identities, sessions and records in memory. Configuration alone cannot fix that.
function unavailable(_req, res) {
  return res.status(503).json({ error: "Subscription payments unavailable: persistent owner accounts and billing storage required.", mode: "test", enabled: false });
}
router.post("/subscribe", requireLogin, requireRole("owner"), unavailable);
router.post("/paystack/initialize", requireLogin, requireRole("owner"), async (req, res) => {
  if (req.stageRuntime?.backend === "central-test" && req.stageOwner) {
    if (!req.stageRuntime.centralBilling) return unavailable(req,res);
    if (Object.keys(req.body || {}).some(k=>!["csrf_token","requestKey","channel"].includes(k))) {
      return res.status(400).json({error:"Only channel and request key accepted"});
    }
    const {channel,requestKey}=req.body;
    if (!["card","mobile_money"].includes(channel) || typeof requestKey !== "string" ||
        req.session.centralKeys?.[channel] !== requestKey) return res.status(409).json({error:"Reload billing before checkout"});
    try {
      const state=await req.stageRuntime.centralBilling.checkout(req.stageOwner,requestKey,channel);
      req.session.centralLastPending=state.pending?.reference || null;
      flash(req,"warning",state.testPass.active?"Test pass already active; no new checkout":
        "Payment intent saved. Open its Paystack checkout or check the reference below. Never pay twice.");
      // Never automatically redirect to a provider link or auto-open a popup after initialize.
      // The initiating owner must explicitly choose the saved intent's next action.
    } catch { flash(req,"warning","Test checkout response unavailable. Reopen billing to recover the stored reference; do not pay twice."); }
    return res.redirect(303,"/billing/");
  }
  if (!req.stageRuntime?.billing || !req.stageOwner) return unavailable(req, res);
  if (Object.keys(req.body || {}).some(k => !["csrf_token", "plan", "requestKey"].includes(k))) {
    return res.status(400).json({ error: "Only plan selection and request key accepted" });
  }
  try {
    if (typeof req.body.requestKey !== "string") return res.status(400).json({ error: "Missing request key" });
    const result = await req.stageRuntime.billing.initialize(req.stageOwner, req.body.plan, req.body.requestKey);
    if (result.status === "settled") {
      flash(req, "success", "This test checkout was already verified. No additional payment was initiated.");
    } else if (result.authorizationUrl) {
      return res.redirect(303, result.authorizationUrl);
    } else {
      flash(req, "warning", "The checkout is still pending. Use Check payment below rather than starting another.");
    }
  } catch (error) {
    if (["invalid-plan","invalid-request-key"].includes(error.code)) return res.status(400).json({ error: "Invalid selection" });
    flash(req, "warning", "Checkout not confirmed. Reopen billing and check the saved pending reference before any retry.");
  }
  return res.redirect(303, "/billing/");
});
async function currentCentralResume(req,res,kind) {
  if (req.stageRuntime?.backend !== "central-test" || !req.stageRuntime.centralBilling || !req.stageOwner) return unavailable(req,res);
  if (kind === "popup" && !req.stageRuntime.popupEnabled) return unavailable(req,res);
  if (Object.keys(req.body||{}).some(k=>!["csrf_token","reference"].includes(k))) return res.status(400).json({error:"Reference only"});
  try {
    const state=await req.stageRuntime.centralBilling.status(req.stageOwner);
    const p=state.pending;
    if (!p || p.reference !== req.body.reference || !p.ownerMayResume) return res.status(404).json({error:"Checkout not available for this actor"});
    if (kind === "popup") {
      if (!p.popupAvailable || !p.accessCode) return res.status(409).json({error:"Popup unavailable; use the saved checkout fallback"});
      return res.status(200).json({mode:"test",productionEntitlement:false,reference:p.reference,accessCode:p.accessCode});
    }
    if (!p.checkoutUrl) return res.status(409).json({error:"Checkout link unavailable; check the saved reference"});
    return res.redirect(303,p.checkoutUrl);
  } catch { return res.status(503).json({error:"Checkout status unavailable. Recheck the saved reference; do not pay twice."}); }
}
router.post("/paystack/popup",requireLogin,requireRole("owner"),(req,res)=>currentCentralResume(req,res,"popup"));
router.post("/paystack/resume",requireLogin,requireRole("owner"),(req,res)=>currentCentralResume(req,res,"redirect"));

function ownsReference(req, ref) {
  if (typeof ref !== "string" || ref.length > 80) return false;
  return req.stageRuntime.ledger.find(ref)?.tenantId === req.stageOwner.tenantId;
}
router.get("/paystack/callback", requireLogin, requireRole("owner"), (req,res) => {
  if (!req.stageRuntime?.billing || !req.stageOwner) return unavailable(req,res);
  if (!ownsReference(req, req.query.reference)) return res.status(404).json({ error: "Payment not found" });
  flash(req,"warning","Checkout returned. Use Check payment to confirm on the server. No access granted from a redirect.");
  return res.redirect(303,"/billing/");
});
router.post("/paystack/verify", requireLogin, requireRole("owner"), async (req,res) => {
  if (req.stageRuntime?.backend === "central-test" && req.stageOwner) {
    if (!req.stageRuntime.centralBilling) return unavailable(req,res);
    if (Object.keys(req.body || {}).some(k=>!["csrf_token","reference"].includes(k))) return res.status(400).json({error:"Reference only"});
    try {
      const state=await req.stageRuntime.centralBilling.verify(req.stageOwner,req.body.reference);
      req.session.centralLastPending=state.pending?.reference || null;
      flash(req,state.verification==="confirmed"?"success":"warning",state.verification==="confirmed"?
        "Verified test payment only. No production entitlement or retail sale changed.":"Still pending. Recheck later without paying again.");
    } catch(error) {
      if (error.code==="invalid-reference") return res.status(400).json({error:"Invalid payment reference"});
      if (error.upstreamStatus===404) return res.status(404).json({error:"Payment not found"});
      flash(req,"warning","Central verification not confirmed; reopen the saved reference before retrying.");
    }
    return res.redirect(303,"/billing/");
  }
  if (!req.stageRuntime?.billing || !req.stageOwner) return unavailable(req,res);
  if (!ownsReference(req, req.body.reference)) return res.status(404).json({ error: "Payment not found" });
  try {
    const result = await req.stageRuntime.billing.verify(req.stageOwner, req.body.reference);
    flash(req, result.status === "settled" ? "success" : "warning", result.status === "settled" ?
      "Test payment verified. Only the isolated test ledger has been updated." : "Payment still pending. Check again later; do not pay twice.");
  } catch {
    flash(req,"warning","Verification not confirmed. The saved reference remains pending; try Check payment later.");
  }
  return res.redirect(303,"/billing/");
});

router.get("/pending/:paymentId", requireLogin, requireRole("owner"), (req, res) => {
  const paymentId = parseInt(req.params.paymentId, 10);
  const payment = db.mpesaPayments.find(
    (p) =>
      p.id === paymentId &&
      p.shop_id === getShopId(req) &&
      p.payment_type === "subscription"
  );
  if (!payment) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Subscription payment not found.",
    });
  }
  return res.render("billing/pending", {
    title: "Confirming Payment",
    pageTitle: "Confirming Payment",
    payment,
  });
});

export default router;
