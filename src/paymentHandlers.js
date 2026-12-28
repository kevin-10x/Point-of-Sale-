import { config } from "./config.js";
import { db } from "./store.js";
import { darajaClient, MpesaError, normalizePhone } from "./mpesa.js";
import { createSaleFromCart } from "./utils.js";

function extractCallbackMetadata(metadata) {
  const result = {};
  if (!metadata || !Array.isArray(metadata.Item)) return result;
  for (const item of metadata.Item) {
    if (item.Name) result[item.Name] = item.Value;
  }
  return result;
}

export function finalizePayment(payment) {
  if (payment.status === "completed") {
    if (payment.payment_type === "sale" && payment.sale_id) {
      return payment.sale_id;
    }
    if (payment.payment_type === "subscription" && payment.sale_id === null) {
      return null;
    }
  }

  if (payment.payment_type === "sale") {
    let cart = [];
    try {
      cart = JSON.parse(payment.cart_json || "[]");
    } catch {
      cart = [];
    }
    if (!cart.length) return null;

    try {
      const sale = createSaleFromCart({
        cartItems: cart,
        cashierId: payment.cashier_id,
        shopId: payment.shop_id,
        paymentMethod: "mpesa",
        discountAmount: payment.discount_amount || 0,
        customerId: payment.customer_id,
        branchId: payment.branch_id,
        notes: payment.notes,
        mpesaReceiptNumber: payment.mpesa_receipt_number,
      });
      payment.sale_id = sale.id;
      return sale.id;
    } catch (e) {
      payment.status = "failed";
      payment.result_desc = e.message;
      return null;
    }
  } else if (payment.payment_type === "subscription") {
    const shop = db.shops.get(payment.shop_id);
    if (shop && payment.subscription_plan) {
      shop.subscription_plan = payment.subscription_plan;
      shop.subscription_status = "active";
      const days = config.SUBSCRIPTION_PERIOD_DAYS || 30;
      const now = new Date();
      const base =
        shop.subscription_expires_at && new Date(shop.subscription_expires_at) > now
          ? new Date(shop.subscription_expires_at)
          : now;
      shop.subscription_expires_at = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
    }
  }

  payment.status = "completed";
  if (!payment.completed_at) {
    payment.completed_at = new Date();
  }
  return payment.sale_id;
}

export async function initiateSalePayment({
  shopId,
  cashierId,
  phone,
  amount,
  cartItems,
  discountAmount = 0,
  customerId = null,
  branchId = null,
  notes = null,
}) {
  const normalizedPhone = normalizePhone(phone);
  const payment = db.mpesaPayments.insert({
    shop_id: Number(shopId),
    payment_type: "sale",
    amount: Number(amount),
    phone_number: normalizedPhone,
    status: "pending",
    merchant_request_id: null,
    checkout_request_id: null,
    mpesa_receipt_number: null,
    result_code: null,
    result_desc: null,
    sale_id: null,
    subscription_plan: null,
    cart_json: JSON.stringify(cartItems),
    cashier_id: Number(cashierId),
    discount_amount: Number(discountAmount) || 0,
    customer_id: customerId ? Number(customerId) : null,
    branch_id: branchId ? Number(branchId) : null,
    notes: notes || null,
    created_at: new Date(),
    completed_at: null,
  });

  if (config.MPESA_ENABLED && darajaClient.isConfigured()) {
    try {
      const result = await darajaClient.stkPush({
        phone: normalizedPhone,
        amount,
        accountReference: `SALE${payment.id}`,
        description: "POS Sale",
      });
      payment.merchant_request_id = result.MerchantRequestID || null;
      payment.checkout_request_id = result.CheckoutRequestID || null;
    } catch (e) {
      payment.status = "failed";
      payment.result_desc = e.message;
      throw e;
    }
  } else {
    payment.merchant_request_id = `DEV-${payment.id}`;
    payment.checkout_request_id = `DEV-CHK-${payment.id}`;
    payment.mpesa_receipt_number = `DEV${String(payment.id).padStart(6, "0")}`;
    payment.result_code = 0;
    payment.result_desc = "Simulated payment (MPESA_ENABLED=false)";
    finalizePayment(payment);
  }

  return payment;
}

