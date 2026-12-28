import { db, getActiveSession, logStockMove } from "./store.js";

export const LOYALTY_POINT_VALUE = 10; // 1 loyalty point = KSh 10 discount

export function calculateSaleTotals(cartItems) {
  let totalAmount = 0;
  let totalCost = 0;
  const lineItems = [];

  for (const item of cartItems) {
    const product = db.products.get(item.product_id);
    if (!product) continue;
    const qty = parseInt(item.quantity, 10);
    if (!qty || qty <= 0) continue;

    const selling = product.selling_price;
    const buying = product.buying_price;
    const subtotal = selling * qty;
    const costSubtotal = buying * qty;
    const profit = subtotal - costSubtotal;

    totalAmount += subtotal;
    totalCost += costSubtotal;

    lineItems.push({
      product,
      quantity: qty,
      buying_price: buying,
      selling_price: selling,
      subtotal,
      cost_subtotal: costSubtotal,
      profit,
    });
  }

  const totalProfit = totalAmount - totalCost;
  return { totalAmount, totalCost, totalProfit, lineItems };
}

export function computeDiscount(subtotal, discountAmount, discountType = "fixed") {
  const raw = Math.max(0, Number(discountAmount) || 0);
  if (discountType === "percent") {
    const pct = Math.min(100, raw);
    return (subtotal * pct) / 100;
  }
  return Math.min(subtotal, raw);
}

export function computeSessionSummary(session) {
  if (!session) return null;
  const sessionSales = db.sales.filter((s) => s.session_id === session.id);
  const completed = sessionSales.filter((s) => (s.status || "completed") !== "refunded");
  const refunded = sessionSales.filter((s) => s.status === "refunded");
  const movements = db.cashMovements.filter((m) => m.session_id === session.id);

  let cashSales = 0;
  let mpesaSales = 0;
  let cardSales = 0;
  let accountSales = 0;

  for (const s of completed) {
    if (s.payment_method === "split" && s.split_breakdown) {
      cashSales += Number(s.split_breakdown.cash) || 0;
      mpesaSales += Number(s.split_breakdown.mpesa) || 0;
      cardSales += Number(s.split_breakdown.card) || 0;
    } else if (s.payment_method === "cash") {
      cashSales += s.total_amount;
    } else if (s.payment_method === "mpesa") {
      mpesaSales += s.total_amount;
    } else if (s.payment_method === "card") {
      cardSales += s.total_amount;
    } else if (s.payment_method === "account") {
      accountSales += s.total_amount;
    }
  }

  const cashIn = movements.filter((m) => m.type === "in").reduce((a, m) => a + m.amount, 0);
  const cashOut = movements.filter((m) => m.type === "out").reduce((a, m) => a + m.amount, 0);
  const totalRevenue = completed.reduce((a, s) => a + s.total_amount, 0);
  const totalProfit = completed.reduce((a, s) => a + s.total_profit, 0);
  const expectedCash = session.opening_balance + cashSales + cashIn - cashOut;

  return {
    orderCount: completed.length,
    refundCount: refunded.length,
    totalRevenue,
    totalProfit,
    cashSales,
    mpesaSales,
    cardSales,
    accountSales,
    cashIn,
    cashOut,
    expectedCash,
    movements: movements.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
    sales: sessionSales.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
  };
}

