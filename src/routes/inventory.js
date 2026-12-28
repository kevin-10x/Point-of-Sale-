import express from "express";
import {
  createBranch,
  createCategory,
  createCustomer,
  createProduct,
  createUser,
  db,
  decorateProduct,
  logStockMove,
} from "../store.js";
import { flash, getShopId, isShopAccessible, requireLogin, requireRole } from "../middleware.js";
import { formatMoney } from "../utils.js";

const router = express.Router();

router.get("/", requireLogin, (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot view shop inventory directly.",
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

  const lowStockCount = products.filter((p) => p.is_low_stock).length;
  const totalUnits = products.reduce((acc, p) => acc + p.stock_quantity, 0);
  const inventoryValue = products.reduce((acc, p) => acc + p.buying_price * p.stock_quantity, 0);
  const retailValue = products.reduce((acc, p) => acc + p.selling_price * p.stock_quantity, 0);

  return res.render("inventory/index", {
    title: "Inventory",
    pageTitle: "Inventory",
    products,
    categories,
    lowStockCount,
    totalUnits,
    inventoryValue,
    potentialProfit: retailValue - inventoryValue,
  });
});

router.get("/export", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const products = db.products
    .filter((p) => p.shop_id === shopId && p.is_active)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(decorateProduct);

  const lines = ["id,name,barcode,category,buying_price,selling_price,margin_pct,stock_quantity,low_stock_threshold,stock_value"];
  for (const p of products) {
    const cat = p.category ? p.category.name : "";
    const safeName = `"${String(p.name).replace(/"/g, '""')}"`;
    lines.push(
      `${p.id},${safeName},${p.barcode || ""},${cat},${p.buying_price.toFixed(2)},${p.selling_price.toFixed(2)},${p.profit_margin.toFixed(1)},${p.stock_quantity},${p.low_stock_threshold},${(p.buying_price * p.stock_quantity).toFixed(2)}`
    );
  }
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", "attachment; filename=inventory.csv");
  return res.send(lines.join("\n"));
});

router.get("/products/add", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const categories = db.categories
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  return res.render("inventory/product_form", {
    title: "Add Product",
    pageTitle: "Inventory / Add Product",
    categories,
    product: {
      name: "",
      barcode: "",
      category_id: 0,
      buying_price: "",
      selling_price: "",
      stock_quantity: 0,
      low_stock_threshold: 5,
    },
    formAction: "/inventory/products/add",
  });
});

router.post("/products/add", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const categories = db.categories
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const name = String(req.body.name || "").trim();
  const barcode = String(req.body.barcode || "").trim() || null;
  const categoryIdRaw = parseInt(req.body.category_id, 10);
  const categoryId = categoryIdRaw > 0 ? categoryIdRaw : null;
  const buyingPrice = Number(req.body.buying_price);
  const sellingPrice = Number(req.body.selling_price);
  const stockQuantity = parseInt(req.body.stock_quantity, 10);
  const lowStockThreshold = parseInt(req.body.low_stock_threshold, 10);

  if (!name || isNaN(buyingPrice) || buyingPrice < 0 || isNaN(sellingPrice) || sellingPrice < 0) {
    res.locals.flashes = [{ category: "danger", message: "Please provide valid product details." }];
    return res.render("inventory/product_form", {
      title: "Add Product",
      pageTitle: "Inventory / Add Product",
      categories,
      product: req.body,
      formAction: "/inventory/products/add",
    });
  }

  if (barcode) {
    const existing = db.products.find((p) => p.shop_id === shopId && p.barcode === barcode);
    if (existing) {
      res.locals.flashes = [
        { category: "danger", message: "A product with this barcode already exists." },
      ];
      return res.render("inventory/product_form", {
        title: "Add Product",
        pageTitle: "Inventory / Add Product",
        categories,
        product: req.body,
        formAction: "/inventory/products/add",
      });
    }
  }

  createProduct({
    shop_id: shopId,
    name,
    barcode,
    category_id: categoryId,
    buying_price: buyingPrice,
    selling_price: sellingPrice,
    stock_quantity: isNaN(stockQuantity) ? 0 : Math.max(0, stockQuantity),
    low_stock_threshold: isNaN(lowStockThreshold) ? 5 : Math.max(0, lowStockThreshold),
  });

  flash(req, "success", "Product added successfully.");
  return res.redirect("/inventory/");
});

