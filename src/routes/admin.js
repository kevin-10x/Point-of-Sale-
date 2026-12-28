import express from "express";
import { db } from "../store.js";
import { flash, requireLogin } from "../middleware.js";

const router = express.Router();

function requireSuperAdmin(req, res, next) {
  if (!req.currentUser || !req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admin access required.",
    });
  }
  next();
}

router.get("/shops", requireLogin, requireSuperAdmin, (req, res) => {
  const shopsList = db.shops
    .all()
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const totalShops = shopsList.length;
  const activeShops = shopsList.filter((s) => s.is_active).length;
  const totalUsers = db.users.filter((u) => u.shop_id !== null).length;
  const allSales = db.sales.all();
  const totalSales = allSales.length;
  const platformRevenue = allSales.reduce((acc, s) => acc + (s.total_amount || 0), 0);

  return res.render("admin/shops", {
    title: "Platform Admin",
    pageTitle: "Platform Administration",
    shops: shopsList,
    totalShops,
    activeShops,
    totalUsers,
    totalSales,
    platformRevenue,
  });
});

router.post("/shops/:shopId/toggle", requireLogin, requireSuperAdmin, (req, res) => {
  const shop = db.shops.get(parseInt(req.params.shopId, 10));
  if (!shop) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Shop not found.",
    });
  }
  shop.is_active = !shop.is_active;
  const status = shop.is_active ? "activated" : "suspended";
  flash(req, "success", `Shop ${shop.name} ${status}.`);
  return res.redirect("/admin/shops");
});

router.post("/shops/:shopId/subscription", requireLogin, requireSuperAdmin, (req, res) => {
  const shop = db.shops.get(parseInt(req.params.shopId, 10));
  if (!shop) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Shop not found.",
    });
  }
  shop.subscription_plan = req.body.subscription_plan || shop.subscription_plan;
  shop.subscription_status = req.body.subscription_status || shop.subscription_status;
  flash(req, "success", `Subscription updated for ${shop.name}.`);
  return res.redirect("/admin/shops");
});

export default router;
