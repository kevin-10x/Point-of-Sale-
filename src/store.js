// In-memory ERP data store for Nexus POS (Hauzral Technologies)
// Odoo-inspired modules: POS Sessions, Split/Account Payments, Loyalty, Quotations, Suppliers & POs, Stock Moves, Expenses
import bcrypt from "bcryptjs";
import { config } from "./config.js";

class Table {
  constructor() {
    this.nextId = 1;
    this.rows = new Map();
  }

  insert(data) {
    const id = data.id === undefined ? this.nextId++ : Number(data.id);
    this.nextId = Math.max(this.nextId, id + 1);
    const record = { id, ...data };
    this.rows.set(id, record);
    return record;
  }

  get(id) {
    if (id === null || id === undefined) return null;
    return this.rows.get(Number(id)) || null;
  }

  delete(id) {
    return this.rows.delete(Number(id));
  }

  all() {
    return Array.from(this.rows.values());
  }

  find(predicate) {
    for (const row of this.rows.values()) {
      if (predicate(row)) return row;
    }
    return null;
  }

  filter(predicate) {
    const result = [];
    for (const row of this.rows.values()) {
      if (predicate(row)) result.push(row);
    }
    return result;
  }
}

export const db = {
  shops: new Table(),
  branches: new Table(),
  users: new Table(),
  categories: new Table(),
  products: new Table(),
  customers: new Table(),
  sales: new Table(),
  saleItems: new Table(),
  mpesaPayments: new Table(),
  heldSales: new Table(),
  // Odoo-inspired ERP tables
  posSessions: new Table(),
  cashMovements: new Table(),
  suppliers: new Table(),
  purchaseOrders: new Table(),
  purchaseOrderItems: new Table(),
  stockMoves: new Table(),
  quotations: new Table(),
  expenses: new Table(),
};

export function createShop(data) {
  return db.shops.insert({
    name: data.name,
    phone: data.phone || "",
    email: data.email || "",
    address: data.address || "",
    receipt_footer:
      data.receipt_footer || "Thank you for shopping with us. Powered by Hauzral Technologies.",
    tax_rate: Number(data.tax_rate) || 0,
    currency: data.currency || "KSh",
    subscription_plan: data.subscription_plan || "starter",
    subscription_status: data.subscription_status || "trial",
    subscription_expires_at: data.subscription_expires_at || null,
    is_active: data.is_active !== undefined ? data.is_active : true,
    created_at: data.created_at || new Date(),
  });
}

export function createBranch(data) {
  return db.branches.insert({
    shop_id: Number(data.shop_id),
    name: data.name,
    address: data.address || "",
    is_active: data.is_active !== undefined ? data.is_active : true,
    created_at: data.created_at || new Date(),
  });
}

export function createUser(data) {
  const passwordHash = data.password_hash || bcrypt.hashSync(data.password, 10);
  return db.users.insert({
    shop_id: data.shop_id !== null && data.shop_id !== undefined ? Number(data.shop_id) : null,
    username: data.username,
    email: data.email || "",
    password_hash: passwordHash,
    role: data.role || "cashier",
    is_active: data.is_active !== undefined ? data.is_active : true,
    created_at: data.created_at || new Date(),
  });
}

export function verifyPassword(user, password) {
  if (!user || !password) return false;
  return bcrypt.compareSync(password, user.password_hash);
}

export function hydrateUser(user) {
  if (!user) return null;
  const shop = user.shop_id ? db.shops.get(user.shop_id) : null;
  return {
    ...user,
    shop,
    is_authenticated: true,
    is_super_admin: user.role === "super_admin",
    is_owner: user.role === "owner",
    is_manager: user.role === "owner" || user.role === "manager",
    can_manage_inventory: ["super_admin", "owner", "manager"].includes(user.role),
    can_view_reports: ["super_admin", "owner", "manager"].includes(user.role),
  };
}

export function createCategory(data) {
  return db.categories.insert({
    shop_id: Number(data.shop_id),
    name: data.name,
  });
}

