import express from "express";
import { db } from "../store.js";
import { isShopAccessible, requireLogin } from "../middleware.js";
import { processStkCallback, queryPaymentStatus } from "../paymentHandlers.js";

const router = express.Router();

router.post("/callback", (req, res) => {
  processStkCallback(req.body || {});
  return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
});

router.get("/status/:paymentId", requireLogin, async (req, res) => {
  const paymentId = parseInt(req.params.paymentId, 10);
  let payment = db.mpesaPayments.get(paymentId);
  if (!payment || !isShopAccessible(req, payment)) {
    return res.status(404).json({ error: "Not found" });
  }

  if (payment.status === "pending") {
    payment = await queryPaymentStatus(payment);
  }

  return res.json({
    id: payment.id,
    status: payment.status,
    payment_type: payment.payment_type,
    sale_id: payment.sale_id,
    result_desc: payment.result_desc,
    mpesa_receipt: payment.mpesa_receipt_number,
  });
});

export default router;
