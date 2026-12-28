import express from "express";
import { db, decorateProduct, decorateSale, getActiveSession } from "../store.js";
import { getShopId, requireLogin } from "../middleware.js";
import { aggregateSales, formatDateTime } from "../utils.js";

const router = express.Router();

router.get("/", requireLogin, (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.redirect("/admin/shops");
  }

  const shopId = getShopId(req);
  if (!shopId) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "No shop associated with this account.",
    });
  }

  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayOfWeek = (todayStart.getUTCDay() + 6) % 7;
  const weekStart = new Date(todayStart.getTime() - dayOfWeek * 86400000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  const shopSales = db.sales.filter((s) => s.shop_id === shopId);
  const todaySales = shopSales.filter((s) => new Date(s.created_at) >= todayStart);
  const weekSales = shopSales.filter((s) => new Date(s.created_at) >= weekStart);
  const monthSales = shopSales.filter((s) => new Date(s.created_at) >= monthStart);

  const todayStats = aggregateSales(todaySales);
  const weekStats = aggregateSales(weekSales);
  const monthStats = aggregateSales(monthSales);

  // Build 7-day trend for compact dashboard chart
  const chartLabels = [];
  const chartRevenue = [];
  const chartProfit = [];
  for (let i = 6; i >= 0; i--) {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const dayEnd = new Date(dayStart.getTime() + 86400000);
    const daySales = shopSales.filter((s) => {
      const t = new Date(s.created_at);
      return t >= dayStart && t < dayEnd && (s.status || "completed") !== "refunded";
    });
    chartLabels.push(formatDateTime(dayStart, "DD MMM"));
    chartRevenue.push(daySales.reduce((acc, s) => acc + s.total_amount, 0));
    chartProfit.push(daySales.reduce((acc, s) => acc + s.total_profit, 0));
  }

  const products = db.products
    .filter((p) => p.shop_id === shopId && p.is_active)
    .map(decorateProduct);
  const lowStock = products.filter((p) => p.is_low_stock).sort((a, b) => a.stock_quantity - b.stock_quantity);

  const recentSales = shopSales
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 8)
    .map(decorateSale);

  // Top 5 selling products (all active sales in shop)
  const activeSaleIds = new Set(
    shopSales.filter((s) => (s.status || "completed") !== "refunded").map((s) => s.id)
  );
  const productTotals = new Map();
  for (const item of db.saleItems.filter((i) => activeSaleIds.has(i.sale_id))) {
    const cur = productTotals.get(item.product_id) || {
      name: db.products.get(item.product_id)?.name || `Product #${item.product_id}`,
      quantity: 0,
      revenue: 0,
    };
    cur.quantity += item.quantity;
    cur.revenue += item.subtotal;
    productTotals.set(item.product_id, cur);
  }
  const topProducts = Array.from(productTotals.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 5);

  const customerCount = db.customers.filter((c) => c.shop_id === shopId).length;
  const activeSession = getActiveSession(shopId);
  const openPoCount = db.purchaseOrders.filter((po) => po.shop_id === shopId && po.status === "ordered").length;
  const draftQuoteCount = db.quotations.filter((q) => q.shop_id === shopId && q.status === "draft").length;
  const totalReceivables = db.customers
    .filter((c) => c.shop_id === shopId)
    .reduce((acc, c) => acc + (Number(c.balance_due) || 0), 0);
  const monthExpenses = db.expenses
    .filter((e) => e.shop_id === shopId && new Date(e.expense_date) >= monthStart)
    .reduce((acc, e) => acc + e.amount, 0);
  const monthNetProfit = monthStats.profit - monthExpenses;

  return res.render("dashboard/home", {
    title: "Dashboard",
    pageTitle: "Dashboard",
    todayStats,
    weekStats,
    monthStats,
    monthExpenses,
    monthNetProfit,
    activeSession,
    openPoCount,
    draftQuoteCount,
    totalReceivables,
    lowStock,
    totalProducts: products.length,
    customerCount,
    recentSales,
    topProducts,
    chartLabels,
    chartRevenue,
    chartProfit,
    shop: req.currentUser.shop,
  });
});

export default router;
