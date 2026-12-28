import express from "express";
import { config } from "../config.js";
import { db } from "../store.js";
import { flash, getShopId, requireLogin, requireRole } from "../middleware.js";
import { initiateSubscriptionPayment } from "../paymentHandlers.js";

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

router.post("/subscribe", requireLogin, requireRole("owner"), async (req, res) => {
  const plan = req.body.plan;
  const phone = String(req.body.phone || "").trim();

  if (!phone) {
    flash(req, "danger", "Enter your M-Pesa phone number.");
    return res.redirect("/billing/");
  }

  try {
    const payment = await initiateSubscriptionPayment({
      shopId: getShopId(req),
      userId: req.currentUser.id,
      phone,
      plan,
    });
    if (payment.status === "completed") {
      flash(req, "success", "Subscription activated successfully.");
      return res.redirect("/billing/");
    }
    return res.redirect(`/billing/pending/${payment.id}`);
  } catch (e) {
    flash(req, "danger", e.message);
    return res.redirect("/billing/");
  }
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
