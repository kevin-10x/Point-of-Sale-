import express from "express";
import { db, decorateSale } from "../store.js";
import { getShopId, requireLogin, requireRole } from "../middleware.js";
import { aggregateSales, formatDateTime } from "../utils.js";

const router = express.Router();

function parseDateRange(query) {
  const now = new Date();
  let start;
  let end;
  const preset = query.preset || "";

  if (preset === "today") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
    end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999));
  } else if (preset === "7d") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6, 0, 0, 0));
    end = now;
  } else if (preset === "30d") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29, 0, 0, 0));
    end = now;
  } else if (preset === "month") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
    end = now;
  } else {
    start = query.start
      ? new Date(`${query.start}T00:00:00.000Z`)
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29, 0, 0, 0));
    end = query.end ? new Date(`${query.end}T23:59:59.999Z`) : now;
  }

  if (isNaN(start.getTime())) {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29, 0, 0, 0));
  }
  if (isNaN(end.getTime())) {
    end = now;
  }

  return { start, end, preset };
}

router.get("/", requireLogin, requireRole("owner", "manager"), (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot view shop reports directly.",
    });
  }

  const shopId = getShopId(req);
  const { start, end, preset } = parseDateRange(req.query);

  const allSalesInRange = db.sales
    .filter((s) => {
      const dt = new Date(s.created_at);
      return s.shop_id === shopId && dt >= start && dt <= end;
    })
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const activeSales = allSalesInRange.filter((s) => (s.status || "completed") !== "refunded");
  const stats = aggregateSales(allSalesInRange);

  const daily = new Map();
  for (const sale of activeSales) {
    const key = formatDateTime(sale.created_at, "YYYY-MM-DD");
    const entry = daily.get(key) || { revenue: 0, profit: 0, count: 0 };
    entry.revenue += sale.total_amount;
    entry.profit += sale.total_profit;
    entry.count += 1;
    daily.set(key, entry);
  }

  const sortedDays = Array.from(daily.keys()).sort();
  const chartLabels = sortedDays;
  const chartRevenue = sortedDays.map((d) => daily.get(d).revenue);
  const chartProfit = sortedDays.map((d) => daily.get(d).profit);

  const saleIds = new Set(activeSales.map((s) => s.id));
  const productStatsMap = new Map();
  for (const item of db.saleItems.filter((i) => saleIds.has(i.sale_id))) {
    const pid = item.product_id;
    let entry = productStatsMap.get(pid);
    if (!entry) {
      const product = db.products.get(pid);
      entry = { name: product ? product.name : `Product #${pid}`, quantity: 0, revenue: 0, profit: 0 };
      productStatsMap.set(pid, entry);
    }
    entry.quantity += item.quantity;
    entry.revenue += item.subtotal;
    entry.profit += item.profit;
  }

  const productStats = Array.from(productStatsMap.values());
  const topProducts = productStats.slice().sort((a, b) => b.quantity - a.quantity).slice(0, 10);
  const topProfitProducts = productStats.slice().sort((a, b) => b.profit - a.profit).slice(0, 10);

  const paymentStats = {};
  for (const sale of activeSales) {
    const method = sale.payment_method || "cash";
    paymentStats[method] = (paymentStats[method] || 0) + sale.total_amount;
  }

  const expensesInRange = db.expenses.filter((e) => {
    const dt = new Date(e.expense_date);
    return e.shop_id === shopId && dt >= start && dt <= end;
  });
  const totalExpenses = expensesInRange.reduce((acc, e) => acc + e.amount, 0);
  const netProfit = stats.profit - totalExpenses;

  return res.render("reports/index", {
    title: "Reports",
    pageTitle: "Reports & Analytics",
    stats,
    totalExpenses,
    netProfit,
    sales: activeSales,
    start,
    end,
    preset,
    chartLabels,
    chartRevenue,
    chartProfit,
    topProducts,
    topProfitProducts,
    paymentStats,
  });
});

router.get("/export", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const { start, end } = parseDateRange(req.query);

  const sales = db.sales
    .filter((s) => {
      const dt = new Date(s.created_at);
      return s.shop_id === shopId && dt >= start && dt <= end;
    })
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map(decorateSale);

  const lines = ["sale_id,date,status,cashier,payment_method,revenue,cost,profit,margin_pct,items"];
  for (const sale of sales) {
    const itemCount = sale.items.reduce((acc, i) => acc + i.quantity, 0);
    const cashierName = sale.cashier ? sale.cashier.username : "";
    lines.push(
      `${sale.id},${formatDateTime(sale.created_at, "YYYY-MM-DD HH:mm")},` +
        `${sale.status},${cashierName},${sale.payment_method},` +
        `${sale.total_amount.toFixed(2)},${sale.total_cost.toFixed(2)},` +
        `${sale.total_profit.toFixed(2)},${sale.profit_margin.toFixed(2)},${itemCount}`
    );
  }

  const startFile = formatDateTime(start, "YYYY-MM-DD").replace(/-/g, "");
  const endFile = formatDateTime(end, "YYYY-MM-DD").replace(/-/g, "");
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename=sales_${startFile}_${endFile}.csv`);
  return res.send(lines.join("\n"));
});

export default router;
