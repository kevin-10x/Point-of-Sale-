import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";

test("real Nexus POS server: signed-in demo owner cannot initialize/activate even with configured-looking test key", async t => {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(port),
    SECRET_KEY: "fixture-only-session-secret", MPESA_ENABLED: "false", PAYSTACK_SECRET_KEY: "sk_test_" + "x".repeat(32) },
    stdio: "pipe" });
  t.after(() => child.kill());
  const started = await new Promise(resolve => {
    child.stdout.on("data", chunk => { if (chunk.toString().includes("Nexus POS running")) resolve(true); });
    child.once("exit", () => resolve(false));
    const timeout = setTimeout(() => resolve(false), 10000); timeout.unref();
  });
  assert.equal(started, true);
  let cookie = "";
  async function req(path, body, method) {
    const res = await fetch(origin + path, { method: method ?? (body ? "POST" : "GET"), redirect: "manual",
      headers: { ...(cookie ? { cookie } : {}), ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
      ...(body ? { body: new URLSearchParams(body) } : {}) });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    return res;
  }
  const csrf = html => html.match(/name="csrf_token"\s+value="([^"]+)"/)?.[1];
  const register = await req("/register");
  const token = csrf(await register.text());
  assert.ok(token);
  assert.equal((await req("/register", { csrf_token: token, shop_name: "Synthetic Shop", shop_email: "owner@example.test",
    username: "paystack_fixture_owner", email: "owner@example.test", password: "fake-only-test-password" })).status, 302);
  const loginToken = csrf(await (await req("/login")).text());
  assert.ok(loginToken);
  const login = await req("/login", { csrf_token: loginToken, username: "paystack_fixture_owner", password: "fake-only-test-password" });
  assert.equal(login.status, 302);
  const billing = await req("/billing/");
  assert.equal(billing.status, 200);
  const page = await billing.text();
  assert.match(page, /No money is accepted/);
  assert.match(page, /disabled aria-disabled="true"/);
  assert.doesNotMatch(page, /Switch with M-Pesa/);
  assert.equal((await req("/billing/paystack/initialize", { plan: "starter" })).status, 403);
  // The billing view has a CSRF token in the shared header (logout/nav); otherwise reuse login token.
  const billingToken = csrf(page) ?? loginToken;
  assert.equal((await req("/billing/paystack/initialize", { csrf_token: billingToken, plan: "starter" })).status, 503);
  assert.equal((await req("/billing/subscribe", { csrf_token: billingToken, plan: "starter", phone: "0700000000" })).status, 503);
  assert.equal((await req("/billing/paystack/callback?reference=forged")).status, 503);
  assert.equal((await req("/billing/paystack/webhook", { whatever: "forged" })).status, 503);
  const unchanged = await (await req("/billing/")).text();
  assert.match(unchanged, /Trial/i);
});
