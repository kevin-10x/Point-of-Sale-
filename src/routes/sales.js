import express from "express";
import { config } from "../config.js";
import { db, decorateProduct, decorateSale, getActiveSession } from "../store.js";
import { flash, getShopId, isShopAccessible, requireLogin, requireRole } from "../middleware.js";
import {
  calculateSaleTotals,
  computeDiscount,
  createSaleFromCart,
  LOYALTY_POINT_VALUE,
  refundSale,
} from "../utils.js";
import { initiateSalePayment } from "../paymentHandlers.js";

const router = express.Router();

function getCart(req) {
  if (!Array.isArray(req.session.cart)) req.session.cart = [];
  return req.session.cart;
}

function setCart(req, cart) {
  req.session.cart = cart;
}

function buildCartSnapshot(req, shopId) {
  const cart = getCart(req);
  const items = [];
  let subtotal = 0;

  for (const item of cart) {
    const product = db.products.get(item.product_id);
    if (product && product.shop_id === shopId) {
      const lineTotal = product.selling_price * item.quantity;
      subtotal += lineTotal;
      items.push({
        product_id: product.id,
        name: product.name,
        barcode: product.barcode || "",
        price: product.selling_price,
        quantity: item.quantity,
        subtotal: lineTotal,
        stock: product.stock_quantity,
      });
    }
  }

  const shop = db.shops.get(shopId);
  const taxRate = shop ? Number(shop.tax_rate) || 0 : 0;
  const count = items.reduce((acc, i) => acc + i.quantity, 0);
  return { items, subtotal, taxRate, count };
}

router.get("/", requireLogin, (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot access the shop POS directly.",
    });
  }

  const shopId = getShopId(req);
  const products = db.products
    .filter((p) => p.shop_id === shopId && p.is_active)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(decorateProduct);

  const categories = db.categories
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const customers = db.customers
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const branches = db.branches
    .filter((b) => b.shop_id === shopId && b.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));

  const heldSales = db.heldSales
    .filter((h) => h.shop_id === shopId)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const snapshot = buildCartSnapshot(req, shopId);
  const activeSession = getActiveSession(shopId);

  return res.render("sales/index", {
    title: "Point of Sale",
    pageTitle: "Point of Sale",
    products,
    categories,
    customers,
    branches,
    heldSales,
    activeSession,
    loyaltyPointValue: LOYALTY_POINT_VALUE,
    cart: snapshot.items,
    cartTotal: snapshot.subtotal,
    cartCount: snapshot.count,
    taxRate: snapshot.taxRate,
    mpesaEnabled: config.MPESA_ENABLED,
  });
});

router.get("/cart", requireLogin, (req, res) => {
  const shopId = getShopId(req);
  return res.json(buildCartSnapshot(req, shopId));
});

router.get("/search", requireLogin, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const shopId = getShopId(req);
  if (!q) return res.json([]);

  const products = db.products
    .filter(
      (p) =>
        p.shop_id === shopId &&
        p.is_active &&
        p.stock_quantity > 0 &&
        (p.name.toLowerCase().includes(q) ||
          (p.barcode && p.barcode.toLowerCase().includes(q)))
    )
    .slice(0, 20)
    .map((p) => ({
      id: p.id,
      name: p.name,
      barcode: p.barcode,
      price: p.selling_price,
      stock: p.stock_quantity,
    }));

  return res.json(products);
});

router.post("/cart/add", requireLogin, (req, res) => {
  const productId = parseInt(req.body?.product_id, 10);
  const quantity = parseInt(req.body?.quantity ?? 1, 10);

  const product = db.products.get(productId);
  if (!product || !product.is_active || !isShopAccessible(req, product)) {
    return res.status(404).json({ error: "Product not found" });
  }
  if (!quantity || quantity <= 0) {
    return res.status(400).json({ error: "Invalid quantity" });
  }

  const cart = getCart(req);
  const existing = cart.find((i) => i.product_id === productId);
  if (existing) {
    const newQty = existing.quantity + quantity;
    if (newQty > product.stock_quantity) {
      return res.status(400).json({ error: `Only ${product.stock_quantity} in stock` });
    }
    existing.quantity = newQty;
  } else {
    if (quantity > product.stock_quantity) {
      return res.status(400).json({ error: `Only ${product.stock_quantity} in stock` });
    }
    cart.push({ product_id: productId, quantity });
  }

  setCart(req, cart);
  const snapshot = buildCartSnapshot(req, getShopId(req));
  return res.json({ success: true, cart_count: snapshot.count, cart: snapshot });
});

