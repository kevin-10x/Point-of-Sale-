import express from "express";
import { db } from "../store.js";
import { flash, getShopId, isShopAccessible, requireLogin } from "../middleware.js";
import { computeDiscount, createSaleFromCart, formatMoney } from "../utils.js";

const router = express.Router();

router.get("/", requireLogin, (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot manage shop quotations directly.",
    });
  }

  const shopId = getShopId(req);
  const statusFilter = String(req.query.status || "all");
  const allQuotes = db.quotations
    .filter((q) => q.shop_id === shopId)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((q) => ({
      ...q,
      customer: q.customer_id ? db.customers.get(q.customer_id) : null,
      creator: q.created_by ? db.users.get(q.created_by) : null,
    }));

  const quotations =
    statusFilter === "all" ? allQuotes : allQuotes.filter((q) => q.status === statusFilter);

  const products = db.products
    .filter((p) => p.shop_id === shopId && p.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));

  const customers = db.customers
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const draftValue = allQuotes
    .filter((q) => q.status === "draft")
    .reduce((acc, q) => acc + q.total_amount, 0);

  return res.render("quotations/index", {
    title: "Quotations",
    pageTitle: "Quotations & Draft Orders",
    quotations,
    statusFilter,
    products,
    customers,
    counts: {
      all: allQuotes.length,
      draft: allQuotes.filter((q) => q.status === "draft").length,
      converted: allQuotes.filter((q) => q.status === "converted").length,
      cancelled: allQuotes.filter((q) => q.status === "cancelled").length,
    },
    draftValue,
  });
});

router.post("/create", requireLogin, (req, res) => {
  const shopId = getShopId(req);
  const customerId = req.body.customer_id ? parseInt(req.body.customer_id, 10) : null;
  const customer = customerId ? db.customers.get(customerId) : null;
  if (customer && !isShopAccessible(req, customer)) {
    flash(req, "danger", "Invalid customer selected.");
    return res.redirect("/quotations/");
  }

  let productIds = req.body.product_id || [];
  let quantities = req.body.quantity || [];
  if (!Array.isArray(productIds)) productIds = [productIds];
  if (!Array.isArray(quantities)) quantities = [quantities];

  const items = [];
  let subtotal = 0;

  for (let i = 0; i < productIds.length; i++) {
    const pid = parseInt(productIds[i], 10);
    const qty = parseInt(quantities[i], 10);
    if (!pid || !qty || qty <= 0) continue;
    const product = db.products.get(pid);
    if (!product || !isShopAccessible(req, product)) continue;
    const lineTotal = product.selling_price * qty;
    subtotal += lineTotal;
    items.push({
      product_id: product.id,
      name: product.name,
      quantity: qty,
      unit_price: product.selling_price,
      subtotal: lineTotal,
    });
  }

  if (!items.length) {
    flash(req, "danger", "Add at least one product to create a quotation.");
    return res.redirect("/quotations/");
  }

  const discountRaw = Number(req.body.discount_amount) || 0;
  const discountType = req.body.discount_type === "percent" ? "percent" : "fixed";
  const discountAmount = computeDiscount(subtotal, discountRaw, discountType);
  const totalAmount = Math.max(0, subtotal - discountAmount);
  const notes = String(req.body.notes || "").trim();

  const quote = db.quotations.insert({
    shop_id: shopId,
    customer_id: customer ? customer.id : null,
    created_by: req.currentUser.id,
    status: "draft",
    items,
    subtotal,
    discount_amount: discountAmount,
    total_amount: totalAmount,
    notes,
    sale_id: null,
    created_at: new Date(),
  });

  flash(req, "success", `Created quotation #${quote.id} (KSh ${formatMoney(totalAmount)}).`);
  return res.redirect(`/quotations/${quote.id}`);
});

router.get("/:id", requireLogin, (req, res) => {
  const quoteId = parseInt(req.params.id, 10);
  const quote = db.quotations.get(quoteId);
  if (!quote || !isShopAccessible(req, quote)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Quotation not found.",
    });
  }

  const customer = quote.customer_id ? db.customers.get(quote.customer_id) : null;
  const creator = quote.created_by ? db.users.get(quote.created_by) : null;
  const shop = db.shops.get(quote.shop_id);
  const branches = db.branches
    .filter((b) => b.shop_id === quote.shop_id && b.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));

  return res.render("quotations/detail", {
    title: `Quotation #${quote.id}`,
    pageTitle: `Quotation #${quote.id}`,
    quote,
    customer,
    creator,
    shop,
    branches,
  });
});

router.post("/:id/convert", requireLogin, (req, res) => {
  const quoteId = parseInt(req.params.id, 10);
  const quote = db.quotations.get(quoteId);
  if (!quote || !isShopAccessible(req, quote)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Quotation not found.",
    });
  }

  if (quote.status !== "draft") {
    flash(req, "warning", "Only draft quotations can be converted to a sale.");
    return res.redirect(`/quotations/${quote.id}`);
  }

  const paymentMethod = req.body.payment_method;
  if (!["cash","account"].includes(paymentMethod)) {
    flash(req,"warning","Electronic payment unavailable in this demo. Quotation unchanged; no payment confirmed.");
    return res.redirect(303,`/quotations/${quote.id}`);
  }
  const branchId = req.body.branch_id ? parseInt(req.body.branch_id, 10) : null;

  try {
    const cartItems = quote.items.map((item) => ({
      product_id: item.product_id,
      quantity: item.quantity,
    }));

    const sale = createSaleFromCart({
      cartItems,
      cashierId: req.currentUser.id,
      shopId: quote.shop_id,
      paymentMethod,
      discountAmount: quote.discount_amount || 0,
      discountType: "fixed",
      customerId: quote.customer_id || null,
      branchId,
      notes: quote.notes ? `From Quote #${quote.id}: ${quote.notes}` : `Converted from Quote #${quote.id}`,
    });

    quote.status = "converted";
    quote.sale_id = sale.id;
    flash(req, "success", `Quotation #${quote.id} converted to synthetic demo sale #${sale.id}.`);
    return res.redirect(`/sales/receipt/${sale.id}`);
  } catch (e) {
    flash(req, "danger", e.message || "Could not convert quotation to sale.");
    return res.redirect(`/quotations/${quote.id}`);
  }
});

router.post("/:id/cancel", requireLogin, (req, res) => {
  const quoteId = parseInt(req.params.id, 10);
  const quote = db.quotations.get(quoteId);
  if (!quote || !isShopAccessible(req, quote)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Quotation not found.",
    });
  }
  if (quote.status !== "draft") {
    flash(req, "warning", "Only draft quotations can be cancelled.");
  } else {
    quote.status = "cancelled";
    flash(req, "info", `Quotation #${quote.id} cancelled.`);
  }
  return res.redirect(`/quotations/${quote.id}`);
});

export default router;
