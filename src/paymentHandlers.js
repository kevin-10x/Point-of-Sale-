// Legacy Daraja retail and subscription entrypoints are deliberately disabled.
// The old demo completed fake payments and accepted unauthenticated callbacks.
// No API request, phone parsing, pending record, sale, receipt or plan mutation is permitted.
// Hauzral's separate private central Paystack SaaS test ledger does not use these handlers.
export const PAYMENT_UNAVAILABLE = "Electronic payment unavailable in this demo. No new payment prompt sent or sale confirmed. Use manual synthetic cash/credit only.";

function unavailable() {
  throw Object.assign(new Error(PAYMENT_UNAVAILABLE), { code: "legacy-payment-disabled" });
}
export function finalizePayment() { return unavailable(); }
export async function initiateSalePayment() { return unavailable(); }
export async function initiateSubscriptionPayment() { return unavailable(); }
export function processStkCallback() { return unavailable(); }
export async function queryPaymentStatus() { return unavailable(); }
