import express from "express";
import { createBranch, createShop, createUser, db, verifyPassword } from "../store.js";
import { flash, requireLogin } from "../middleware.js";

const router = express.Router();

router.get("/", (req, res) => {
  if (req.currentUser) {
    return res.redirect(req.currentUser.is_super_admin ? "/admin/shops" : "/dashboard/");
  }
  return res.redirect("/login");
});

router.get("/login", (req, res) => {
  return res.render("auth/login", { title: "Sign In" });
});

router.post("/login", (req, res, next) => {
  if (req.stageRuntime) {
    const owner = req.stageRuntime.identity.authenticate(String(req.body.username || "").trim().toLowerCase(), req.body.password);
    if (!owner) {
      res.locals.flashes = [{ category: "danger", message: "Sign-in failed. Verify the private staging credentials or try again later." }];
      return res.status(401).render("auth/login", { title: "Sign In" });
    }
    return req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.userId = owner.id;
      req.session.stageAuthenticatedAt = Date.now();
      req.session.cart = [];
      req.session.save((e) => e ? next(e) : res.redirect("/dashboard/"));
    });
  }
  const username = (req.body.username || "").trim();
  const password = req.body.password || "";

  if (!username || !password) {
    flash(req, "danger", "Invalid username or password.");
    return res.redirect("/login");
  }

  const user = db.users.find((u) => u.username === username);
  if (user && user.is_active && verifyPassword(user, password)) {
    if (user.shop_id) {
      const shop = db.shops.get(user.shop_id);
      if (shop && !shop.is_active) {
        res.locals.flashes = [
          { category: "danger", message: "This shop account has been suspended. Contact support." },
        ];
        return res.render("auth/login", { title: "Sign In" });
      }
    }
    req.session.userId = user.id;
    req.session.cart = [];
    if (user.role === "super_admin") {
      return res.redirect("/admin/shops");
    }
    return res.redirect("/dashboard/");
  }

  res.locals.flashes = [{ category: "danger", message: "Invalid username or password." }];
  return res.render("auth/login", { title: "Sign In" });
});

router.get("/register", (req, res) => {
  return res.render("auth/register", { title: "Register Shop", formData: {} });
});

router.post("/register", (req, res) => {
  const shopName = (req.body.shop_name || "").trim();
  const shopPhone = (req.body.shop_phone || "").trim();
  const shopEmail = (req.body.shop_email || "").trim();
  const shopAddress = (req.body.shop_address || "").trim();
  const username = (req.body.username || "").trim();
  const email = (req.body.email || "").trim();
  const password = req.body.password || "";

  if (!shopName || !username || password.length < 6) {
    res.locals.flashes = [
      {
        category: "danger",
        message: !shopName
          ? "Shop name is required."
          : !username
            ? "Owner username is required."
            : "Password must be at least 6 characters.",
      },
    ];
    return res.render("auth/register", { title: "Register Shop", formData: req.body });
  }

  const existing = db.users.find((u) => u.username === username);
  if (existing) {
    res.locals.flashes = [{ category: "danger", message: "Username already taken." }];
    return res.render("auth/register", { title: "Register Shop", formData: req.body });
  }

  const shop = createShop({
    name: shopName,
    phone: shopPhone,
    email: shopEmail,
    address: shopAddress,
    subscription_plan: "starter",
    subscription_status: "trial",
  });

  createBranch({
    shop_id: shop.id,
    name: "Main Branch",
    address: shopAddress,
  });

  createUser({
    shop_id: shop.id,
    username,
    email,
    password,
    role: "owner",
  });

  flash(req, "success", "Shop registered successfully. You can now log in.");
  return res.redirect("/login");
});

router.get("/logout", requireLogin, (req, res) => {
  delete req.session.userId;
  req.session.cart = [];
  flash(req, "info", "You have been logged out.");
  return res.redirect("/login");
});

router.post("/logout", requireLogin, (req, res, next) => {
  if (!req.stageRuntime) return res.status(404).send("Not found");
  req.session.destroy(error => {
    if (error) return next(error);
    res.clearCookie("nexus.stage.sid", { httpOnly: true, sameSite: "strict", path: "/" });
    return res.redirect("/login");
  });
});
export default router;