router.post("/cart/update", requireLogin, (req, res) => {
  const productId = parseInt(req.body?.product_id, 10);
  const quantity = parseInt(req.body?.quantity ?? 0, 10);

  const product = db.products.get(productId);
  if (!product || !isShopAccessible(req, product)) {
    return res.status(404).json({ error: "Product not found" });
  }

  let cart = getCart(req);
  if (quantity <= 0) {
    cart = cart.filter((i) => i.product_id !== productId);
  } else {
    if (quantity > product.stock_quantity) {
      return res.status(400).json({ error: `Only ${product.stock_quantity} in stock` });
    }
    const item = cart.find((i) => i.product_id === productId);
    if (item) item.quantity = quantity;
  }

  setCart(req, cart);
  const snapshot = buildCartSnapshot(req, getShopId(req));
  return res.json({ success: true, cart: snapshot });
});

router.post("/cart/remove", requireLogin, (req, res) => {
  const productId = parseInt(req.body?.product_id, 10);
  const cart = getCart(req).filter((i) => i.product_id !== productId);
  setCart(req, cart);
  const snapshot = buildCartSnapshot(req, getShopId(req));
  return res.json({ success: true, cart: snapshot });
});

router.post("/cart/clear", requireLogin, (req, res) => {
  setCart(req, []);
  const snapshot = buildCartSnapshot(req, getShopId(req));
  return res.json({ success: true, cart: snapshot });
});