export function createProduct(data) {
  return db.products.insert({
    shop_id: Number(data.shop_id),
    category_id: data.category_id ? Number(data.category_id) : null,
    name: data.name,
    barcode: data.barcode || null,
    buying_price: Number(data.buying_price) || 0,
    selling_price: Number(data.selling_price) || 0,
    stock_quantity: parseInt(data.stock_quantity, 10) || 0,
    low_stock_threshold:
      data.low_stock_threshold !== undefined ? parseInt(data.low_stock_threshold, 10) : 5,
    is_active: data.is_active !== undefined ? data.is_active : true,
    created_at: data.created_at || new Date(),
  });
}

export function decorateProduct(product) {
  if (!product) return null;
  const category = product.category_id ? db.categories.get(product.category_id) : null;
  const profit_margin =
    product.selling_price <= 0
      ? 0
      : ((product.selling_price - product.buying_price) / product.selling_price) * 100;
  return {
    ...product,
    category,
    is_low_stock: product.stock_quantity <= product.low_stock_threshold,
    profit_margin,
  };
}

export function createCustomer(data) {
  return db.customers.insert({
    shop_id: Number(data.shop_id),
    name: data.name,
    phone: data.phone || "",
    email: data.email || "",
    loyalty_points: parseInt(data.loyalty_points, 10) || 0,
    balance_due: Number(data.balance_due) || 0,
    created_at: data.created_at || new Date(),
  });
}

export function logStockMove({ shopId, productId, type, qtyChange, qtyAfter, reference, userId }) {
  return db.stockMoves.insert({
    shop_id: Number(shopId),
    product_id: Number(productId),
    type, // 'sale' | 'refund' | 'restock' | 'adjustment' | 'purchase'
    qty_change: Number(qtyChange),
    qty_after: Number(qtyAfter),
    reference: reference || "",
    user_id: userId ? Number(userId) : null,
    created_at: new Date(),
  });
}

export function getActiveSession(shopId) {
  if (!shopId) return null;
  return db.posSessions.find((s) => s.shop_id === Number(shopId) && s.status === "open");
}

export function decorateSale(sale) {
  if (!sale) return null;
  const cashier = db.users.get(sale.cashier_id);
  const customer = sale.customer_id ? db.customers.get(sale.customer_id) : null;
  const branch = sale.branch_id ? db.branches.get(sale.branch_id) : null;
  const items = db.saleItems
    .filter((i) => i.sale_id === sale.id)
    .map((i) => ({
      ...i,
      product: db.products.get(i.product_id),
    }));
  const profit_margin = sale.total_amount <= 0 ? 0 : (sale.total_profit / sale.total_amount) * 100;
  return {
    ...sale,
    status: sale.status || "completed",
    tax_amount: Number(sale.tax_amount) || 0,
    amount_tendered: sale.amount_tendered !== undefined ? Number(sale.amount_tendered) : null,
    change_due: sale.change_due !== undefined ? Number(sale.change_due) : 0,
    points_earned: Number(sale.points_earned) || 0,
    points_redeemed: Number(sale.points_redeemed) || 0,
    split_breakdown: sale.split_breakdown || null,
    cashier,
    customer,
    branch,
    items,
    profit_margin,
  };
}

