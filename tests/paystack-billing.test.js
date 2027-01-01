import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPaystackTestBilling } from "../src/paystackBilling.js";
import { openIsolatedTestLedger } from "../src/paystackSqliteTestStore.js";

const secret = "sk_test_" + "x".repeat(32); // dummy fixture only; never used for a network call
const prices = { starter: 50000, standard: 150000, premium: 300000 };
const owner = { role: "owner", tenantId: "10000000-0000-4000-8000-000000000001", email: "shop@example.test", emailVerified: true };
const other = { ...owner, tenantId: "10000000-0000-4000-8000-000000000002" };
const now = Date.UTC(2027, 0, 1);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "nexus-paystack-test-"));
  const filename = join(dir, "isolated-ledger.sqlite");
  let ledger = openIsolatedTestLedger(filename);
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const calls = [];
  let patch = {};
  let id = 1;
  let checkoutHost = "https://checkout.paystack.com/sample";
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.redirect, "error");
    if (url.endsWith("/initialize")) {
      const p = JSON.parse(options.body);
      return Response.json({ status: true, data: { reference: p.reference, authorization_url: checkoutHost } });
    }
    const ref = url.split("/").at(-1);
    const pending = ledger.find(ref);
    return Response.json({ status: true, data: { id, reference: ref, status: "success", domain: "test",
      currency: "KES", amount: pending.amount, customer: { email: pending.email }, ...patch } });
  };
  const options = () => ({ store: ledger, secret, prices, callbackUrl: "https://app.example.test/billing/paystack/callback", clock: () => now, fetchImpl: fakeFetch });
  return { calls, get ledger() { return ledger; }, options, get billing() { return createPaystackTestBilling(options()); },
    change(p) { patch = p; }, setId(v) { id = v; }, setCheckout(v) { checkoutHost = v; },
    reopen() { ledger.close(); ledger = openIsolatedTestLedger(filename); } };
}

function signed(ref) {
  const raw = Buffer.from(JSON.stringify({ event: "charge.success", data: { reference: ref } }));
  return [raw, createHmac("sha512", secret).update(raw).digest("hex")];
}

test("requires test key, secure callback, configured amounts and persistent-identity contract", (t) => {
  const x = fixture(t);
  for (const option of [{ secret: "sk_live_" + "x".repeat(32) }, { secret: "" }, { prices: { ...prices, starter: 0 } },
    { store: null }, { callbackUrl: "http://example.test/billing/paystack/callback" }, { callbackUrl: "https://example.test/other" }]) {
    assert.throws(() => createPaystackTestBilling({ ...x.options(), ...option }));
  }
});

test("initialize builds server-controlled KES SaaS test order; unauthorized identity, invalid plan and client values cannot charge", async (t) => {
  const x = fixture(t);
  for (const actor of [null, { ...owner, role: "cashier" }, { ...owner, emailVerified: false }, { ...owner, tenantId: "1" }]) {
    await assert.rejects(x.billing.initialize(actor, "starter"), /owner-required/);
  }
  await assert.rejects(x.billing.initialize(owner, "constructor"), /invalid-plan/);
  assert.equal(x.calls.length, 0);
  const order = await x.billing.initialize({ ...owner, amount: 1 }, "starter");
  assert.equal(order.amount, 50000);
  assert.equal(order.mode, "test");
  const body = JSON.parse(x.calls[0].options.body);
  assert.equal(body.amount, 50000);
  assert.equal(body.currency, "KES");
  assert.equal(body.metadata.product, "nexus-pos");
  assert.equal(body.plan, undefined, "no recurring plan or auto-debit");
  assert.equal(x.ledger.find(order.reference).tenantId, owner.tenantId);
  assert.equal(x.ledger.access(owner.tenantId), undefined);
});

test("rejects checkout URL that isn't the official HTTPS hosted checkout", async (t) => {
  const x = fixture(t);
  x.setCheckout("https://checkout.paystack.com.evil.example.test/phishing");
  await assert.rejects(x.billing.initialize(owner, "starter"), /invalid-checkout-url/);
});

test("tenant cannot verify another tenant's reference, or an outside-product reference", async (t) => {
  const x = fixture(t);
  const order = await x.billing.initialize(owner, "starter");
  await assert.rejects(x.billing.verify(other, order.reference), /not-found/);
  await assert.rejects(x.billing.verify(owner, "anything"), /not-found/);
  assert.equal(x.calls.length, 1);
});

test("server verify fails closed on amount, currency, reference, live mode or customer mismatch", async (t) => {
  const x = fixture(t);
  const order = await x.billing.initialize(owner, "premium");
  for (const field of [{ amount: 1 }, { currency: "USD" }, { reference: "wrong" }, { domain: "live" },
    { customer: { email: "other@example.test" } }]) {
    x.change(field);
    await assert.rejects(x.billing.verify(owner, order.reference), /transaction-mismatch/);
  }
  x.change({ status: "failed" });
  assert.equal((await x.billing.verify(owner, order.reference)).status, "pending");
  assert.equal(x.ledger.access(owner.tenantId), undefined);
});

test("raw HMAC webhook requires signature; reverify against API and apply once across replay/restarts", async (t) => {
  const x = fixture(t);
  const order = await x.billing.initialize(owner, "standard");
  const [raw, sig] = signed(order.reference);
  await assert.rejects(x.billing.webhook(raw, "a".repeat(128)), /invalid-signature/);
  await assert.rejects(x.billing.webhook(Buffer.concat([raw, Buffer.from(" ")]), sig), /invalid-signature/);
  assert.equal(x.ledger.access(owner.tenantId), undefined);
  const results = await Promise.all([x.billing.webhook(raw, sig), x.billing.verify(owner, order.reference)]);
  assert.equal(results.every(r => r.status === "settled"), true);
  const expire = now + 30 * 86400000;
  assert.equal(x.ledger.access(owner.tenantId).expiresAt, expire);
  x.reopen();
  assert.equal((await x.billing.webhook(raw, sig)).repeated, true);
  assert.equal(x.ledger.access(owner.tenantId).expiresAt, expire);
  const renewal = await x.billing.initialize(owner, "standard");
  x.setId(2);
  await x.billing.verify(owner, renewal.reference);
  assert.equal(x.ledger.access(owner.tenantId).expiresAt, expire + 30 * 86400000);
  assert.equal(x.ledger.access(other.tenantId), undefined);
});

test("transaction ID reuse cannot settle a second reference; atomic persistence rolls back", async (t) => {
  const x = fixture(t);
  const a = await x.billing.initialize(owner, "starter");
  const b = await x.billing.initialize(other, "starter");
  await x.billing.verify(owner, a.reference);
  await assert.rejects(x.billing.verify(other, b.reference));
  assert.equal(x.ledger.find(b.reference).status, "pending");
  assert.equal(x.ledger.access(other.tenantId), undefined);
});