router.get("/products/:productId/edit", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const product = db.products.get(parseInt(req.params.productId, 10));
  if (!product || !isShopAccessible(req, product)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Product not found.",
    });
  }

  const categories = db.categories
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  return res.render("inventory/product_form", {
    title: "Edit Product",
    pageTitle: "Inventory / Edit Product",
    categories,
    product,
    formAction: `/inventory/products/${product.id}/edit`,
  });
});

router.post("/products/:productId/edit", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const product = db.products.get(parseInt(req.params.productId, 10));
  if (!product || !isShopAccessible(req, product)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Product not found.",
    });
  }

  const categories = db.categories
    .filter((c) => c.shop_id === shopId)
    .sort((a, b) => a.name.localeCompare(b.name));

  const name = String(req.body.name || "").trim();
  const barcode = String(req.body.barcode || "").trim() || null;
  const categoryIdRaw = parseInt(req.body.category_id, 10);
  const categoryId = categoryIdRaw > 0 ? categoryIdRaw : null;
  const buyingPrice = Number(req.body.buying_price);
  const sellingPrice = Number(req.body.selling_price);
  const stockQuantity = parseInt(req.body.stock_quantity, 10);
  const lowStockThreshold = parseInt(req.body.low_stock_threshold, 10);

  if (!name || isNaN(buyingPrice) || buyingPrice < 0 || isNaN(sellingPrice) || sellingPrice < 0) {
    res.locals.flashes = [{ category: "danger", message: "Please provide valid product details." }];
    return res.render("inventory/product_form", {
      title: "Edit Product",
      pageTitle: "Inventory / Edit Product",
      categories,
      product: { ...product, ...req.body },
      formAction: `/inventory/products/${product.id}/edit`,
    });
  }

  if (barcode) {
    const existing = db.products.find(
      (p) => p.shop_id === shopId && p.barcode === barcode && p.id !== product.id
    );
    if (existing) {
      res.locals.flashes = [
        { category: "danger", message: "A product with this barcode already exists." },
      ];
      return res.render("inventory/product_form", {
        title: "Edit Product",
        pageTitle: "Inventory / Edit Product",
        categories,
        product: { ...product, ...req.body },
        formAction: `/inventory/products/${product.id}/edit`,
      });
    }
  }

  product.name = name;
  product.barcode = barcode;
  product.category_id = categoryId;
  product.buying_price = buyingPrice;
  product.selling_price = sellingPrice;
  product.stock_quantity = isNaN(stockQuantity) ? 0 : Math.max(0, stockQuantity);
  product.low_stock_threshold = isNaN(lowStockThreshold) ? 5 : Math.max(0, lowStockThreshold);

  flash(req, "success", "Product updated.");
  return res.redirect("/inventory/");
});

router.post("/products/:productId/restock", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const product = db.products.get(parseInt(req.params.productId, 10));
  if (!product || !isShopAccessible(req, product)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Product not found.",
    });
  }
  const qty = parseInt(req.body.quantity, 10);
  if (!qty || qty <= 0) {
    flash(req, "danger", "Enter a valid restock quantity greater than zero.");
  } else {
    product.stock_quantity += qty;
    logStockMove({
      shopId: product.shop_id,
      productId: product.id,
      type: "restock",
      qtyChange: qty,
      qtyAfter: product.stock_quantity,
      reference: "Quick restock",
      userId: req.currentUser.id,
    });
    flash(req, "success", `Added ${qty} units to ${product.name}. New stock: ${product.stock_quantity}.`);
  }
  return res.redirect("/inventory/");
});

router.get("/moves", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const typeFilter = String(req.query.type || "all");
  const allMoves = db.stockMoves
    .filter((m) => m.shop_id === shopId)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((m) => ({
      ...m,
      product: db.products.get(m.product_id),
      user: m.user_id ? db.users.get(m.user_id) : null,
    }));

  const moves = typeFilter === "all" ? allMoves : allMoves.filter((m) => m.type === typeFilter);
  const products = db.products
    .filter((p) => p.shop_id === shopId && p.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));

  return res.render("inventory/moves", {
    title: "Stock Moves",
    pageTitle: "Stock Movements Ledger",
    moves,
    products,
    typeFilter,
  });
});

