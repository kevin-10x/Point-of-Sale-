import { stageDirectory, openStageIdentity } from "./stageIdentity.js";
import { openIsolatedTestLedger } from "./paystackSqliteTestStore.js";
import { createPaystackTestBilling } from "./paystackBilling.js";
import { db, createBranch, createProduct } from "./store.js";
import { config } from "./config.js";
import { createCentralNexusBilling } from "./centralNexusBilling.js";
import { join } from "node:path";
import { chmodSync, existsSync, lstatSync } from "node:fs";

export function startStage(env = process.env) {
  const directory = stageDirectory(env);
  if (typeof env.SECRET_KEY !== "string" || env.SECRET_KEY.length < 48 || !/^[a-fA-F0-9]+$/.test(env.SECRET_KEY) ||
      !/[0-9]/.test(env.SECRET_KEY) || !/[a-fA-F]/.test(env.SECRET_KEY)) throw new Error("Private stage needs a generated random hex SECRET_KEY (48+ characters)");
  const identity = openStageIdentity(directory);
  const backend = env.NEXUS_BILLING_BACKEND || "central-test";
  if (!["central-test","isolated-test"].includes(backend)) throw new Error("Unsupported test billing backend");
  if (backend === "central-test" && env.NEXUS_PAYSTACK_TEST_ENABLED === "1") throw new Error("Direct provider billing is disabled in central stage");
  if (backend === "isolated-test" && env.NEXUS_CENTRAL_TEST_ENABLED === "1") throw new Error("Central billing cannot mix with isolated test ledger");
  let ledger = null;
  if (backend === "isolated-test") {
    const path = join(directory, "billing.sqlite");
    if (existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() ||
      (lstatSync(path).mode & 0o077))) throw new Error("Unsafe billing database file");
    ledger = openIsolatedTestLedger(path);
    chmodSync(path, 0o600);
  }
  for (const owner of identity.owners()) {
    // Actual existing dashboard and POS views: isolated synthetic sample records; no operational data persistence/PII.
    db.shops.insert({ id: owner.id, name: owner.shopName, email: owner.email, subscription_plan: "starter",
      subscription_status: "trial", subscription_expires_at: null, is_active: true, tax_rate: 0, currency: "KSh",
      phone: "", address: "", receipt_footer: "Private synthetic stage", created_at: new Date() });
    db.users.insert({ id: owner.id, shop_id: owner.id, username: owner.username, email: owner.email,
      role: "owner", is_active: true, created_at: new Date() });
    createBranch({ shop_id: owner.id, name: "Synthetic branch" });
    createProduct({ shop_id: owner.id, name: owner.shopName + " sample inventory item", selling_price: 100,
      buying_price: 65, stock_quantity: 5 });
  }
  const prices = Object.fromEntries(Object.entries(config.SUBSCRIPTION_PLANS).map(([k,v]) => [k, v.price * 100]));
  let billing = null;
  if (backend === "isolated-test" && env.NEXUS_PAYSTACK_TEST_ENABLED === "1") {
    // Any invalid/live key or malformed callback aborts startup, not a silent fallback.
    billing = createPaystackTestBilling({ store: ledger, secret: env.PAYSTACK_SECRET_KEY, callbackUrl: env.PAYSTACK_CALLBACK_URL, prices });
  }
  let centralBilling = null;
  if (backend === "central-test" && env.NEXUS_CENTRAL_TEST_ENABLED === "1") {
    centralBilling=createCentralNexusBilling({origin:env.NEXUS_CENTRAL_BILLING_ORIGIN,assertionKey:env.NEXUS_CENTRAL_ASSERTION_KEY});
  }
  const popupEnabled=Boolean(backend === "central-test" && centralBilling && env.NEXUS_CENTRAL_POPUP_ENABLED === "1");
  return { identity, ledger, billing, centralBilling, popupEnabled, backend, prices, directory };
}
