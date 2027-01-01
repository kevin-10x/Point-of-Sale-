import express from "express";
import { config } from "../config.js";
import { db } from "../store.js";
import { getShopId, requireLogin, requireRole } from "../middleware.js";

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
router.post("/paystack/initialize", requireLogin, requireRole("owner"), unavailable);
router.get("/paystack/callback", requireLogin, requireRole("owner"), unavailable);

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
