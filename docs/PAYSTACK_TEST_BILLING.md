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

4. Open **http://127.0.0.1:3000/** on that computer, use the owner login, open Billing. With no test key enabled, checkout is disabled. The product uses actual Nexus views but only read-only shop operations on synthetic sample data. You can create another synthetic owner offline before restart; each gets a separate stable tenant UUID. No default demo credentials, online registration, retail merchant checkout, or business record writes are available.
5. Full simulated end-to-end test: `node --test tests/*.test.js`. It starts the actual app with an intercepted provider fixture and two synthetic owners, without any network to Paystack. No real card or phone details are collected.

## What works and what is not complete

- Local private persistence: operator-provisioned synthetic owner records with bcrypt cost 12, separate SQLite session and billing files, absolute 30-minute auth expiry, login rate limiting, rotating sessions on login, revocation on logout, CSRF, strict HTTP-only localhost cookies, no caching/indexing, no third-party script in staging, exact loopback Host check. Local HTTP is bound only to 127.0.0.1; this is not a public HTTPS deployment. Operational data is synthetic and read-only in staging—not a production POS database.
- Server-owned test licence catalog: KSh 500 Starter, 1,500 Standard, 3,000 Premium (sample prices from the existing demo, not approved real offers). Integer KES minor units. One-time manual 30-day renewal, no automatic deduction. M-Pesa-compatible intent uses supported hosted checkout when available in the account, never an automatic M-Pesa subscription. No retail transactions to Hauzral.
- Durable request-key mapping and one pending checkout per shop. Clicking twice, refreshing, reconnecting or restarting cannot create another pending licence checkout. The reference and official hosted checkout URL (when received) are saved; users can resume or request server verification. A lost provider response with no URL stays pending even across restart; reconcile provider-side before making any new attempt. No false activation when offline. If a reference was paid, it is settled once; a settled request key cannot renew again. A deliberate new request after settlement can renew.
- Server verification requires exact reference, test domain, amount, currency KES, and customer. Verify raw HMAC SHA-512 signed webhook then re-verify with provider; durable transaction ID uniqueness and atomic test access extension prevent double fulfillment. Missing, failed, mismatched, spoofed or unresolved events never grant test access. Test access is displayed separately from the unchanged product subscription status. Test verification does **not** grant production entitlement.
- **No actual Paystack test purchase or external webhook has been completed.** The test adapter requires an operator-provided test secret and exact fixed HTTPS callback path ending `/billing/paystack/callback`, plus `NEXUS_PAYSTACK_TEST_ENABLED=1`. The server fails startup on missing/invalid/live credentials when opted in. These settings are NOT filled by this branch. Use only an account-specific Paystack **test** key in a secret manager, never a live key or a key in your browser, repo or chat. Only synthetic `.test` users are allowed; actual provider acceptance of fixture emails remains unverified.
- Local loopback cannot receive real external webhooks/callbacks. Before connecting Paystack, review and set up a separately controlled free HTTPS staging ingress and durable managed persistence, rather than exposing this localhost app or allowing any public signup. A production-grade prototype requires HTTPS Secure cookies, authenticated tenant lookup and entitlement gate in a managed database, persistent operational store, email/identity verification, durable queue/reconciliation/reversal handling, provider-assisted test acceptance, rate controls, and security review; no customer or production data in tests. This branch's explicit loopback Host/origin policy and Strict cookie must not simply be relaxed to publish it. Until approved, use the fixture tests. The existing public site and deployment settings stay unchanged.

If one Paystack test account serves multiple apps, a single authenticated webhook dispatcher must route known app-scoped references; do not point the account's only webhook at one app and lose other events. Return HTTP 200 only after safely ignored or durably settled events; retry on unresolved verification. Never trust the redirect as evidence of payment. In private local testing, reopening the billing page and clicking Check payment is the recovery path.

Official references: https://paystack.com/docs/payments/accept-payments/ · https://paystack.com/docs/payments/verify-payments/ · https://paystack.com/docs/payments/webhooks/ · https://support.paystack.com/en/articles/2128322
