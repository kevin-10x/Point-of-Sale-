// Private, local-only SaaS staging identity database; never loads production identities.
import { DatabaseSync } from "node:sqlite";
import { randomUUID, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import bcrypt from "bcryptjs";
import session from "express-session";

const ttl = 30 * 60 * 1000;
const dummyHash = bcrypt.hashSync(randomBytes(32).toString("hex"), 12);
const usernamePattern = /^[a-z][a-z0-9_-]{2,31}$/;
const syntheticEmail = /^[a-z0-9][a-z0-9._+-]{0,62}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.test$/;

export function stageDirectory(env = process.env) {
  if (env.NEXUS_SAAS_STAGE !== "1") throw new Error("Private staging mode required");
  const path = env.NEXUS_STAGE_DIR;
  if (!path || !path.startsWith("/") || resolve(path) === "/") throw new Error("Specify an absolute isolated NEXUS_STAGE_DIR");
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink()) throw new Error("Invalid staging directory");
  const resolved = realpathSync(path);
  if ((lstatSync(resolved).mode & 0o077) !== 0) throw new Error("Stage directory must be private (chmod 700)");
  return resolved;
}

function secureDb(directory, name) {
  const pathname = join(directory, name);
  if (existsSync(pathname)) {
    const stat = lstatSync(pathname);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error("Unsafe staging database file");
  }
  // File permissions are private; single-process local stage, no network filesystem.
  const db = new DatabaseSync(pathname);
  chmodSync(pathname, 0o600);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  return db;
}

export function openStageIdentity(directory) {
  const db = secureDb(directory, "identity.sqlite");
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner(
      id INTEGER PRIMARY KEY AUTOINCREMENT, tenantId TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL,
      shopName TEXT NOT NULL, passwordHash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS stage_session(
      sid TEXT PRIMARY KEY, value TEXT NOT NULL, expiresAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS revoked_session(sid TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS login_limit(
      bucket TEXT PRIMARY KEY, windowStart INTEGER NOT NULL, attempts INTEGER NOT NULL
    );
  `);
  const select = db.prepare("SELECT * FROM owner WHERE id=? AND active=1");
  function publicOwner(row) {
    if (!row) return null;
    return { id: row.id, tenantId: row.tenantId, username: row.username, email: row.email, shopName: row.shopName,
      role: "owner", emailVerified: true }; // Operator-provisioned fixture identity only; no actual email verification claim.
  }
  const store = new session.Store();
  store.get = (sid, cb) => { try {
    const row = db.prepare("SELECT * FROM stage_session WHERE sid=? AND expiresAt>?").get(sid, Date.now());
    cb(null, row ? JSON.parse(row.value) : null);
  } catch (e) { cb(e); } };
  store.set = (sid, value, cb = () => {}) => { try {
    const expiry = value.stageAuthenticatedAt ? value.stageAuthenticatedAt + ttl : Date.now() + ttl;
    db.prepare("DELETE FROM stage_session WHERE expiresAt<=?").run(Date.now());
    db.prepare("DELETE FROM revoked_session WHERE expiresAt<=?").run(Date.now());
    if (db.prepare("SELECT sid FROM revoked_session WHERE sid=?").get(sid)) return cb(null);
    db.prepare("INSERT INTO stage_session(sid,value,expiresAt) VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE SET value=excluded.value,expiresAt=excluded.expiresAt")
      .run(sid, JSON.stringify(value), expiry);
    cb(null);
  } catch (e) { cb(e); } };
  store.destroy = (sid, cb = () => {}) => { try {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO revoked_session(sid,expiresAt) VALUES(?,?) ON CONFLICT(sid) DO UPDATE SET expiresAt=excluded.expiresAt")
        .run(sid,Date.now()+ttl);
      db.prepare("DELETE FROM stage_session WHERE sid=?").run(sid);
      db.exec("COMMIT");
    } catch (error) {db.exec("ROLLBACK");throw error;}
    cb(null);
  } catch (e) { cb(e); } };
  store.touch = (sid, value, cb = () => {}) => { try {
    // Never extend absolute authenticated lifetime or revive removed sessions.
    db.prepare("UPDATE stage_session SET value=? WHERE sid=? AND expiresAt>?")
      .run(JSON.stringify(value), sid, Date.now()); cb(null);
  } catch (e) { cb(e); } };

  function provision({ username, email, shopName, password }) {
    if (!usernamePattern.test(username || "") || !syntheticEmail.test(email || "") ||
        typeof shopName !== "string" || shopName.length < 3 || shopName.length > 60 ||
        typeof password !== "string" || password.length < 16 || Buffer.byteLength(password) > 72 ||
        /^password/i.test(password)) throw new Error("Use synthetic .test email, valid username and unique strong 16+ character password");
    const tenantId = randomUUID();
    db.prepare("INSERT INTO owner(tenantId,username,email,shopName,passwordHash) VALUES(?,?,?,?,?)")
      .run(tenantId, username, email, shopName, bcrypt.hashSync(password, 12));
    return tenantId;
  }
  function authenticate(username, password) {
    const now = Date.now();
    // Loopback-only stage: one bounded global limiter cannot be evaded via arbitrary usernames.
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT * FROM login_limit WHERE bucket='loopback'").get();
      const attempts = row && now - row.windowStart < 5 * 60 * 1000 ? row.attempts : 0;
      if (attempts >= 12) { db.exec("COMMIT"); return null; }
      db.prepare("INSERT INTO login_limit(bucket,windowStart,attempts) VALUES('loopback',?,?) ON CONFLICT(bucket) DO UPDATE SET windowStart=excluded.windowStart,attempts=excluded.attempts")
        .run(attempts ? row.windowStart : now, attempts + 1);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    const row = usernamePattern.test(username || "") ? db.prepare("SELECT * FROM owner WHERE username=? AND active=1").get(username) : null;
    if (typeof password !== "string" || Buffer.byteLength(password) > 72 || password.length < 16) return null;
    const matches = bcrypt.compareSync(password, row?.passwordHash || dummyHash);
    return matches ? publicOwner(row) : null;
  }
  function ownerFromSession(s) {
    if (!Number.isSafeInteger(s?.stageAuthenticatedAt) || s.stageAuthenticatedAt > Date.now() ||
        Date.now() - s.stageAuthenticatedAt >= ttl || !Number.isSafeInteger(s.userId)) return null;
    return publicOwner(select.get(s.userId));
  }
  return { provision, authenticate, ownerFromSession, owners: () => db.prepare("SELECT * FROM owner WHERE active=1 ORDER BY id").all().map(publicOwner),
    store, close: () => db.close(), ttl };
}
