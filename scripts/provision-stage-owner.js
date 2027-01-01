// Invoke with strong generated fixture password supplied via stdin (not CLI argument or committed).
import { readFileSync } from "node:fs";
import { openStageIdentity, stageDirectory } from "../src/stageIdentity.js";
const [username, email, shopName] = process.argv.slice(2);
const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
const db = openStageIdentity(stageDirectory());
try {
  db.provision({ username, email, shopName, password });
  console.log("Synthetic staging owner created. No password printed.");
} finally { db.close(); }
