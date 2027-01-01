# Nexus POS — private Paystack test-mode SaaS staging

This branch adds an **isolated local staging mode** to the existing Express/EJS Nexus POS app. Never enable it on the live Vercel/Railway deployment. The regular in-memory demo still refuses all new SaaS checkout endpoints. No real payments or production entitlement can be activated by this branch.

## Run on your computer (free, Node 24)

1. Check out the draft branch, run `npm ci --ignore-scripts` and `npm run lint`.
2. Use a dedicated directory and environment, not a production database or environment file:

   ```bash
   umask 077
   export NEXUS_SAAS_STAGE=1
   export NEXUS_STAGE_DIR="$(mktemp -d "$HOME/nexus-stage.XXXXXX")"
   export SECRET_KEY="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
   export PORT=3000
   export NEXUS_BILLING_BACKEND=central-test
   export NEXUS_CENTRAL_TEST_ENABLED=0
   export NEXUS_CENTRAL_POPUP_ENABLED=0
   export NEXUS_PAYSTACK_TEST_ENABLED=0
   unset PAYSTACK_SECRET_KEY PAYSTACK_CALLBACK_URL
   ```

   Keep same directory and secret securely for subsequent restarts, and never commit, share, or paste the secret. Directory must be private (mode 700), separate from unrelated files. SQLite identity and billing files are mode 600.

3. Provision a synthetic owner locally; enter a strong unique password of at least 16 characters (maximum 72 bytes) without echo. Example:

   ```bash
   read -rsp "New synthetic owner password: " STAGE_PASSWORD; echo
   printf '%s' "$STAGE_PASSWORD" | node scripts/provision-stage-owner.js stageowner owner@example.test 'Synthetic Store'
   unset STAGE_PASSWORD
   npm start
   ```

4. Open **http://127.0.0.1:3000/** on that computer, use the owner login, open Billing. The default is private shared central test billing at the approved KSh 500 for 30 days, manual renewal only. With no central test configuration, checkout is disabled. The product uses actual Nexus views but only read-only shop operations on synthetic sample data. You can create another synthetic owner offline before restart; each gets a separate stable tenant UUID. No default demo credentials, online registration, retail merchant checkout, or business record writes are available.
5. Full simulated end-to-end test: `node --test tests/*.test.js`. It starts the actual app with intercepted provider and central contract fixtures and two synthetic owners, without any network to Paystack or any hosted billing service. No real card or phone details are collected.

## Shared central billing candidate (default, never public or live)

The server-only Nexus adapter follows the Hauzral central release candidate's product contract:
`POST /v1/products/nexus-pos/{status,checkout,verify}`. It does not send raw passwords, shop phone numbers, actual owner email, real customer data, or retail receipts. A verified private staged owner session supplies the stable persisted tenant UUID and actor ID; the server derives `test-nexus-` tenant and `test-nexus-owner-` actor claims, and a deterministic synthetic reserved-example payer alias. The HS256 assertion expires in 90 seconds and has fixed audience `hauzral-central-billing-test`, issuer `nexus-pos`, and `billing:admin` scope. The server owns the assertion key (never sent to browser). The user request allows only the selected card/mobile-money channel, server-generated session request key, or reference; all tenant, actor, amount, email, product and entitlement claims are server-derived or rejected.

The central service owns the single approved Nexus price (KES 50,000 integer minor units, KSh 500), one open payment per product/tenant, provider checkout URL and settled test ledger. Nexus validates the exact returned test product, price, currency, interval, no auto-renew and `productionEntitlement:false` before displaying any result. It never grants production or operational access on this basis. UI preserves the same checkout link/reference, displays pending/uncertain versus verified test explicitly, disables new payment attempts during an existing pending/active state, and shows EAT times for verified receipts. If central status is unavailable, it displays only the last-seen pending reference as unconfirmed, then requires recheck; no false success or duplicate retry. Nexus does not expose a Paystack webhook in central mode; signed webhook verification and actual provider traffic belong only at the central service.

