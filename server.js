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

app.set("trust proxy", 1);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// No Paystack payment event can affect this in-memory deployment.
app.post("/billing/paystack/webhook", (_req, res) => {
  res.status(503).json({ error: "Paystack test webhook unavailable", enabled: false });
});

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use("/static", express.static(path.join(__dirname, "public")));
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: config.SECRET_KEY,
    resave: false,
    saveUninitialized: true,
    proxy: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      maxAge: config.SESSION_LIFETIME_MS,
    },
  })
);

// Use SameSite=None; Secure; Partitioned cookies when served over HTTPS
// so sessions persist reliably inside cross-site preview iframes.
app.use((req, _res, next) => {
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if ((req.secure || proto === "https") && req.session && req.session.cookie) {
    req.session.cookie.sameSite = "none";
    req.session.cookie.secure = true;
    req.session.cookie.partitioned = true;
  }
  next();
});

app.use(attachGlobals);
app.use(verifyCsrf);

// Health check endpoint
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", database: "in-memory" });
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
  console.error("Server error:", err);
  res.status(500).render("error", {
    title: "Server Error",
    code: 500,
    message: "An unexpected error occurred. Please try again.",
  });
});

app.listen(config.PORT, config.HOST, () => {
  console.log(`Nexus POS running on http://${config.HOST}:${config.PORT}`);
});
