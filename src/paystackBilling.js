// Candidate SaaS fee adapter: deliberately NOT connected to the demo's in-memory users or payment store.
// The caller must establish a persistent, authenticated owner identity, not accept identity from an HTTP body.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const prefix = "nexus-pos-test-";
const referencePattern = /^nexus-pos-test-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const tenantPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plans = Object.freeze(["starter", "standard", "premium"]);

export class BillingError extends Error {
  constructor(code) { super(code); this.name = "BillingError"; this.code = code; }
}
function requireValue(condition, code) { if (!condition) throw new BillingError(code); }

export function verifyPaystackSignature(raw, signature, key) {
  if (!Buffer.isBuffer(raw) || raw.length > 64 * 1024 || typeof signature !== "string" ||
      !/^[a-fA-F0-9]{128}$/.test(signature) || !/^sk_test_[A-Za-z0-9]+$/.test(key || "")) return false;
  const expected = createHmac("sha512", key).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export function createPaystackTestBilling({ store, secret, callbackUrl, prices, fetchImpl = fetch, clock = Date.now }) {
  requireValue(/^sk_test_[A-Za-z0-9]{20,}$/.test(secret || ""), "test-key-required");
  requireValue(store && typeof store.createPending === "function" && typeof store.find === "function" &&
    typeof store.applyVerified === "function" && typeof store.recordCheckout === "function", "durable-store-required");
  let callback;
  try { callback = new URL(callbackUrl); } catch {}
  requireValue(callback && callback.protocol === "https:" && !callback.username && !callback.password &&
    callback.pathname === "/billing/paystack/callback" && !callback.search && !callback.hash,
    "invalid-callback");
  const catalog = {};
  for (const plan of plans) {
    requireValue(Number.isSafeInteger(prices?.[plan]) && prices[plan] > 0, "invalid-server-price");
    catalog[plan] = prices[plan];
  }

  // Never derive the API host or secret from a request, never send credentials to redirects.
  async function api(path, payload) {
    let response;
    try {
      response = await fetchImpl("https://api.paystack.co" + path, {
        method: payload ? "POST" : "GET",
        headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.status !== true || !result.data || typeof result.data !== "object") throw new Error();
      return result.data;
    } catch { throw new BillingError("provider-unavailable"); }
  }

  function validateOwner(owner) {
    requireValue(owner?.role === "owner" && typeof owner.tenantId === "string" &&
      tenantPattern.test(owner.tenantId) && owner.emailVerified === true &&
      typeof owner.email === "string" && owner.email.length <= 254 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner.email), "owner-required");
    return { tenantId: owner.tenantId.toLowerCase(), email: owner.email.toLowerCase() };
  }

  async function initialize(owner, plan, requestKey = randomUUID()) {
    const { tenantId, email } = validateOwner(owner);
    requireValue(plans.includes(plan), "invalid-plan");
    requireValue(typeof requestKey === "string" && tenantPattern.test(requestKey), "invalid-request-key");
    const pending = { reference: prefix + randomUUID(), tenantId, email, plan, amount: catalog[plan],
      currency: "KES", createdAt: clock(), requestKey };
    // Persist before the remote call: verification/reconciliation remains possible if checkout init times out.
    const intent = await store.createPending(pending);
    if (!intent.created) {
      const row = intent.row;
      if (row.status === "settled") return { reference: row.reference, status: "settled", amount: row.amount, currency: "KES", mode: "test" };
      return { reference: row.reference, status: "pending", authorizationUrl: row.authorizationUrl || null,
        amount: row.amount, currency: "KES", mode: "test" };
    }
    const data = await api("/transaction/initialize", { email, amount: pending.amount, currency: "KES",
      reference: pending.reference, callback_url: callback.toString(),
      metadata: { product: "nexus-pos", purpose: "saas_test_month" } });
    requireValue(data.reference === pending.reference, "reference-mismatch");
    let checkout;
    try { checkout = new URL(data.authorization_url); } catch {}
    requireValue(checkout && checkout.origin === "https://checkout.paystack.com" &&
      !checkout.username && !checkout.password && checkout.pathname !== "/", "invalid-checkout-url");
    await store.recordCheckout(pending.reference, checkout.toString());
    return { reference: pending.reference, status: "pending", authorizationUrl: checkout.toString(), amount: pending.amount,
      currency: "KES", mode: "test" };
  }

  async function settle(reference, owner) {
    requireValue(typeof reference === "string" && referencePattern.test(reference), "not-found");
    const pending = await store.find(reference);
    requireValue(pending, "not-found");
    if (owner !== undefined) {
      const identity = validateOwner(owner);
      requireValue(pending.tenantId === identity.tenantId, "not-found");
    }
    if (pending.status === "settled") return { status: "settled", reference, repeated: true };
    const result = await api("/transaction/verify/" + encodeURIComponent(reference));
    requireValue(result.reference === pending.reference && result.domain === "test" &&
      result.currency === pending.currency && result.amount === pending.amount &&
      typeof result.customer?.email === "string" && result.customer.email.toLowerCase() === pending.email,
      "transaction-mismatch");
    if (result.status !== "success") return { status: "pending", reference };
    requireValue(Number.isSafeInteger(result.id) && result.id > 0, "invalid-transaction-id");
    return store.applyVerified({ reference, providerId: String(result.id), now: clock() });
  }

  async function verify(owner, reference) {
    validateOwner(owner);
    return settle(reference, owner);
  }

  async function webhook(raw, signature) {
    requireValue(verifyPaystackSignature(raw, signature, secret), "invalid-signature");
    let event;
    try { event = JSON.parse(raw.toString("utf8")); } catch { throw new BillingError("invalid-event"); }
    requireValue(event && typeof event === "object", "invalid-event");
    if (event.event !== "charge.success") return { status: "ignored" };
    const reference = event.data?.reference;
    if (typeof reference !== "string" || !referencePattern.test(reference)) return { status: "ignored" };
    const result = await settle(reference);
    // If Paystack's verify endpoint is temporarily inconsistent, retry rather than acknowledge fulfillment.
    requireValue(result.status === "settled", "verification-pending");
    return result;
  }

  return Object.freeze({ initialize, verify, webhook });
}