router.post("/adjust", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const productId = parseInt(req.body.product_id, 10);
  const product = db.products.get(productId);
  if (!product || !isShopAccessible(req, product)) {
    flash(req, "danger", "Select a valid product.");
    return res.redirect("/inventory/moves");
  }

  const qtyChange = parseInt(req.body.qty_change, 10);
  const reason = String(req.body.reason || "").trim() || "Manual stock adjustment";
  if (!qtyChange || isNaN(qtyChange)) {
    flash(req, "danger", "Enter a non-zero quantity adjustment (use negative numbers to deduct).");
    return res.redirect("/inventory/moves");
  }

  if (product.stock_quantity + qtyChange < 0) {
    flash(
      req,
      "danger",
      `Cannot reduce ${product.name} below 0 (current stock: ${product.stock_quantity}).`
    );
    return res.redirect("/inventory/moves");
  }

  product.stock_quantity += qtyChange;
  logStockMove({
    shopId: product.shop_id,
    productId: product.id,
    type: "adjustment",
    qtyChange,
    qtyAfter: product.stock_quantity,
    reference: reason,
    userId: req.currentUser.id,
  });

  flash(
    req,
    "success",
    `Adjusted ${product.name} by ${qtyChange > 0 ? "+" : ""}${qtyChange}. New stock: ${product.stock_quantity}.`
  );
  return res.redirect("/inventory/moves");
});

router.post("/products/:productId/delete", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const product = db.products.get(parseInt(req.params.productId, 10));
  if (!product || !isShopAccessible(req, product)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Product not found.",
    });
  }
  product.is_active = false;
  flash(req, "info", "Product deactivated.");
  return res.redirect("/inventory/");
});

router.post("/categories/add", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) {
    flash(req, "danger", "Invalid category name.");
  } else {
    createCategory({ shop_id: getShopId(req), name });
    flash(req, "success", "Category added.");
  }
  return res.redirect("/inventory/");
});

router.get("/customers", requireLogin, (req, res) => {
  const shopId = getShopId(req);
  const shopSales = db.sales.filter(
    (s) => s.shop_id === shopId && (s.status || "completed") !== "refunded"
  );
  const customers = db.customers
    .filter((c) => (req.currentUser.is_super_admin ? true : c.shop_id === shopId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => {
      const orders = shopSales.filter((s) => s.customer_id === c.id);
      return {
        ...c,
        order_count: orders.length,
        total_spent: orders.reduce((acc, s) => acc + s.total_amount, 0),
      };
    });

  return res.render("inventory/customers", {
    title: "Customers",
    pageTitle: "Customers",
    customers,
  });
});

router.post("/customers/add", requireLogin, (req, res) => {
  const name = String(req.body.name || "").trim();
  const phone = String(req.body.phone || "").trim();
  const email = String(req.body.email || "").trim();
  if (!name) {
    flash(req, "danger", "Could not add customer.");
  } else {
    createCustomer({ shop_id: getShopId(req), name, phone, email });
    flash(req, "success", "Customer added.");
  }
  return res.redirect("/inventory/customers");
});

router.post("/customers/:customerId/edit", requireLogin, (req, res) => {
  const customer = db.customers.get(parseInt(req.params.customerId, 10));
  if (!customer || !isShopAccessible(req, customer)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Customer not found.",
    });
  }
  const name = String(req.body.name || "").trim();
  if (!name) {
    flash(req, "danger", "Customer name is required.");
  } else {
    customer.name = name;
    customer.phone = String(req.body.phone || "").trim();
    customer.email = String(req.body.email || "").trim();
    flash(req, "success", `Updated ${customer.name}.`);
  }
  return res.redirect("/inventory/customers");
});

router.post("/customers/:customerId/delete", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const customer = db.customers.get(parseInt(req.params.customerId, 10));
  if (!customer || !isShopAccessible(req, customer)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Customer not found.",
    });
  }
  db.customers.delete(customer.id);
  flash(req, "info", `Removed ${customer.name}.`);
  return res.redirect("/inventory/customers");
});