To enable a **future approved sandbox only**, first provision a separately controlled, verified HTTPS central **test** Worker and dedicated D1 database with its live flags disabled, fixture-only data, product allowlist, and securely configure this product's unique random assertion key there. Then set `NEXUS_BILLING_BACKEND=central-test`, `NEXUS_CENTRAL_TEST_ENABLED=1`, `NEXUS_CENTRAL_BILLING_ORIGIN` (exact approved HTTPS origin with no path/port), and the matching `NEXUS_CENTRAL_ASSERTION_KEY` in the private app's secret environment. Generate at least 32 random bytes and encode base64url; never put keys in Git, chat, browser code or logs. Do **not** set Paystack keys in Nexus for central mode, do not enable both billing backends, and do not point staged app at a real/live service. Central callback `/return` alone never confirms payment; return to Nexus and check status. Neither central hosting nor real test provider connection is provided by this branch. Public HTTPS, actual D1 runtime, provider/KYC eligibility and production identity, privacy, payment/reversal/entitlement enforcement remain blocked pending approval, implementation and review.

## Official Popup (private synthetic test only)

Nexus uses the updated central v0.2.0 test response's nested `pending.accessCode`, `ownerMayResume`, and `popupAvailable`. Old responses missing the explicit actor/availability fields cannot expose a payment session. The central Worker stores its provider-issued access code encrypted under its separate test-only key and clears the capabilities after verification. Only the exact initiating signed actor receives resume capabilities; another actor in the same account may see pending status, but never the access code or checkout link.

The user first prepares a single test intent; the app returns to the billing page, not to any external checkout. With `NEXUS_CENTRAL_POPUP_ENABLED=1` and an approved central test configuration (including its separate Popup encryption settings and migration), the initiating owner may explicitly click Open secure Paystack test popup. Only then does the browser load the official `https://js.paystack.co/v2/inline.js` and request the current code from a CSRF-protected same-origin route. The route re-fetches central status, rechecks exact pending reference and owner permission, and returns only minimal test-mode metadata and code with no-store. The code is kept transiently in the JS call; no HTML embedding, logs, localStorage or session persistence of access codes. The generic shared `public/js/popup-client.mjs` is copied exactly from the approved central candidate, and calls the documented one-argument `new PaystackPop().resumeTransaction(accessCode)`. Nexus does not collect card data, PINs, OTPs, phone numbers or 3DS authentication responses. Any authentication occurs solely in Paystack's or the customer's bank's genuine hosted interface; test users must use official synthetic test details only.

SDK download, returned data, completion, cancellation, blocked browser, 3DS or payment interruption **never establishes payment or grants access**. Reopen status and explicitly use Check payment to verify the server's saved reference. The server re-verifies through central; the browser never sends a callback-provided reference to authorize payment. If Popup is unavailable, the user can explicitly click Open same checkout on Paystack. A CSRF-protected server action re-fetches central status, confirms the same pending reference and initiating actor, then redirects only to the official validated stored hosted checkout URL. It never creates another intent or automatically redirects/charges. Do not use fallback until any Popup is closed; poor connections recover through the one saved pending reference.

Only an authenticated billing view with an allowed, current Popup receives a CSP exception for official InlineJS path, explicit Paystack checkout/auth frames and provider connect origins. Other pages and JSON retain their restrictive base CSP. No wildcard origins. The local test used a fake SDK served by browser interception, including forged success and blocked SDK, while real external requests were blocked. Actual Paystack/3DS/browser interoperability and provider SDK CSP must be validated in an approved isolated HTTPS sandbox; this is not evidence of live in-app checkout. Some bank authentication flows may open a provider-controlled window; do not attempt to bypass provider security or collect its secrets.

Official Popup: https://paystack.com/docs/v2/ke/payments/online/checkout/popup . Official provider-hosted authentication: https://paystack.com/docs/guides/using_the_paystack_checkout_in_a_mobile_webview/ .

The central release candidate Worker v0.2.0, auth, catalog and both migrations were tested locally from the exact shared candidate source using disk-backed SQLite/D1 and intercepted provider responses, without copying the shared private catalog into this app. CI repeats the same Nexus HTTP flow against a separate durable Nexus-only contract fixture. To rerun against an authorized local copy of the exact candidate, set `NEXUS_CENTRAL_FIXTURE_DIR=/absolute/path/to/hauzral-central-billing-popup-v2` when running `node --test tests/central-stage-e2e.test.js`. This environment variable is strictly for test tooling, not runtime deployment. Both use synthetic fixtures only.

