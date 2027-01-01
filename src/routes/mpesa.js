import express from "express";
import { db } from "../store.js";
import { isShopAccessible, requireLogin } from "../middleware.js";

const router = express.Router();

// Do not acknowledge or mutate anything from the old unsigned provider callback.
router.post("/callback", (_req, res) => {
  res.status(503).json({ error: "Legacy M-Pesa callback disabled; no payment confirmed." });
});

router.get("/status/:paymentId", requireLogin, (req, res) => {
  const id = Number(req.params.paymentId);
  const payment = Number.isSafeInteger(id) && id > 0 ? db.mpesaPayments.get(id) : null;
  if (!payment || !isShopAccessible(req, payment)) return res.status(404).json({ error:"Not found" });
  res.set("Cache-Control","no-store");
  // Any old pending or simulated completed row is explicitly unverified, not a receipt.
  return res.status(503).json({ status:"unverified", paymentConfirmed:false,
    error:"Legacy payment verification unavailable; reconcile independently before collecting again." });
});
export default router;
