import express from "express";
import { db, getActiveSession } from "../store.js";
import { flash, getShopId, isShopAccessible, requireLogin } from "../middleware.js";
import { computeSessionSummary, formatMoney } from "../utils.js";

const router = express.Router();

router.get("/", requireLogin, (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot manage shop registers directly.",
    });
  }

  const shopId = getShopId(req);
  const activeSession = getActiveSession(shopId);
  const activeSummary = activeSession ? computeSessionSummary(activeSession) : null;

  const branches = db.branches
    .filter((b) => b.shop_id === shopId && b.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));

  const sessions = db.posSessions
    .filter((s) => s.shop_id === shopId)
    .sort((a, b) => new Date(b.opened_at) - new Date(a.opened_at))
    .map((s) => {
      const openedBy = db.users.get(s.opened_by);
      const closedBy = s.closed_by ? db.users.get(s.closed_by) : null;
      const branch = s.branch_id ? db.branches.get(s.branch_id) : null;
      const summary = computeSessionSummary(s);
      return { ...s, openedBy, closedBy, branch, summary };
    });

  return res.render("sessions/index", {
    title: "Register Sessions",
    pageTitle: "Register Sessions",
    activeSession,
    activeSummary,
    branches,
    sessions,
  });
});

router.post("/open", requireLogin, (req, res) => {
  if (req.currentUser.is_super_admin) {
    return res.status(403).render("error", {
      title: "Forbidden",
      code: 403,
      message: "Super admins cannot open registers.",
    });
  }

  const shopId = getShopId(req);
  const existing = getActiveSession(shopId);
  if (existing) {
    flash(req, "warning", `Register session #${existing.id} is already open.`);
    return res.redirect("/sessions/");
  }

  const openingBalance = Math.max(0, Number(req.body.opening_balance) || 0);
  const branchId = req.body.branch_id ? parseInt(req.body.branch_id, 10) : null;
  const branch = branchId ? db.branches.get(branchId) : null;
  if (branch && !isShopAccessible(req, branch)) {
    flash(req, "danger", "Invalid branch selected.");
    return res.redirect("/sessions/");
  }
  const notes = String(req.body.notes || "").trim();

  const session = db.posSessions.insert({
    shop_id: shopId,
    branch_id: branch ? branch.id : null,
    opened_by: req.currentUser.id,
    closed_by: null,
    opening_balance: openingBalance,
    closing_balance_expected: null,
    closing_balance_counted: null,
    cash_difference: null,
    status: "open",
    notes,
    opened_at: new Date(),
    closed_at: null,
  });

  flash(req, "success", `Opened register session #${session.id} with KSh ${formatMoney(openingBalance)} float.`);
  return res.redirect("/sessions/");
});

router.post("/:id/movement", requireLogin, (req, res) => {
  const sessionId = parseInt(req.params.id, 10);
  const session = db.posSessions.get(sessionId);
  if (!session || !isShopAccessible(req, session)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Register session not found.",
    });
  }
  if (session.status !== "open") {
    flash(req, "warning", "Cannot record cash movements on a closed session.");
    return res.redirect("/sessions/");
  }

  const type = req.body.type === "in" ? "in" : "out";
  const amount = Number(req.body.amount);
  const reason = String(req.body.reason || "").trim();

  if (isNaN(amount) || amount <= 0) {
    flash(req, "danger", "Enter a valid cash amount greater than zero.");
    return res.redirect("/sessions/");
  }
  if (!reason) {
    flash(req, "danger", "Provide a reason for the cash movement.");
    return res.redirect("/sessions/");
  }

  db.cashMovements.insert({
    shop_id: session.shop_id,
    session_id: session.id,
    user_id: req.currentUser.id,
    type,
    amount,
    reason,
    created_at: new Date(),
  });

  flash(
    req,
    "success",
    `Recorded Cash ${type === "in" ? "In" : "Out"} of KSh ${formatMoney(amount)}.`
  );
  return res.redirect("/sessions/");
});

router.post("/:id/close", requireLogin, (req, res) => {
  const sessionId = parseInt(req.params.id, 10);
  const session = db.posSessions.get(sessionId);
  if (!session || !isShopAccessible(req, session)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Register session not found.",
    });
  }
  if (session.status !== "open") {
    flash(req, "warning", "Session is already closed.");
    return res.redirect(`/sessions/${session.id}`);
  }

  const countedRaw = req.body.closing_balance_counted;
  const counted = Number(countedRaw);
  if (countedRaw === "" || isNaN(counted) || counted < 0) {
    flash(req, "danger", "Enter a valid counted cash amount.");
    return res.redirect("/sessions/");
  }

  const summary = computeSessionSummary(session);
  const expected = summary.expectedCash;
  const difference = counted - expected;
  const closingNotes = String(req.body.notes || "").trim();

  session.closing_balance_expected = expected;
  session.closing_balance_counted = counted;
  session.cash_difference = difference;
  session.closed_by = req.currentUser.id;
  session.closed_at = new Date();
  session.status = "closed";
  if (closingNotes) {
    session.notes = session.notes ? `${session.notes} | Close: ${closingNotes}` : closingNotes;
  }

  flash(req, "success", `Session #${session.id} closed. Variance: KSh ${formatMoney(difference)}.`);
  return res.redirect(`/sessions/${session.id}`);
});

router.get("/:id", requireLogin, (req, res) => {
  const sessionId = parseInt(req.params.id, 10);
  const session = db.posSessions.get(sessionId);
  if (!session || !isShopAccessible(req, session)) {
    return res.status(404).render("error", {
      title: "Not Found",
      code: 404,
      message: "Register session not found.",
    });
  }

  const summary = computeSessionSummary(session);
  const openedBy = db.users.get(session.opened_by);
  const closedBy = session.closed_by ? db.users.get(session.closed_by) : null;
  const branch = session.branch_id ? db.branches.get(session.branch_id) : null;
  const shop = db.shops.get(session.shop_id);

  const movementsWithUser = summary.movements.map((m) => ({
    ...m,
    user: db.users.get(m.user_id),
  }));

  return res.render("sessions/zreport", {
    title: `Z-Report #${session.id}`,
    pageTitle: `Z-Report · Session #${session.id}`,
    session,
    summary: { ...summary, movements: movementsWithUser },
    openedBy,
    closedBy,
    branch,
    shop,
  });
});

export default router;
