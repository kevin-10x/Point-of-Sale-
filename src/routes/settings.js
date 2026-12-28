import express from "express";
import { flash, requireLogin, requireRole } from "../middleware.js";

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
  return res.render("settings/index", {
    title: "Shop Settings",
    pageTitle: "Settings",
    shop,
  });
});

router.post("/", requireLogin, requireRole("owner"), (req, res) => {
  const shop = req.currentUser.shop;
  if (!shop) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "No shop associated with this account.",
    });
  }

  const name = String(req.body.name || "").trim();
  if (!name) {
    flash(req, "danger", "Shop name is required.");
    return res.redirect("/settings/");
  }

  shop.name = name;
  shop.phone = String(req.body.phone || "").trim();
  shop.email = String(req.body.email || "").trim();
  shop.address = String(req.body.address || "").trim();
  shop.receipt_footer = String(req.body.receipt_footer || "").trim();
  const taxRate = Number(req.body.tax_rate);
  shop.tax_rate = isNaN(taxRate) ? 0 : Math.min(50, Math.max(0, taxRate));

  flash(req, "success", "Shop settings saved.");
  return res.redirect("/settings/");
});

export default router;