export function seedInitialData() {
  if (db.users.all().length > 0) return;

  createUser({
    username: config.SUPER_ADMIN_USERNAME,
    password: config.SUPER_ADMIN_PASSWORD,
    role: "super_admin",
    shop_id: null,
  });

  const shop = createShop({
    name: "Kipkoech Supermarket",
    phone: "0712345678",
    email: "owner@kipkoech.com",
    address: "Eldoret, Kenya",
    receipt_footer: "Thank you for shopping at Kipkoech Supermarket. Powered by Hauzral Technologies.",
    tax_rate: 0,
    subscription_plan: "standard",
    subscription_status: "active",
    subscription_expires_at: new Date(Date.now() + 24 * 24 * 60 * 60 * 1000),
  });

  const mainBranch = createBranch({
    shop_id: shop.id,
    name: "Eldoret CBD Branch",
    address: "Uganda Road, Eldoret",
  });

  createBranch({
    shop_id: shop.id,
    name: "Langas Express",
    address: "Langas Centre, Eldoret",
  });

  const owner = createUser({
    shop_id: shop.id,
    username: "kipkoech",
    email: "owner@kipkoech.com",
    password: "password123",
    role: "owner",
  });

  createUser({
    shop_id: shop.id,
    username: "manager1",
    email: "manager@kipkoech.com",
    password: "password123",
    role: "manager",
  });

  const cashier = createUser({
    shop_id: shop.id,
    username: "cashier1",
    password: "password123",
    role: "cashier",
  });

  const categories = {};
  for (const name of ["Beverages", "Bakery", "Groceries", "Dairy", "Household"]) {
    categories[name] = createCategory({ shop_id: shop.id, name });
  }

  const sampleProducts = [
    ["Fresh Milk 500ml", "1001", "Dairy", 45, 60, 86, 10],
    ["White Bread 400g", "1002", "Bakery", 50, 70, 54, 10],
    ["Sugar 1kg", "1003", "Groceries", 180, 220, 42, 8],
    ["Cooking Oil 1L", "1004", "Groceries", 280, 350, 28, 6],
    ["Pishori Rice 2kg", "1005", "Groceries", 320, 400, 35, 8],
    ["Mineral Water 1L", "1006", "Beverages", 30, 50, 120, 15],
    ["Black Tea 250g", "1007", "Beverages", 140, 190, 24, 5],
    ["Bar Soap 800g", "1008", "Household", 110, 145, 19, 5],
    ["Table Salt 1kg", "1009", "Groceries", 38, 55, 3, 8],
    ["Greek Yogurt 500g", "1010", "Dairy", 155, 210, 4, 6],
    ["Soda 500ml", "1011", "Beverages", 42, 65, 64, 12],
    ["Croissant Pack", "1012", "Bakery", 120, 175, 16, 5],
  ];

  const seededProducts = sampleProducts.map(([name, barcode, catName, buy, sell, stock, threshold]) =>
    createProduct({
      shop_id: shop.id,
      category_id: categories[catName].id,
      name,
      barcode,
      buying_price: buy,
      selling_price: sell,
      stock_quantity: stock,
      low_stock_threshold: threshold,
    })
  );

  const custA = createCustomer({
    shop_id: shop.id,
    name: "Amina Hassan",
    phone: "0722100456",
    email: "amina@example.com",
    loyalty_points: 48,
    balance_due: 0,
  });
  const custB = createCustomer({
    shop_id: shop.id,
    name: "Brian Mutua",
    phone: "0733900112",
    email: "brian@example.com",
    loyalty_points: 22,
    balance_due: 450,
  });
  const custC = createCustomer({
    shop_id: shop.id,
    name: "Faith Chebet",
    phone: "0714882301",
    email: "",
    loyalty_points: 15,
    balance_due: 0,
  });

  // Seed POS Sessions (1 closed yesterday, 1 open today)
  const now = new Date();
  const yesterdayOpen = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 7, 30, 0));
  const yesterdayClose = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 20, 0, 0));
  const closedSession = db.posSessions.insert({
    shop_id: shop.id,
    branch_id: mainBranch.id,
    opened_by: cashier.id,
    closed_by: owner.id,
    opening_balance: 5000,
    closing_balance_expected: 6530,
    closing_balance_counted: 6500,
    cash_difference: -30,
    status: "closed",
    notes: "End of day close; minor KSh 30 coin variance.",
    opened_at: yesterdayOpen,
    closed_at: yesterdayClose,
  });

  const todayOpen = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 7, 45, 0));
  const openSession = db.posSessions.insert({
    shop_id: shop.id,
    branch_id: mainBranch.id,
    opened_by: cashier.id,
    closed_by: null,
    opening_balance: 5000,
    closing_balance_expected: null,
    closing_balance_counted: null,
    cash_difference: null,
    status: "open",
    notes: "Morning shift register",
    opened_at: todayOpen,
    closed_at: null,
  });

  db.cashMovements.insert({
    shop_id: shop.id,
    session_id: openSession.id,
    user_id: cashier.id,
    type: "out",
    amount: 300,
    reason: "Shop cleaning supplies",
    created_at: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9, 50, 0)),
  });

  // Historical sales
  const seedSalesSpec = [
    { daysAgo: 6, hour: 10, cashierId: cashier.id, customerId: custA.id, method: "mpesa", receipt: "SJA82K91PL", sessionId: null, items: [[0, 4], [1, 2], [2, 1]] },
    { daysAgo: 5, hour: 14, cashierId: cashier.id, customerId: null, method: "cash", receipt: null, sessionId: null, items: [[3, 2], [4, 1], [5, 4]] },
    { daysAgo: 4, hour: 11, cashierId: owner.id, customerId: custB.id, method: "card", receipt: null, sessionId: null, items: [[6, 3], [7, 2], [1, 3]] },
    { daysAgo: 3, hour: 16, cashierId: cashier.id, customerId: custC.id, method: "mpesa", receipt: "SJB44M02QX", sessionId: null, items: [[4, 2], [0, 6], [10, 5]] },
    { daysAgo: 2, hour: 9, cashierId: cashier.id, customerId: null, method: "cash", receipt: null, sessionId: null, items: [[2, 3], [8, 2], [11, 2]] },
    { daysAgo: 1, hour: 15, cashierId: owner.id, customerId: custA.id, method: "mpesa", receipt: "SJC19P77TR", sessionId: closedSession.id, items: [[3, 3], [6, 2], [9, 2]] },
    { daysAgo: 0, hour: 9, cashierId: cashier.id, customerId: custB.id, method: "cash", receipt: null, sessionId: openSession.id, items: [[0, 3], [1, 2], [5, 2]] },
    { daysAgo: 0, hour: 11, cashierId: cashier.id, customerId: custA.id, method: "mpesa", receipt: "SJD50X11NM", sessionId: openSession.id, items: [[4, 1], [3, 1], [7, 2]] },
  ];

  for (const spec of seedSalesSpec) {
    const dt = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - spec.daysAgo, spec.hour, 15, 0)
    );
    let totalAmount = 0;
    let totalCost = 0;
    const lines = [];
    for (const [pIdx, qty] of spec.items) {
      const p = seededProducts[pIdx];
      const sub = p.selling_price * qty;
      const cost = p.buying_price * qty;
      totalAmount += sub;
      totalCost += cost;
      lines.push({ p, qty, sub, cost, profit: sub - cost });
    }
    const sale = db.sales.insert({
      shop_id: shop.id,
      branch_id: mainBranch.id,
      session_id: spec.sessionId,
      customer_id: spec.customerId,
      cashier_id: spec.cashierId,
      total_amount: totalAmount,
      total_cost: totalCost,
      total_profit: totalAmount - totalCost,
      discount_amount: 0,
      tax_amount: 0,
      amount_tendered: spec.method === "cash" ? Math.ceil(totalAmount / 100) * 100 : null,
      change_due: spec.method === "cash" ? Math.ceil(totalAmount / 100) * 100 - totalAmount : 0,
      points_earned: spec.customerId ? Math.floor(totalAmount / 100) : 0,
      points_redeemed: 0,
      payment_method: spec.method,
      split_breakdown: null,
      mpesa_receipt_number: spec.receipt,
      status: "completed",
      notes: null,
      created_at: dt,
    });
    for (const l of lines) {
      db.saleItems.insert({
        sale_id: sale.id,
        product_id: l.p.id,
        quantity: l.qty,
        buying_price: l.p.buying_price,
        selling_price: l.p.selling_price,
        subtotal: l.sub,
        cost_subtotal: l.cost,
        profit: l.profit,
      });
    }
  }

  // Suppliers & Purchase Orders
  const supA = db.suppliers.insert({
    shop_id: shop.id,
    name: "Brookside Dairy Distributors",
    contact_person: "James Kamau",
    phone: "0720111222",
    email: "orders@brookside-dist.co.ke",
    payment_terms: "Net 14",
    created_at: new Date(),
  });
  const supB = db.suppliers.insert({
    shop_id: shop.id,
    name: "Unga Group Wholesale",
    contact_person: "Grace Wanjiku",
    phone: "0721333444",
    email: "supply@ungagroup.example",
    payment_terms: "Cash on Delivery",
    created_at: new Date(),
  });
  db.suppliers.insert({
    shop_id: shop.id,
    name: "Rift Valley Beverages",
    contact_person: "Peter Kiplagat",
    phone: "0725555666",
    email: "dispatch@rvbev.example",
    payment_terms: "Net 7",
    created_at: new Date(),
  });

  const po1 = db.purchaseOrders.insert({
    shop_id: shop.id,
    supplier_id: supA.id,
    status: "ordered",
    expected_date: new Date(Date.now() + 2 * 86400000),
    total_amount: 45 * 40 + 155 * 20,
    notes: "Restock dairy aisle before weekend rush.",
    created_by: owner.id,
    created_at: new Date(Date.now() - 86400000),
    received_at: null,
  });
  db.purchaseOrderItems.insert({ po_id: po1.id, product_id: seededProducts[0].id, quantity: 40, unit_cost: 45, subtotal: 1800 });
  db.purchaseOrderItems.insert({ po_id: po1.id, product_id: seededProducts[9].id, quantity: 20, unit_cost: 155, subtotal: 3100 });

  const po2 = db.purchaseOrders.insert({
    shop_id: shop.id,
    supplier_id: supB.id,
    status: "received",
    expected_date: new Date(Date.now() - 3 * 86400000),
    total_amount: 180 * 30 + 320 * 20,
    notes: "Monthly dry goods restock.",
    created_by: owner.id,
    created_at: new Date(Date.now() - 5 * 86400000),
    received_at: new Date(Date.now() - 3 * 86400000),
  });
  db.purchaseOrderItems.insert({ po_id: po2.id, product_id: seededProducts[2].id, quantity: 30, unit_cost: 180, subtotal: 5400 });
  db.purchaseOrderItems.insert({ po_id: po2.id, product_id: seededProducts[4].id, quantity: 20, unit_cost: 320, subtotal: 6400 });

  // Stock Moves sample history
  logStockMove({ shopId: shop.id, productId: seededProducts[2].id, type: "purchase", qtyChange: 30, qtyAfter: 42, reference: `PO #${po2.id}`, userId: owner.id });
  logStockMove({ shopId: shop.id, productId: seededProducts[4].id, type: "purchase", qtyChange: 20, qtyAfter: 35, reference: `PO #${po2.id}`, userId: owner.id });
  logStockMove({ shopId: shop.id, productId: seededProducts[8].id, type: "adjustment", qtyChange: -2, qtyAfter: 3, reference: "Damaged packaging", userId: owner.id });
  logStockMove({ shopId: shop.id, productId: seededProducts[0].id, type: "sale", qtyChange: -3, qtyAfter: 86, reference: "Sale #7", userId: cashier.id });

  // Quotation sample
  db.quotations.insert({
    shop_id: shop.id,
    customer_id: custA.id,
    created_by: owner.id,
    status: "draft",
    items: [
      { product_id: seededProducts[4].id, name: seededProducts[4].name, quantity: 5, unit_price: seededProducts[4].selling_price, subtotal: seededProducts[4].selling_price * 5 },
      { product_id: seededProducts[3].id, name: seededProducts[3].name, quantity: 4, unit_price: seededProducts[3].selling_price, subtotal: seededProducts[3].selling_price * 4 },
    ],
    subtotal: 3400,
    discount_amount: 100,
    total_amount: 3300,
    notes: "Bulk office pantry quote — valid 7 days.",
    sale_id: null,
    created_at: new Date(Date.now() - 12 * 3600000),
  });

  // Operating Expenses (current month)
  const expSpecs = [
    ["Utilities", 1450, "Kenya Power electricity bill", "mpesa", 3],
    ["Transport", 650, "Delivery boda fuel", "cash", 2],
    ["Supplies", 380, "Thermal receipt rolls & carrier bags", "cash", 1],
    ["Marketing", 500, "Local flyer print run", "mpesa", 0],
  ];
  for (const [category, amount, description, method, daysAgo] of expSpecs) {
    db.expenses.insert({
      shop_id: shop.id,
      category,
      amount,
      description,
      payment_method: method,
      user_id: owner.id,
      expense_date: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo)),
      created_at: new Date(),
    });
  }
}

if (!config.SAAS_STAGE) seedInitialData();
