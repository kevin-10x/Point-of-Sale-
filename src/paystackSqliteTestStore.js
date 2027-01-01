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
      providerId TEXT UNIQUE, settledAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS test_access(
      tenantId TEXT PRIMARY KEY, plan TEXT NOT NULL, expiresAt INTEGER NOT NULL
    );
  `);
  const find = (reference) => db.prepare("SELECT * FROM test_payment WHERE reference = ?").get(reference);
  return Object.freeze({
    createPending(p) {
      db.prepare("INSERT INTO test_payment(reference, tenantId, email, plan, amount, currency, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(p.reference, p.tenantId, p.email, p.plan, p.amount, p.currency, p.createdAt);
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