router.post("/customers/:customerId/pay", requireLogin, (req, res) => {
  const customer = db.customers.get(parseInt(req.params.customerId, 10));
  if (!customer || !isShopAccessible(req, customer)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Customer not found.",
    });
  }
  const amount = Number(req.body.amount);
  const currentDue = Number(customer.balance_due) || 0;
  if (isNaN(amount) || amount <= 0) {
    flash(req, "danger", "Enter a valid payment amount.");
  } else if (amount > currentDue + 0.01) {
    flash(req, "danger", `Payment cannot exceed balance due (KSh ${formatMoney(currentDue)}).`);
  } else {
    customer.balance_due = Math.max(0, currentDue - amount);
    flash(
      req,
      "success",
      `Recorded KSh ${formatMoney(amount)} payment from ${customer.name}. Remaining balance: KSh ${formatMoney(customer.balance_due)}.`
    );
  }
  return res.redirect("/inventory/customers");
});

router.get("/branches", requireLogin, requireRole("owner", "manager"), (req, res) => {
  const shopId = getShopId(req);
  const branches = db.branches
    .filter((b) => (req.currentUser.is_super_admin ? true : b.shop_id === shopId))
    .sort((a, b) => a.name.localeCompare(b.name));

  return res.render("inventory/branches", {
    title: "Branches",
    pageTitle: "Branches",
    branches,
  });
});

router.post("/branches/add", requireLogin, requireRole("owner"), (req, res) => {
  const name = String(req.body.name || "").trim();
  const address = String(req.body.address || "").trim();
  if (!name) {
    flash(req, "danger", "Could not add branch.");
  } else {
    createBranch({ shop_id: getShopId(req), name, address });
    flash(req, "success", "Branch added.");
  }
  return res.redirect("/inventory/branches");
});

router.post("/branches/:branchId/toggle", requireLogin, requireRole("owner"), (req, res) => {
  const branch = db.branches.get(parseInt(req.params.branchId, 10));
  if (!branch || !isShopAccessible(req, branch)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Branch not found.",
    });
  }
  branch.is_active = !branch.is_active;
  flash(req, "success", `${branch.name} marked ${branch.is_active ? "active" : "inactive"}.`);
  return res.redirect("/inventory/branches");
});

router.get("/users", requireLogin, requireRole("owner"), (req, res) => {
  const shopId = getShopId(req);
  const users = db.users
    .filter((u) => u.shop_id === shopId)
    .sort((a, b) => a.username.localeCompare(b.username));

  return res.render("inventory/users", {
    title: "Team",
    pageTitle: "Team & Roles",
    users,
  });
});

router.post("/users/add", requireLogin, requireRole("owner"), (req, res) => {
  const username = String(req.body.username || "").trim();
  const email = String(req.body.email || "").trim();
  const password = req.body.password || "";
  const role = req.body.role || "cashier";

  if (!username || password.length < 6 || !["cashier", "manager", "owner"].includes(role)) {
    flash(req, "danger", "Could not create user (password must be at least 6 characters).");
    return res.redirect("/inventory/users");
  }

  const existing = db.users.find((u) => u.username === username);
  if (existing) {
    flash(req, "danger", "Username already taken.");
    return res.redirect("/inventory/users");
  }

  createUser({
    shop_id: getShopId(req),
    username,
    email,
    password,
    role,
  });
  flash(req, "success", "Team member created.");
  return res.redirect("/inventory/users");
});

router.post("/users/:userId/toggle", requireLogin, requireRole("owner"), (req, res) => {
  const user = db.users.get(parseInt(req.params.userId, 10));
  if (!user || !isShopAccessible(req, user)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "User not found.",
    });
  }
  if (user.id === req.currentUser.id) {
    flash(req, "warning", "You cannot deactivate your own account.");
    return res.redirect("/inventory/users");
  }
  user.is_active = !user.is_active;
  flash(req, "success", `${user.username} ${user.is_active ? "activated" : "deactivated"}.`);
  return res.redirect("/inventory/users");
});

router.post("/users/:userId/role", requireLogin, requireRole("owner"), (req, res) => {
  const user = db.users.get(parseInt(req.params.userId, 10));
  if (!user || !isShopAccessible(req, user)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "User not found.",
    });
  }
  const role = req.body.role;
  if (["cashier", "manager", "owner"].includes(role)) {
    user.role = role;
    flash(req, "success", `Updated ${user.username}'s role to ${role}.`);
  }
  return res.redirect("/inventory/users");
});

export default router;