router.post("/cart/hold", requireLogin, (req, res) => {
  const cart = getCart(req);
  if (!cart.length) {
    return res.status(400).json({ error: "Cart is empty" });
  }
  const shopId = getShopId(req);
  const label = String(req.body?.label || "").trim() || `Held Order`;
  const snapshot = buildCartSnapshot(req, shopId);

  const held = db.heldSales.insert({
    shop_id: shopId,
    cashier_id: req.currentUser.id,
    label,
    items: cart.map((i) => ({ ...i })),
    item_count: snapshot.count,
    subtotal: snapshot.subtotal,
    created_at: new Date(),
  });

  setCart(req, []);
  return res.json({
    success: true,
    held,
    heldSales: db.heldSales
      .filter((h) => h.shop_id === shopId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
    cart: buildCartSnapshot(req, shopId),
  });
});

router.post("/cart/resume/:heldId", requireLogin, (req, res) => {
  const heldId = parseInt(req.params.heldId, 10);
  const held = db.heldSales.get(heldId);
  if (!held || !isShopAccessible(req, held)) {
    return res.status(404).json({ error: "Held order not found" });
  }

  // Only keep items with valid stock
  const restored = [];
  for (const item of held.items) {
    const product = db.products.get(item.product_id);
    if (product && product.is_active && product.stock_quantity > 0) {
      restored.push({
        product_id: product.id,
        quantity: Math.min(item.quantity, product.stock_quantity),
      });
    }
  }
  setCart(req, restored);
  db.heldSales.delete(heldId);
  const shopId = getShopId(req);
  return res.json({
    success: true,
    heldSales: db.heldSales
      .filter((h) => h.shop_id === shopId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
    cart: buildCartSnapshot(req, shopId),
  });
});

router.post("/cart/held/:heldId/delete", requireLogin, (req, res) => {
  const heldId = parseInt(req.params.heldId, 10);
  const held = db.heldSales.get(heldId);
  if (!held || !isShopAccessible(req, held)) {
    return res.status(404).json({ error: "Held order not found" });
  }
  db.heldSales.delete(heldId);
  const shopId = getShopId(req);
  return res.json({
    success: true,
    heldSales: db.heldSales
      .filter((h) => h.shop_id === shopId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
  });
});

router.post("/cart/quote", requireLogin, (req, res) => {
  const cart = getCart(req);
  if (!cart.length) {
    flash(req, "warning", "Add items to the cart before saving a quotation.");
    return res.redirect("/sales/");
  }

  const shopId = getShopId(req);
  const customerId = req.body.customer_id ? parseInt(req.body.customer_id, 10) : null;
  const customer = customerId ? db.customers.get(customerId) : null;
  const discountRaw = Number(req.body.discount_amount) || 0;
  const discountType = req.body.discount_type === "percent" ? "percent" : "fixed";
  const notes = String(req.body.notes || "").trim();

  const snapshot = buildCartSnapshot(req, shopId);
  const discountAmount = computeDiscount(snapshot.subtotal, discountRaw, discountType);
  const totalAmount = Math.max(0, snapshot.subtotal - discountAmount);

  const quote = db.quotations.insert({
    shop_id: shopId,
    customer_id: customer && customer.shop_id === shopId ? customer.id : null,
    created_by: req.currentUser.id,
    status: "draft",
    items: snapshot.items.map((i) => ({
      product_id: i.product_id,
      name: i.name,
      quantity: i.quantity,
      unit_price: i.price,
      subtotal: i.subtotal,
    })),
    subtotal: snapshot.subtotal,
    discount_amount: discountAmount,
    total_amount: totalAmount,
    notes,
    sale_id: null,
    created_at: new Date(),
  });

  setCart(req, []);
  flash(req, "success", `Saved cart as Quotation #${quote.id}.`);
  return res.redirect(`/quotations/${quote.id}`);
});

router.post("/checkout", requireLogin, async (req, res) => {
  const cart = getCart(req);
  if (!cart.length) {
    flash(req, "warning", "Cart is empty.");
    return res.redirect("/sales/");
  }

  const shopId = getShopId(req);
  const paymentMethod = req.body.payment_method || "cash";
  const discountRaw = Number(req.body.discount_amount) || 0;
  const discountType = req.body.discount_type === "percent" ? "percent" : "fixed";
  const customerId = req.body.customer_id ? parseInt(req.body.customer_id, 10) : null;
  const branchId = req.body.branch_id ? parseInt(req.body.branch_id, 10) : null;
  const notes = req.body.notes || null;
  const amountTendered = req.body.amount_tendered !== undefined ? req.body.amount_tendered : null;
  const mpesaPhone = String(req.body.mpesa_phone || "").trim();
  const pointsToRedeem = Math.max(0, parseInt(req.body.points_to_redeem, 10) || 0);
  const splitBreakdown =
    paymentMethod === "split"
      ? {
          cash: Number(req.body.split_cash) || 0,
          mpesa: Number(req.body.split_mpesa) || 0,
          card: Number(req.body.split_card) || 0,
        }
      : null;

  const { totalAmount: subtotal } = calculateSaleTotals(cart);
  const manualDiscount = computeDiscount(subtotal, discountRaw, discountType);
  let loyaltyDiscount = 0;
  if (customerId && pointsToRedeem > 0) {
    const cust = db.customers.get(customerId);
    if (cust && cust.shop_id === shopId) {
      const usablePts = Math.min(
        cust.loyalty_points,
        pointsToRedeem,
        Math.floor(Math.max(0, subtotal - manualDiscount) / LOYALTY_POINT_VALUE)
      );
      loyaltyDiscount = usablePts * LOYALTY_POINT_VALUE;
    }
  }
  const resolvedDiscount = Math.min(subtotal, manualDiscount + loyaltyDiscount);
  const shop = db.shops.get(shopId);
  const taxRate = shop ? Number(shop.tax_rate) || 0 : 0;
  const afterDiscount = Math.max(0, subtotal - resolvedDiscount);
  const payAmount = afterDiscount + (taxRate > 0 ? (afterDiscount * taxRate) / 100 : 0);

  if (paymentMethod === "mpesa") {
    if (payAmount < 1) {
      flash(req, "warning", "M-Pesa amount must be at least KSh 1.");
      return res.redirect("/sales/");
    }
    if (!mpesaPhone) {
      flash(req, "danger", "Enter customer M-Pesa phone number.");
      return res.redirect("/sales/");
    }

    try {
      const payment = await initiateSalePayment({
        shopId,
        cashierId: req.currentUser.id,
        phone: mpesaPhone,
        amount: payAmount,
        cartItems: cart,
        discountAmount: resolvedDiscount,
        customerId,
        branchId,
        notes,
      });
      if (payment.status === "completed") {
        setCart(req, []);
        flash(req, "success", "M-Pesa payment received. Sale completed.");
        return res.redirect(`/sales/receipt/${payment.sale_id}`);
      }
      return res.redirect(`/sales/mpesa/${payment.id}`);
    } catch (e) {
      flash(req, "danger", e.message);
      return res.redirect("/sales/");
    }
  }

  try {
    const sale = createSaleFromCart({
      cartItems: cart,
      cashierId: req.currentUser.id,
      shopId,
      paymentMethod,
      discountAmount: discountRaw,
      discountType,
      pointsToRedeem,
      customerId,
      branchId,
      notes,
      amountTendered,
      splitBreakdown,
    });
    setCart(req, []);
    flash(req, "success", `Sale #${sale.id} completed.`);
    return res.redirect(`/sales/receipt/${sale.id}`);
  } catch (e) {
    flash(req, "danger", e.message || "Checkout failed. Please try again.");
    return res.redirect("/sales/");
  }
});

router.post("/:saleId/refund", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const saleId = parseInt(req.params.saleId, 10);
  const sale = db.sales.get(saleId);
  if (!sale || !isShopAccessible(req, sale)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Sale not found.",
    });
  }

  try {
    refundSale(saleId, req.currentUser.id);
    flash(req, "success", `Sale #${saleId} refunded and stock restored.`);
  } catch (e) {
    flash(req, "danger", e.message);
  }
  const back = req.body.redirect_to === "receipt" ? `/sales/receipt/${saleId}` : "/sales/history";
  return res.redirect(back);
});