## Isolated legacy test adapter (developer regression only, not the approved catalog)

The separate previous direct-integration sandbox is retained solely for development regression and can be selected explicitly with `NEXUS_BILLING_BACKEND=isolated-test` and `NEXUS_CENTRAL_TEST_ENABLED=0`. It must never operate in parallel with central mode, collect retail money, or advertise the historical sample price tiers as commercial offers. Do not use this legacy path for the shared service or public launch. The following details describe the older isolated sandbox, not the approved central catalog:

## What works and what is not complete

- Local private persistence: operator-provisioned synthetic owner records with bcrypt cost 12, separate SQLite session and billing files, absolute 30-minute auth expiry, login rate limiting, rotating sessions on login, revocation on logout, CSRF, strict HTTP-only localhost cookies, no caching/indexing, no third-party script in staging, exact loopback Host check. Local HTTP is bound only to 127.0.0.1; this is not a public HTTPS deployment. Operational data is synthetic and read-only in staging—not a production POS database.
- Server-owned test licence catalog: KSh 500 Starter, 1,500 Standard, 3,000 Premium (sample prices from the existing demo, not approved real offers). Integer KES minor units. One-time manual 30-day renewal, no automatic deduction. M-Pesa-compatible intent uses supported hosted checkout when available in the account, never an automatic M-Pesa subscription. No retail transactions to Hauzral.
- Durable request-key mapping and one pending checkout per shop. Clicking twice, refreshing, reconnecting or restarting cannot create another pending licence checkout. The reference and official hosted checkout URL (when received) are saved; users can resume or request server verification. A lost provider response with no URL stays pending even across restart; reconcile provider-side before making any new attempt. No false activation when offline. If a reference was paid, it is settled once; a settled request key cannot renew again. A deliberate new request after settlement can renew.
- Server verification requires exact reference, test domain, amount, currency KES, and customer. Verify raw HMAC SHA-512 signed webhook then re-verify with provider; durable transaction ID uniqueness and atomic test access extension prevent double fulfillment. Missing, failed, mismatched, spoofed or unresolved events never grant test access. Test access is displayed separately from the unchanged product subscription status. Test verification does **not** grant production entitlement.
- **No actual Paystack test purchase or external webhook has been completed.** The test adapter requires an operator-provided test secret and exact fixed HTTPS callback path ending `/billing/paystack/callback`, plus `NEXUS_PAYSTACK_TEST_ENABLED=1`. The server fails startup on missing/invalid/live credentials when opted in. These settings are NOT filled by this branch. Use only an account-specific Paystack **test** key in a secret manager, never a live key or a key in your browser, repo or chat. Only synthetic `.test` users are allowed; actual provider acceptance of fixture emails remains unverified.
- Local loopback cannot receive real external webhooks/callbacks. Before connecting Paystack, review and set up a separately controlled free HTTPS staging ingress and durable managed persistence, rather than exposing this localhost app or allowing any public signup. A production-grade prototype requires HTTPS Secure cookies, authenticated tenant lookup and entitlement gate in a managed database, persistent operational store, email/identity verification, durable queue/reconciliation/reversal handling, provider-assisted test acceptance, rate controls, and security review; no customer or production data in tests. This branch's explicit loopback Host/origin policy and Strict cookie must not simply be relaxed to publish it. Until approved, use the fixture tests. The existing public site and deployment settings stay unchanged.

If one Paystack test account serves multiple apps, a single authenticated webhook dispatcher must route known app-scoped references; do not point the account's only webhook at one app and lose other events. Return HTTP 200 only after safely ignored or durably settled events; retry on unresolved verification. Never trust the redirect as evidence of payment. In private local testing, reopening the billing page and clicking Check payment is the recovery path.

Official references: https://paystack.com/docs/payments/accept-payments/ · https://paystack.com/docs/payments/verify-payments/ · https://paystack.com/docs/payments/webhooks/ · https://support.paystack.com/en/articles/2128322