export function createSaleFromCart({
  cartItems,
  cashierId,
  shopId,
  paymentMethod,
  discountAmount = 0,
  discountType = "fixed",
  pointsToRedeem = 0,
  customerId = null,
  branchId = null,
  notes = null,
  mpesaReceiptNumber = null,
  amountTendered = null,
  splitBreakdown = null,
}) {
  let { totalAmount: subtotalAmount, totalCost, totalProfit, lineItems } = calculateSaleTotals(cartItems);

  const manualDiscount = computeDiscount(subtotalAmount, discountAmount, discountType);

  let redeemedPts = 0;
  let loyaltyDiscount = 0;
  const customer = customerId ? db.customers.get(customerId) : null;
  if (customer && customer.shop_id === Number(shopId) && pointsToRedeem > 0) {
    const requested = Math.min(customer.loyalty_points, Math.floor(Number(pointsToRedeem) || 0));
    const maxPtsForSubtotal = Math.floor(Math.max(0, subtotalAmount - manualDiscount) / LOYALTY_POINT_VALUE);
    redeemedPts = Math.max(0, Math.min(requested, maxPtsForSubtotal));
    loyaltyDiscount = redeemedPts * LOYALTY_POINT_VALUE;
  }

  const totalDiscount = Math.min(subtotalAmount, manualDiscount + loyaltyDiscount);
  const afterDiscount = Math.max(0, subtotalAmount - totalDiscount);

  const shop = db.shops.get(shopId);
  const taxRate = shop ? Number(shop.tax_rate) || 0 : 0;
  const taxAmount = taxRate > 0 ? (afterDiscount * taxRate) / 100 : 0;
  const totalAmount = afterDiscount + taxAmount;

  if (subtotalAmount > 0) {
    const profitRatio = totalProfit / subtotalAmount;
    totalProfit = afterDiscount * profitRatio;
  } else {
    totalProfit = 0;
  }

  // Validate stock before mutating
  for (const line of lineItems) {
    if (line.product.stock_quantity < line.quantity) {
      throw new Error(`Insufficient stock for ${line.product.name}`);
    }
  }

  if (paymentMethod === "account" && !customer) {
    throw new Error("Please select a customer for On-Account (credit) sales.");
  }

  let validatedSplit = null;
  if (paymentMethod === "split") {
    const sCash = Math.max(0, Number(splitBreakdown?.cash) || 0);
    const sMpesa = Math.max(0, Number(splitBreakdown?.mpesa) || 0);
    const sCard = Math.max(0, Number(splitBreakdown?.card) || 0);
    const sum = sCash + sMpesa + sCard;
    if (Math.abs(sum - totalAmount) > 1) {
      throw new Error(
        `Split amounts (KSh ${formatMoney(sum)}) must equal total due (KSh ${formatMoney(totalAmount)}).`
      );
    }
    validatedSplit = { cash: sCash, mpesa: sMpesa, card: sCard };
  }

  const tenderedNum =
    paymentMethod === "cash" && amountTendered !== null && amountTendered !== ""
      ? Number(amountTendered)
      : null;
  const changeDue =
    tenderedNum !== null && !isNaN(tenderedNum) ? Math.max(0, tenderedNum - totalAmount) : 0;

  const pointsEarned = customer && paymentMethod !== "account" ? Math.floor(totalAmount / 100) : 0;
  const activeSession = getActiveSession(shopId);

  const sale = db.sales.insert({
    shop_id: Number(shopId),
    branch_id: branchId ? Number(branchId) : null,
    session_id: activeSession ? activeSession.id : null,
    customer_id: customer ? customer.id : null,
    cashier_id: Number(cashierId),
    total_amount: totalAmount,
    total_cost: totalCost,
    total_profit: totalProfit,
    discount_amount: totalDiscount,
    tax_amount: taxAmount,
    amount_tendered: tenderedNum,
    change_due: changeDue,
    points_earned: pointsEarned,
    points_redeemed: redeemedPts,
    payment_method: paymentMethod || "cash",
    split_breakdown: validatedSplit,
    mpesa_receipt_number: mpesaReceiptNumber || null,
    status: "completed",
    notes: notes ? String(notes).trim() : null,
    created_at: new Date(),
  });

  for (const line of lineItems) {
    line.product.stock_quantity -= line.quantity;

    db.saleItems.insert({
      sale_id: sale.id,
      product_id: line.product.id,
      quantity: line.quantity,
      buying_price: line.buying_price,
      selling_price: line.selling_price,
      subtotal: line.subtotal,
      cost_subtotal: line.cost_subtotal,
      profit: line.profit,
    });

    logStockMove({
      shopId,
      productId: line.product.id,
      type: "sale",
      qtyChange: -line.quantity,
      qtyAfter: line.product.stock_quantity,
      reference: `Sale #${sale.id}`,
      userId: cashierId,
    });
  }

  if (customer) {
    if (redeemedPts > 0) customer.loyalty_points = Math.max(0, customer.loyalty_points - redeemedPts);
    if (pointsEarned > 0) customer.loyalty_points += pointsEarned;
    if (paymentMethod === "account") customer.balance_due = (customer.balance_due || 0) + totalAmount;
  }

  return sale;
}

export function refundSale(saleId, userId = null) {
  const sale = db.sales.get(saleId);
  if (!sale) throw new Error("Sale not found");
  if ((sale.status || "completed") === "refunded") {
    throw new Error("Sale has already been refunded");
  }

  const items = db.saleItems.filter((i) => i.sale_id === sale.id);
  for (const item of items) {
    const product = db.products.get(item.product_id);
    if (product) {
      product.stock_quantity += item.quantity;
      logStockMove({
        shopId: sale.shop_id,
        productId: product.id,
        type: "refund",
        qtyChange: item.quantity,
        qtyAfter: product.stock_quantity,
        reference: `Refund Sale #${sale.id}`,
        userId,
      });
    }
  }

  if (sale.customer_id) {
    const customer = db.customers.get(sale.customer_id);
    if (customer) {
      if (sale.points_earned > 0) {
        customer.loyalty_points = Math.max(0, customer.loyalty_points - sale.points_earned);
      }
      if (sale.points_redeemed > 0) {
        customer.loyalty_points += sale.points_redeemed;
      }
      if (sale.payment_method === "account") {
        customer.balance_due = Math.max(0, (customer.balance_due || 0) - sale.total_amount);
      }
    }
  }

  sale.status = "refunded";
  sale.refunded_at = new Date();
  return sale;
}

export function aggregateSales(salesList) {
  const active = salesList.filter((s) => (s.status || "completed") !== "refunded");
  const revenue = active.reduce((acc, s) => acc + (s.total_amount || 0), 0);
  const cost = active.reduce((acc, s) => acc + (s.total_cost || 0), 0);
  const profit = active.reduce((acc, s) => acc + (s.total_profit || 0), 0);
  const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
  const refundedCount = salesList.length - active.length;
  return {
    revenue,
    cost,
    profit,
    margin,
    count: active.length,
    refundedCount,
    avgOrder: active.length > 0 ? revenue / active.length : 0,
  };
}

export function formatMoney(value) {
  const num = Number(value) || 0;
  return Math.round(num).toLocaleString("en-US");
}

export function formatDateTime(date, pattern = "YYYY-MM-DD HH:mm") {
  if (!date) return "";
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const YYYY = d.getFullYear();
  const MM = pad(d.getMonth() + 1);
  const DD = pad(d.getDate());
  const HH = pad(d.getHours());
  const mm = pad(d.getMinutes());
  const MMM = months[d.getMonth()];

  if (pattern === "YYYY-MM-DD") return `${YYYY}-${MM}-${DD}`;
  if (pattern === "HH:mm") return `${HH}:${mm}`;
  if (pattern === "DD MMM") return `${DD} ${MMM}`;
  if (pattern === "DD MMM YYYY") return `${DD} ${MMM} ${YYYY}`;
  if (pattern === "DD MMM YYYY HH:mm") return `${DD} ${MMM} ${YYYY} ${HH}:${mm}`;
  return `${YYYY}-${MM}-${DD} ${HH}:${mm}`;
}

export function capitalize(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}
