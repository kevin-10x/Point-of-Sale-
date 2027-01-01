import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import session from "express-session";
import { config } from "./src/config.js";
import { attachGlobals, verifyCsrf } from "./src/middleware.js";
import authRouter from "./src/routes/auth.js";
import adminRouter from "./src/routes/admin.js";
import billingRouter from "./src/routes/billing.js";
import dashboardRouter from "./src/routes/dashboard.js";
import inventoryRouter from "./src/routes/inventory.js";
import mpesaRouter from "./src/routes/mpesa.js";
import reportsRouter from "./src/routes/reports.js";
import salesRouter from "./src/routes/sales.js";
import settingsRouter from "./src/routes/settings.js";
import sessionsRouter from "./src/routes/sessions.js";
import quotationsRouter from "./src/routes/quotations.js";
import purchasesRouter from "./src/routes/purchases.js";
import expensesRouter from "./src/routes/expenses.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const stage = config.SAAS_STAGE ? (await import("./src/stageRuntime.js")).startStage() : null;
app.set("trust proxy", stage ? false : 1);
if (stage) {
  app.disable("x-powered-by");
  app.use((req,res,next) => {
    // Private loopback only, including explicit Host check against DNS rebinding.
    if (req.get("host") !== "127.0.0.1:" + config.PORT) return res.status(403).send("Private local stage only");
    if (!["GET","HEAD","OPTIONS"].includes(req.method) && req.get("origin") &&
        req.get("origin") !== "http://127.0.0.1:" + config.PORT) return res.status(403).send("Cross-origin request denied");
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self' https://checkout.paystack.com; base-uri 'none'; connect-src 'self'"
    });
    next();
  });
}
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// The signed webhook must receive the unmodified raw body before JSON parsing.
app.post("/billing/paystack/webhook", express.raw({ type: "application/json", limit: "64kb" }), async (req, res) => {
  if (!stage?.billing) return res.status(503).json({ error: "Paystack test webhook unavailable", enabled: false });
  try {
    const result = await stage.billing.webhook(req.body, req.get("x-paystack-signature"));
    return res.status(200).json({ status: result.status, mode: "test" });
  } catch (error) {
    return res.status(error.code === "invalid-signature" ? 403 : 503).json({ error: "Payment event not confirmed; retry later" });
  }
});

app.use(express.urlencoded({ extended: true, limit: stage ? "32kb" : "100kb" }));
app.use(express.json({ limit: stage ? "32kb" : "100kb" }));
app.use("/static", express.static(path.join(__dirname, "public")));
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: config.SECRET_KEY,
    ...(stage ? { name: "nexus.stage.sid", store: stage.identity.store } : {}),
    resave: false,
    saveUninitialized: true,
    proxy: !stage,
    cookie: {
      httpOnly: true,
      sameSite: stage ? "strict" : "lax",
      secure: false,
      maxAge: stage ? stage.identity.ttl : config.SESSION_LIFETIME_MS,
    },
  })
);

// Use SameSite=None; Secure; Partitioned cookies when served over HTTPS
// so sessions persist reliably inside cross-site preview iframes.
app.use((req, _res, next) => {
  if (stage) return next();
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if ((req.secure || proto === "https") && req.session && req.session.cookie) {
    req.session.cookie.sameSite = "none";
    req.session.cookie.secure = true;
    req.session.cookie.partitioned = true;
  }
  next();
});

if (stage) app.use((req,res,next) => {
  req.stageRuntime = stage;
  req.stageOwner = stage.identity.ownerFromSession(req.session);
  if (!req.stageOwner && req.session.userId) {
    delete req.session.userId;
    delete req.session.stageAuthenticatedAt;
  }
  next();
});
app.use(attachGlobals);
app.use(verifyCsrf);
if (stage) app.use((req,res,next) => {
  // Staging uses existing read-only product screens over synthetic inventory, never actual business writes.
  const path = req.path.replace(/\/$/, "") || "/";
  const readOnly = new Set(["/","/login","/health","/billing","/billing/paystack/callback","/dashboard","/inventory",
    "/inventory/moves","/inventory/customers","/inventory/branches","/inventory/users","/sales","/sales/history",
    "/sessions","/quotations","/purchases","/reports","/expenses","/settings"]);
  const safePosts = new Set(["/login","/logout","/billing/paystack/initialize","/billing/paystack/verify","/billing/paystack/popup","/billing/paystack/resume","/billing/subscribe"]);
  if (!(req.method === "GET" && readOnly.has(path)) && !(req.method === "POST" && safePosts.has(path))) {
    return res.status(403).send("Private stage: action unavailable; synthetic read-only operation screens");
  }
  next();
});

// Health check endpoint
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", database: stage ? "isolated-staging" : "in-memory" });
});

app.use("/", authRouter);
app.use("/admin", adminRouter);
app.use("/billing", billingRouter);
app.use("/dashboard", dashboardRouter);
app.use("/inventory", inventoryRouter);
app.use("/api/mpesa", mpesaRouter);
app.use("/sales", salesRouter);
app.use("/reports", reportsRouter);
app.use("/settings", settingsRouter);
app.use("/sessions", sessionsRouter);
app.use("/quotations", quotationsRouter);
app.use("/purchases", purchasesRouter);
app.use("/expenses", expensesRouter);

// 404 handler
app.use((_req, res) => {
  res.status(404).render("error", {
    title: "Not Found",
    code: 404,
    message: "The page you requested could not be found.",
  });
});

// Error handler
app.use((err, _req, res, _next) => {
  console.error("Server error:", stage ? "Private staging request failed" : err);
  res.status(500).render("error", {
    title: "Server Error",
    code: 500,
    message: "An unexpected error occurred. Please try again.",
  });
});

app.listen(config.PORT, config.HOST, () => {
  console.log(`Nexus POS running on http://${config.HOST}:${config.PORT}`);
});