router.get("/mpesa/:paymentId", requireLogin, (req, res) => {
  const paymentId = parseInt(req.params.paymentId, 10);
  const payment = db.mpesaPayments.get(paymentId);
  if (!payment || payment.payment_type !== "sale" || !isShopAccessible(req, payment)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Payment not found.",
    });
  }
  return res.render("sales/mpesa_pending", {
    title: "M-Pesa Payment",
    pageTitle: "M-Pesa Payment",
    payment,
  });
});

router.get("/receipt/:saleId", requireLogin, (req, res) => {
  const saleId = parseInt(req.params.saleId, 10);
  const rawSale = db.sales.get(saleId);
  if (!rawSale || !isShopAccessible(req, rawSale)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Receipt not found.",
    });
  }
  const sale = decorateSale(rawSale);
  return res.render("sales/receipt", {
    title: `Receipt #${sale.id}`,
    pageTitle: `Receipt #${sale.id}`,
    sale,
    shop: req.currentUser.shop || db.shops.get(sale.shop_id),
  });
});

router.get("/history", requireLogin, (req, res) => {
  const shopId = getShopId(req);
  const salesList = db.sales
    .filter((s) => (req.currentUser.is_super_admin ? true : s.shop_id === shopId))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 150)
    .map(decorateSale);

  const completedRevenue = salesList
    .filter((s) => s.status !== "refunded")
    .reduce((acc, s) => acc + s.total_amount, 0);
  const refundedCount = salesList.filter((s) => s.status === "refunded").length;

  return res.render("sales/history", {
    title: "Sales History",
    pageTitle: "Sales History",
    sales: salesList,
    completedRevenue,
    refundedCount,
  });
});

export default router;
