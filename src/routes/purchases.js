import express from "express";
import { db, logStockMove } from "../store.js";
import { flash, getShopId, isShopAccessible, requireLogin, requireRole } from "../middleware.js";
import { formatMoney } from "../utils.js";

const router = express.Router();

router.get("/", requireLogin, requireRole("owner", "manager"), (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot manage shop purchases directly.",
    });
  }

  const shopId = getShopId(req);
  const suppliers = db.suppliers
    .filter((s) => s.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const products = db.products
    .filter((p) => p.shop_id === shopId && p.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));

  const orders = db.purchaseOrders
    .filter((po) => po.shop_id === shopId)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((po) => {
      const supplier = db.suppliers.get(po.supplier_id);
      const creator = db.users.get(po.created_by);
      const items = db.purchaseOrderItems
        .filter((i) => i.po_id === po.id)
        .map((i) => ({ ...i, product: db.products.get(i.product_id) }));
      return { ...po, supplier, creator, items };
    });

  const openPoCount = orders.filter((po) => po.status === "ordered").length;
  const openPoValue = orders
    .filter((po) => po.status === "ordered")
    .reduce((acc, po) => acc + po.total_amount, 0);
  const receivedTotal = orders
    .filter((po) => po.status === "received")
    .reduce((acc, po) => acc + po.total_amount, 0);

  return res.render("purchases/index", {
    title: "Purchases",
    pageTitle: "Suppliers & Purchase Orders",
    suppliers,
    products,
    orders,
    openPoCount,
    openPoValue,
    receivedTotal,
  });
});

router.post("/suppliers/add", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const name = String(req.body.name || "").trim();
  const contactPerson = String(req.body.contact_person || "").trim();
  const phone = String(req.body.phone || "").trim();
  const email = String(req.body.email || "").trim();
  const paymentTerms = String(req.body.payment_terms || "Cash on Delivery").trim();

  if (!name) {
    flash(req, "danger", "Supplier name is required.");
    return res.redirect("/purchases/");
  }

  db.suppliers.insert({
    shop_id: getShopId(req),
    name,
    contact_person: contactPerson,
    phone,
    email,
    payment_terms: paymentTerms,
    created_at: new Date(),
  });

  flash(req, "success", `Added supplier ${name}.`);
  return res.redirect("/purchases/");
});

router.post("/create", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const supplierId = parseInt(req.body.supplier_id, 10);
  const supplier = db.suppliers.get(supplierId);
  if (!supplier || !isShopAccessible(req, supplier)) {
    flash(req, "danger", "Select a valid supplier.");
    return res.redirect("/purchases/");
  }

  let productIds = req.body.product_id || [];
  let quantities = req.body.quantity || [];
  let unitCosts = req.body.unit_cost || [];
  if (!Array.isArray(productIds)) productIds = [productIds];
  if (!Array.isArray(quantities)) quantities = [quantities];
  if (!Array.isArray(unitCosts)) unitCosts = [unitCosts];

  const lines = [];
  let totalAmount = 0;

  for (let i = 0; i < productIds.length; i++) {
    const pid = parseInt(productIds[i], 10);
    const qty = parseInt(quantities[i], 10);
    if (!pid || !qty || qty <= 0) continue;
    const product = db.products.get(pid);
    if (!product || !isShopAccessible(req, product)) continue;
    const parsedCost = unitCosts[i] !== "" && unitCosts[i] !== undefined ? Number(unitCosts[i]) : NaN;
    const unitCost = !isNaN(parsedCost) && parsedCost >= 0 ? parsedCost : product.buying_price;
    const subtotal = unitCost * qty;
    totalAmount += subtotal;
    lines.push({ product_id: product.id, quantity: qty, unit_cost: unitCost, subtotal });
  }

  if (!lines.length) {
    flash(req, "danger", "Add at least one valid line item to create a purchase order.");
    return res.redirect("/purchases/");
  }

  const expectedDateRaw = String(req.body.expected_date || "").trim();
  const expectedDate = expectedDateRaw ? new Date(`${expectedDateRaw}T12:00:00Z`) : null;
  const notes = String(req.body.notes || "").trim();

  const po = db.purchaseOrders.insert({
    shop_id: shopId,
    supplier_id: supplier.id,
    status: "ordered",
    expected_date: expectedDate && !isNaN(expectedDate.getTime()) ? expectedDate : null,
    total_amount: totalAmount,
    notes,
    created_by: req.currentUser.id,
    created_at: new Date(),
    received_at: null,
  });

  for (const line of lines) {
    db.purchaseOrderItems.insert({
      po_id: po.id,
      product_id: line.product_id,
      quantity: line.quantity,
      unit_cost: line.unit_cost,
      subtotal: line.subtotal,
    });
  }

  flash(req, "success", `Created Purchase Order #${po.id} (KSh ${formatMoney(totalAmount)}).`);
  return res.redirect("/purchases/");
});

router.post("/:id/receive", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const poId = parseInt(req.params.id, 10);
  const po = db.purchaseOrders.get(poId);
  if (!po || !isShopAccessible(req, po)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Purchase order not found.",
    });
  }
  if (po.status !== "ordered") {
    flash(req, "warning", "Only ordered purchase orders can be received.");
    return res.redirect("/purchases/");
  }

  const items = db.purchaseOrderItems.filter((i) => i.po_id === po.id);
  let totalUnits = 0;

  for (const item of items) {
    const product = db.products.get(item.product_id);
    if (!product) continue;
    product.stock_quantity += item.quantity;
    if (item.unit_cost > 0) {
      product.buying_price = item.unit_cost;
    }
    totalUnits += item.quantity;
    logStockMove({
      shopId: po.shop_id,
      productId: product.id,
      type: "purchase",
      qtyChange: item.quantity,
      qtyAfter: product.stock_quantity,
      reference: `PO #${po.id}`,
      userId: req.currentUser.id,
    });
  }

  po.status = "received";
  po.received_at = new Date();
  flash(req, "success", `Received PO #${po.id}: added ${totalUnits} units to stock.`);
  return res.redirect("/purchases/");
});

router.post("/:id/cancel", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const poId = parseInt(req.params.id, 10);
  const po = db.purchaseOrders.get(poId);
  if (!po || !isShopAccessible(req, po)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Purchase order not found.",
    });
  }
  if (po.status !== "ordered") {
    flash(req, "warning", "Only open purchase orders can be cancelled.");
  } else {
    po.status = "cancelled";
    flash(req, "info", `Purchase Order #${po.id} cancelled.`);
  }
  return res.redirect("/purchases/");
});

export default router;
