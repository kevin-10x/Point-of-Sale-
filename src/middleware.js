import crypto from "crypto";
import { db, hydrateUser } from "./store.js";
import { capitalize, formatDateTime, formatMoney } from "./utils.js";

export function flash(req, category, message) {
  if (!req.session.flashes) req.session.flashes = [];
  req.session.flashes.push({ category, message });
}

export function attachGlobals(req, res, next) {
  // Ensure CSRF token in session
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString("hex");
  }

  // Load current user
  const userId = req.stageRuntime ? req.stageOwner?.id : req.session.userId;
  const rawUser = userId ? db.users.get(userId) : null;
  const currentUser = rawUser && rawUser.is_active ? hydrateUser(rawUser) : null;
  if (!currentUser && userId) {
    delete req.session.userId;
  }

  req.currentUser = currentUser;
  res.locals.currentUser = currentUser || {
    is_authenticated: false,
    is_super_admin: false,
    is_owner: false,
    is_manager: false,
    can_manage_inventory: false,
    can_view_reports: false,
  };
  res.locals.csrfToken = req.session.csrfToken;
  res.locals.currentPath = req.path;
  res.locals.saasStage = Boolean(req.stageRuntime);
  res.locals.flashes = req.session.flashes || [];
  req.session.flashes = [];

  // View helpers
  res.locals.formatMoney = formatMoney;
  res.locals.formatDateTime = formatDateTime;
  res.locals.capitalize = capitalize;
  res.locals.flash = (category, message) => flash(req, category, message);

  next();
}

export function verifyCsrf(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.path === "/api/mpesa/callback") return next();

  const token =
    req.body?.csrf_token ||
    req.headers["x-csrftoken"] ||
    req.headers["x-csrf-token"];

  if (!token || token !== req.session.csrfToken) {
    if (req.is("application/json") || req.path.startsWith("/sales/cart/")) {
      return res.status(403).json({ error: "Invalid CSRF token" });
    }
    if (req.path === "/login") {
      res.locals.flashes = [
        { category: "warning", message: "Your session expired. Please sign in again." },
      ];
      return res.status(403).render("auth/login", { title: "Sign In" });
    }
    if (req.path === "/register") {
      res.locals.flashes = [
        { category: "warning", message: "Your session expired. Please submit the form again." },
      ];
      return res.status(403).render("auth/register", { title: "Register Shop", formData: req.body || {} });
    }
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Invalid or missing CSRF token. Please refresh and try again.",
    });
  }
  next();
}

export function requireLogin(req, res, next) {
  if (!req.currentUser) {
    flash(req, "warning", "Please log in to continue.");
    return res.redirect("/login");
  }
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.currentUser) {
      flash(req, "warning", "Please log in to continue.");
      return res.redirect("/login");
    }
    if (req.currentUser.is_super_admin || roles.includes(req.currentUser.role)) {
      return next();
    }
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "You do not have permission to access this page.",
    });
  };
}

export function getShopId(req) {
  if (!req.currentUser) return null;
  if (req.currentUser.is_super_admin) return null;
  return req.currentUser.shop_id || null;
}

export function isShopAccessible(req, record) {
  if (!req.currentUser || !record) return false;
  if (req.currentUser.is_super_admin) return true;
  return record.shop_id === req.currentUser.shop_id;
}
