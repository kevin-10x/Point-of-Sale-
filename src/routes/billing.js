import express from "express";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { db } from "../store.js";
import { flash, getShopId, requireLogin, requireRole } from "../middleware.js";

const router = express.Router();

router.get("/", requireLogin, requireRole("owner"), (req, res) => {
  const shop = req.currentUser.shop;
  if (!shop) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "No shop associated with this account.",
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