export async function initiateSubscriptionPayment({ shopId, userId, phone, plan }) {
  const plans = config.SUBSCRIPTION_PLANS;
  if (!plans[plan]) {
    throw new Error("Invalid subscription plan");
  }
  const amount = plans[plan].price;
  const normalizedPhone = normalizePhone(phone);

  const payment = db.mpesaPayments.insert({
    shop_id: Number(shopId),
    payment_type: "subscription",
    amount,
    phone_number: normalizedPhone,
    status: "pending",
    merchant_request_id: null,
    checkout_request_id: null,
    mpesa_receipt_number: null,
    result_code: null,
    result_desc: null,
    sale_id: null,
    subscription_plan: plan,
    cart_json: null,
    cashier_id: Number(userId),
    discount_amount: 0,
    customer_id: null,
    branch_id: null,
    notes: null,
    created_at: new Date(),
    completed_at: null,
  });

  if (config.MPESA_ENABLED && darajaClient.isConfigured()) {
    try {
      const result = await darajaClient.stkPush({
        phone: normalizedPhone,
        amount,
        accountReference: `SUB${shopId}`,
        description: `Plan ${plan}`,
      });
      payment.merchant_request_id = result.MerchantRequestID || null;
      payment.checkout_request_id = result.CheckoutRequestID || null;
    } catch (e) {
      payment.status = "failed";
      payment.result_desc = e.message;
      throw e;
    }
  } else {
    payment.merchant_request_id = `DEV-SUB-${payment.id}`;
    payment.checkout_request_id = `DEV-SUB-CHK-${payment.id}`;
    payment.mpesa_receipt_number = `SUB${String(payment.id).padStart(6, "0")}`;
    payment.result_code = 0;
    payment.result_desc = "Simulated subscription payment";
    finalizePayment(payment);
  }

  return payment;
}

export function processStkCallback(payload) {
  const stk = payload?.Body?.stkCallback || {};
  const checkoutId = stk.CheckoutRequestID;
  if (!checkoutId) return null;

  const payment = db.mpesaPayments.find((p) => p.checkout_request_id === checkoutId);
  if (!payment) return null;

  if (payment.status === "completed") return payment;

  const resultCode = stk.ResultCode;
  payment.result_code = resultCode;
  payment.result_desc = stk.ResultDesc || "";

  if (resultCode === 0) {
    const meta = extractCallbackMetadata(stk.CallbackMetadata);
    payment.mpesa_receipt_number = meta.MpesaReceiptNumber || payment.mpesa_receipt_number;
    finalizePayment(payment);
  } else {
    payment.status = "failed";
  }

  return payment;
}

export async function queryPaymentStatus(payment) {
  if (payment.status !== "pending" || !payment.checkout_request_id) return payment;
  if (!config.MPESA_ENABLED || !darajaClient.isConfigured()) return payment;
  if (payment.checkout_request_id.startsWith("DEV")) return payment;

  try {
    const result = await darajaClient.stkQuery(payment.checkout_request_id);
    const resultCode = result.ResultCode;
    if (String(resultCode) === "0") {
      payment.result_code = 0;
      payment.result_desc = result.ResultDesc || "";
      payment.mpesa_receipt_number = result.MpesaReceiptNumber || payment.mpesa_receipt_number;
      finalizePayment(payment);
    } else if (resultCode !== undefined && String(resultCode) !== "1032") {
      payment.status = "failed";
      payment.result_desc = result.ResultDesc || "";
    }
  } catch (e) {
    if (e instanceof MpesaError) {
      console.error("STK query failed:", e.message);
    }
  }

  return payment;
}
