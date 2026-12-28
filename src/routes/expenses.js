import express from "express";
import { db } from "../store.js";
import { flash, getShopId, isShopAccessible, requireLogin, requireRole } from "../middleware.js";
import { aggregateSales, formatDateTime, formatMoney } from "../utils.js";

const router = express.Router();

const EXPENSE_CATEGORIES = ["Rent", "Utilities", "Salaries", "Transport", "Supplies", "Marketing", "Maintenance", "Other"];

router.get("/", requireLogin, requireRole("owner", "manager"), (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot view shop expenses directly.",
    });
  }

  const shopId = getShopId(req);
  const categoryFilter = String(req.query.category || "all");

  const allExpenses = db.expenses
    .filter((e) => e.shop_id === shopId)
    .sort((a, b) => new Date(b.expense_date) - new Date(a.expense_date))
    .map((e) => ({ ...e, user: e.user_id ? db.users.get(e.user_id) : null }));

  const expenses =
    categoryFilter === "all"
      ? allExpenses
      : allExpenses.filter((e) => e.category === categoryFilter);

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthExpenses = allExpenses.filter((e) => new Date(e.expense_date) >= monthStart);
  const totalMonthExpenses = monthExpenses.reduce((acc, e) => acc + e.amount, 0);
  const totalAllExpenses = expenses.reduce((acc, e) => acc + e.amount, 0);

  const monthSales = db.sales.filter(
    (s) => s.shop_id === shopId && new Date(s.created_at) >= monthStart
  );
  const monthStats = aggregateSales(monthSales);
  const netProfit = monthStats.profit - totalMonthExpenses;

  const byCategoryMap = new Map();
  for (const e of monthExpenses) {
    byCategoryMap.set(e.category, (byCategoryMap.get(e.category) || 0) + e.amount);
  }
  const categoryBreakdown = Array.from(byCategoryMap.entries())
    .map(([category, total]) => ({ category, total }))
    .sort((a, b) => b.total - a.total);

  return res.render("expenses/index", {
    title: "Expenses",
    pageTitle: "Operating Expenses",
    expenses,
    categories: EXPENSE_CATEGORIES,
    categoryFilter,
    totalMonthExpenses,
    totalAllExpenses,
    grossProfit: monthStats.profit,
    netProfit,
    categoryBreakdown,
    todayDate: formatDateTime(now, "YYYY-MM-DD"),
  });
});

router.post("/add", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const category = EXPENSE_CATEGORIES.includes(req.body.category) ? req.body.category : "Other";
  const amount = Number(req.body.amount);
  const description = String(req.body.description || "").trim();
  const paymentMethod = ["cash", "mpesa", "card", "bank"].includes(req.body.payment_method)
    ? req.body.payment_method
    : "cash";
  const dateRaw = String(req.body.expense_date || "").trim();
  const expenseDate = dateRaw ? new Date(`${dateRaw}T12:00:00Z`) : new Date();

  if (isNaN(amount) || amount <= 0) {
    flash(req, "danger", "Enter a valid expense amount greater than zero.");
    return res.redirect("/expenses/");
  }
  if (!description) {
    flash(req, "danger", "Enter a description for the expense.");
    return res.redirect("/expenses/");
  }

  db.expenses.insert({
    shop_id: shopId,
    category,
    amount,
    description,
    payment_method: paymentMethod,
    user_id: req.currentUser.id,
    expense_date: isNaN(expenseDate.getTime()) ? new Date() : expenseDate,
    created_at: new Date(),
  });

  flash(req, "success", `Logged expense: ${category} · KSh ${formatMoney(amount)}.`);
  return res.redirect("/expenses/");
});

router.post("/:id/delete", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const expenseId = parseInt(req.params.id, 10);
  const expense = db.expenses.get(expenseId);
  if (!expense || !isShopAccessible(req, expense)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Expense not found.",
    });
  }
  db.expenses.delete(expense.id);
  flash(req, "info", "Expense deleted.");
  return res.redirect("/expenses/");
});

router.get("/export", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const expenses = db.expenses
    .filter((e) => e.shop_id === shopId)
    .sort((a, b) => new Date(b.expense_date) - new Date(a.expense_date));

  const lines = ["id,date,category,description,payment_method,amount"];
  for (const e of expenses) {
    const safeDesc = `"${String(e.description).replace(/"/g, '""')}"`;
    lines.push(
      `${e.id},${formatDateTime(e.expense_date, "YYYY-MM-DD")},${e.category},${safeDesc},${e.payment_method},${e.amount.toFixed(2)}`
    );
  }
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", "attachment; filename=expenses.csv");
  return res.send(lines.join("\n"));
});

export default router;
