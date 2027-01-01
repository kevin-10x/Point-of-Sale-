// Loaded ONLY by test subprocess (--import). No network fallback.
import { readFileSync, writeFileSync } from "node:fs";
function load() { return JSON.parse(readFileSync(process.env.NEXUS_FIXTURE_PATH, "utf8")); }
globalThis.fetch = async (url, options) => {
  if (typeof url !== "string" || !url.startsWith("https://api.paystack.co/transaction/")) throw new Error("Fixture forbids other network requests");
  const state = load();
  if (url.endsWith("/initialize")) {
    const body = JSON.parse(options.body);
    state.initializations += 1;
    state.orders[body.reference] = { ...body, id: state.initializations, status: "pending", domain: "test" };
    writeFileSync(process.env.NEXUS_FIXTURE_PATH, JSON.stringify(state));
    if (state.initFailure) throw new Error("simulated lost provider response");
    return Response.json({ status: true, data: { reference: body.reference, authorization_url: "https://checkout.paystack.com/test-" + body.reference } });
  }
  const reference = url.split("/").at(-1);
  const order = state.orders[reference];
  if (!order || state.verifyFailure) return Response.json({ status:false }, { status:503 });
  return Response.json({ status: true, data: { ...order, customer: { email:order.email }, ...(state.patch || {}) } });
};
