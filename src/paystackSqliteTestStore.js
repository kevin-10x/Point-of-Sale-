// Persistent test ledger for isolated local Node 22.13+ / Node 24 experiments.
// NOT suitable for Vercel's ephemeral filesystem. Not imported by the demo server.
import { DatabaseSync } from "node:sqlite";

const thirtyDays = 30 * 24 * 60 * 60 * 1000;
export function openIsolatedTestLedger(filename) {
  if (typeof filename !== "string" || !filename || filename === ":memory:") throw new Error("File-backed test ledger required");
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS test_payment(
      reference TEXT PRIMARY KEY, tenantId TEXT NOT NULL, email TEXT NOT NULL,
      plan TEXT NOT NULL CHECK(plan IN ('starter','standard','premium')),
      amount INTEGER NOT NULL CHECK(amount > 0), currency TEXT NOT NULL CHECK(currency = 'KES'),
      createdAt INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','settled')),
      providerId TEXT UNIQUE, settledAt INTEGER, authorizationUrl TEXT
    );
    CREATE TABLE IF NOT EXISTS test_checkout_request(
      tenantId TEXT NOT NULL, requestKey TEXT NOT NULL, reference TEXT NOT NULL,
      PRIMARY KEY(tenantId, requestKey)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS test_pending_tenant ON test_payment(tenantId) WHERE status='pending';
    CREATE TABLE IF NOT EXISTS test_access(
      tenantId TEXT PRIMARY KEY, plan TEXT NOT NULL, expiresAt INTEGER NOT NULL
    );
  `);
  if (!db.prepare("PRAGMA table_info(test_payment)").all().some(c => c.name === "authorizationUrl")) {
    db.exec("ALTER TABLE test_payment ADD COLUMN authorizationUrl TEXT");
  }
  const find = (reference) => db.prepare("SELECT * FROM test_payment WHERE reference = ?").get(reference);
  return Object.freeze({
    createPending(p) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const prior = db.prepare("SELECT reference FROM test_checkout_request WHERE tenantId=? AND requestKey=?").get(p.tenantId, p.requestKey);
        if (prior) {
          const row = find(prior.reference);
          if (!row || row.plan !== p.plan) throw new Error("Request key conflict");
          db.exec("COMMIT"); return { created: false, row };
        }
        const active = db.prepare("SELECT * FROM test_payment WHERE tenantId=? AND status='pending'").get(p.tenantId);
        if (active && active.plan !== p.plan) throw new Error("Reconcile the pending checkout before switching plans");
        if (!active) db.prepare("INSERT INTO test_payment(reference, tenantId, email, plan, amount, currency, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(p.reference, p.tenantId, p.email, p.plan, p.amount, p.currency, p.createdAt);
        const ref = active?.reference || p.reference;
        db.prepare("INSERT INTO test_checkout_request(tenantId,requestKey,reference) VALUES(?,?,?)")
          .run(p.tenantId, p.requestKey, ref);
        const row = find(ref);
        db.exec("COMMIT"); return { created: !active, row };
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    recordCheckout(reference, authorizationUrl) {
      db.prepare("UPDATE test_payment SET authorizationUrl=? WHERE reference=? AND status='pending'").run(authorizationUrl, reference);
    },
    history(tenantId) {
      return db.prepare("SELECT reference, plan, amount, status, createdAt, authorizationUrl FROM test_payment WHERE tenantId=? ORDER BY createdAt DESC LIMIT 50").all(tenantId);
    },
    find,
    access(tenantId) { return db.prepare("SELECT * FROM test_access WHERE tenantId = ?").get(tenantId); },
    applyVerified({ reference, providerId, now }) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const pending = find(reference);
        if (!pending) throw new Error("Unknown payment");
        if (pending.status === "settled") {
          db.exec("COMMIT");
          return { status: "settled", reference, repeated: true };
        }
        const old = db.prepare("SELECT expiresAt FROM test_access WHERE tenantId = ?").get(pending.tenantId);
        const expiresAt = Math.max(now, old?.expiresAt ?? 0) + thirtyDays;
        db.prepare("UPDATE test_payment SET providerId=?, settledAt=?, status='settled' WHERE reference=? AND status='pending'")
          .run(providerId, now, reference);
        db.prepare("INSERT INTO test_access(tenantId, plan, expiresAt) VALUES (?, ?, ?) ON CONFLICT(tenantId) DO UPDATE SET plan=excluded.plan, expiresAt=excluded.expiresAt")
          .run(pending.tenantId, pending.plan, expiresAt);
        db.exec("COMMIT");
        return { status: "settled", reference, repeated: false, expiresAt };
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    close() { db.close(); },
  });
}
