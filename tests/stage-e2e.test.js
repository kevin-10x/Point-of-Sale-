import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import http from "node:http";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { openStageIdentity } from "../src/stageIdentity.js";

const fakeKey = "sk_test_" + "x".repeat(32);
test("private existing app staging: persistent owner/session, tenant isolation, idempotent checkout, webhook and failure recovery", async t => {
  const dir = mkdtempSync(join(tmpdir(), "nexus-real-stage-"));
  const providerPath = join(dir, "provider.json");
  writeFileSync(providerPath, JSON.stringify({ initializations: 0, orders: {} }), { mode: 0o600 });
  const provider = () => JSON.parse(readFileSync(providerPath, "utf8"));
  const changeProvider = fn => writeFileSync(providerPath, JSON.stringify(fn(provider())));
  const identities = openStageIdentity(dir);
  const passA = "fixture-" + randomBytes(20).toString("hex");
  const passB = "fixture-" + randomBytes(20).toString("hex");
  identities.provision({ username: "owner_alpha", email: "alpha@example.test", shopName: "Alpha Synthetic", password: passA });
  identities.provision({ username: "owner_beta", email: "beta@example.test", shopName: "Beta Synthetic", password: passB });
  identities.close();
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0,"127.0.0.1",resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  const env = { ...process.env, PORT:String(port), NEXUS_SAAS_STAGE:"1", NEXUS_STAGE_DIR:dir, NEXUS_BILLING_BACKEND:"isolated-test",
    SECRET_KEY:randomBytes(32).toString("hex"), MPESA_ENABLED:"true", NEXUS_PAYSTACK_TEST_ENABLED:"1",
    PAYSTACK_SECRET_KEY:fakeKey, PAYSTACK_CALLBACK_URL:"https://stage.example.test/billing/paystack/callback", NEXUS_FIXTURE_PATH:providerPath };
  let child;
  async function stop() { if (child && child.exitCode === null && child.signalCode === null) { const c=child; await new Promise(resolve=>{c.once("exit",resolve);c.kill();}); } }
  async function start(override = {}, expectSuccess = true) {
    child = spawn(process.execPath, ["--import","./tests/stage-provider-fixture.js","server.js"], { env:{...env,...override}, stdio:"pipe" });
    let stderr="";
    child.stderr.on("data",chunk=>{stderr += chunk.toString();});
    const success=await new Promise(resolve=>{
      child.stdout.on("data",c=>{if(c.toString().includes("Nexus POS running"))resolve(true);});
      child.once("exit",()=>resolve(false));
      const timer=setTimeout(()=>resolve(false),15000);timer.unref();
    });
    assert.equal(success,expectSuccess,stderr);
  }
  t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true});});
  await start({PAYSTACK_SECRET_KEY:"sk_live_"+"x".repeat(32)}, false);
  await start({NEXUS_PAYSTACK_TEST_ENABLED:"0"});
  function client() {
    let cookie="";
    return { get cookie(){return cookie;}, set cookie(v){cookie=v;},
      async req(path, body, options={}) {
        const res = await fetch(origin+path,{ method: options.method || (body?"POST":"GET"),redirect:"manual",
          headers:{...(cookie?{cookie}:{}),...(body?{"Content-Type":"application/x-www-form-urlencoded"}:{}),...options.headers},
          ...(body?{body:new URLSearchParams(body)}:{}) });
        const v=res.headers.get("set-cookie"); if(v) cookie=v.split(";")[0];
        return res;
      } };
  }
  const csrf = html=>html.match(/name="csrf_token"\s+value="([^"]+)"/)?.[1];
  const requestKey=html=>html.match(/name="requestKey"\s+value="([^"]+)"/)?.[1];
  async function login(c,user,password) {
    const token=csrf(await (await c.req("/login")).text());
    const old=c.cookie;
    const r=await c.req("/login",{csrf_token:token,username:user,password},{headers:{origin}});
    assert.equal(r.status,302);
    assert.notEqual(c.cookie,old,"login rotates session cookie");
  }
  const a=client();
  assert.equal((await a.req("/register")).status,403);
  const loginPage=await (await a.req("/login")).text();
  assert.doesNotMatch(loginPage,/password123|admin123/);
  const bad=await a.req("/login",{csrf_token:csrf(loginPage),username:"admin",password:"admin123"});
  assert.equal(bad.status,401);
  await login(a,"owner_alpha",passA);
  const noKeyPage=await (await a.req("/billing/")).text();
  assert.match(noKeyPage,/Checkout is disabled/);
  assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:csrf(noKeyPage),plan:"starter",requestKey:requestKey(noKeyPage)})).status,503);
  assert.equal(provider().initializations,0);
  await stop();
  await start();
  const b=client();
  await login(b,"owner_beta",passB);
  const aInventory=await (await a.req("/inventory/")).text();
  assert.match(aInventory,/Alpha Synthetic sample inventory item/);
  assert.doesNotMatch(aInventory,/Beta Synthetic sample inventory item/);
  const bInventory=await (await b.req("/inventory/")).text();
  assert.match(bInventory,/Beta Synthetic sample inventory item/);
  assert.doesNotMatch(bInventory,/Alpha Synthetic sample inventory item/);
  assert.equal((await a.req("/admin/shops")).status,403);
  assert.equal((await a.req("/sales/checkout",{csrf_token:csrf(aInventory)||"invalid"})).status,403);
  assert.equal((await a.req("/api/mpesa/callback",{fake:"test"})).status,403);
  const billResponse=await a.req("/billing/");
  assert.equal(billResponse.headers.get("referrer-policy"),"same-origin");
  const page=await billResponse.text();
  assert.match(page,/Test access: <strong>Not activated/);
  assert.match(page,/KSh 500 \/ 30 days/);
  const token=csrf(page), key=requestKey(page);
  assert.ok(token && key);
  assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:token,plan:"starter",requestKey:key,amount:"1"})).status,400);
  assert.equal((await a.req("/billing/paystack/initialize",{plan:"starter",requestKey:key})).status,403);
  assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:token,plan:"starter",requestKey:key},{headers:{origin:"https://evil.example.test"}})).status,403);
  const first=await a.req("/billing/paystack/initialize",{csrf_token:token,plan:"starter",requestKey:key});
  assert.equal(first.status,303);assert.match(first.headers.get("location"),/^https:\/\/checkout\.paystack\.com\//);
  const ref=Object.keys(provider().orders)[0];
  assert.ok(ref); assert.equal(provider().orders[ref].amount,50000); assert.equal(provider().orders[ref].currency,"KES");
  const repeat=await a.req("/billing/paystack/initialize",{csrf_token:token,plan:"starter",requestKey:key});
  assert.equal(repeat.headers.get("location"),first.headers.get("location"));
  const freshPage=await (await a.req("/billing/")).text();
  assert.match(freshPage,/Pending – not activated/);
  const fresh=await a.req("/billing/paystack/initialize",{csrf_token:csrf(freshPage),plan:"starter",requestKey:requestKey(freshPage)});
  assert.equal(fresh.headers.get("location"),first.headers.get("location"));
  assert.equal(provider().initializations,1);
  const betaPage=await(await b.req("/billing/")).text();
  assert.doesNotMatch(betaPage,new RegExp(ref));
  assert.equal((await b.req("/billing/paystack/verify",{csrf_token:csrf(betaPage),reference:ref})).status,404);
  assert.equal((await b.req("/billing/paystack/callback?reference="+ref)).status,404);
  // A valid callback and a non-success provider verification must leave access inactive.
  assert.equal((await a.req("/billing/paystack/callback?reference="+ref)).status,303);
  await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});
  assert.match(await(await a.req("/billing/")).text(),/Test access: <strong>Not activated/);
  changeProvider(s=>({...s,orders:{...s.orders,[ref]:{...s.orders[ref],status:"success"}},patch:{amount:1}}));
  await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});
  assert.match(await(await a.req("/billing/")).text(),/Test access: <strong>Not activated/);
  changeProvider(s=>({...s,patch:{}}));
  const raw=JSON.stringify({event:"charge.success",data:{reference:ref}});
  const signature=createHmac("sha512",fakeKey).update(raw).digest("hex");
  const webhook=signature=>fetch(origin+"/billing/paystack/webhook",{method:"POST",headers:{"Content-Type":"application/json","X-Paystack-Signature":signature},body:raw});
  assert.equal((await webhook("a".repeat(128))).status,403);
  assert.equal((await webhook(signature)).status,200);
  const verified=await(await a.req("/billing/")).text();
  assert.match(verified,/Test access: <strong>Verified until/);
  assert.match(verified,/Verified \(test\)/);
  const db=new DatabaseSync(join(dir,"billing.sqlite"));
  const expiration=db.prepare("SELECT expiresAt FROM test_access").get().expiresAt;
  db.close();
  assert.equal((await webhook(signature)).status,200);
  await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});
  const db2=new DatabaseSync(join(dir,"billing.sqlite"));
  assert.equal(db2.prepare("SELECT expiresAt FROM test_access").get().expiresAt,expiration);
  assert.equal(db2.prepare("SELECT COUNT(*) AS n FROM test_access").get().n,1);
  db2.close();
  const oldReq=await a.req("/billing/paystack/initialize",{csrf_token:token,plan:"starter",requestKey:key});
  assert.equal(oldReq.headers.get("location"),"/billing/");
  assert.equal(provider().initializations,1);
  // Simulate provider accepts intent but response is lost to poor connectivity; pending ref survives restart.
  changeProvider(s=>({...s,initFailure:true}));
  const lost=await b.req("/billing/paystack/initialize",{csrf_token:csrf(betaPage),plan:"starter",requestKey:requestKey(betaPage)});
  assert.equal(lost.headers.get("location"),"/billing/");
  const bRef=Object.keys(provider().orders).find(r=>r!==ref);
  assert.ok(bRef);
  await stop(); await start();
  const lostPage=await(await b.req("/billing/")).text();
  assert.match(lostPage,new RegExp(bRef)); assert.match(lostPage,/Not activated/);
  await b.req("/billing/paystack/initialize",{csrf_token:csrf(lostPage),plan:"starter",requestKey:requestKey(lostPage)});
  assert.equal(provider().initializations,2);
  changeProvider(s=>({...s,initFailure:false,verifyFailure:true}));
  await b.req("/billing/paystack/verify",{csrf_token:csrf(lostPage),reference:bRef});
  assert.match(await(await b.req("/billing/")).text(),/Not activated/);
  // Valid cookie persists over restart; tampered cookie and expired session are rejected.
  const afterRestart=await(await a.req("/billing/")).text();
  assert.match(afterRestart,/Verified until/);
  const forged=client(); forged.cookie=a.cookie.slice(0,-2)+"xx";
  assert.equal((await forged.req("/billing/")).headers.get("location"),"/login");
  const adb=new DatabaseSync(join(dir,"identity.sqlite"));
  adb.prepare("UPDATE stage_session SET expiresAt=0").run(); adb.close();
  assert.equal((await a.req("/billing/")).headers.get("location"),"/login");
  assert.equal((await b.req("/billing/")).headers.get("location"),"/login");
  const forgedHostStatus = await new Promise((resolve,reject)=>{
    http.get(origin+"/health",{headers:{Host:"malicious.example.test"}},r=>{r.resume();resolve(r.statusCode);}).on("error",reject);
  });
  assert.equal(forgedHostStatus,403);
  await login(a,"owner_alpha",passA);
  const logoutPage=await(await a.req("/billing/")).text();
  const oldCookie=a.cookie;
  assert.equal((await a.req("/logout",{csrf_token:csrf(logoutPage)})).status,302);
  a.cookie=oldCookie;
  assert.equal((await a.req("/billing/")).headers.get("location"),"/login");

});

test("persistent session revocation cannot be undone by a stale request save", async t => {
  const dir = mkdtempSync(join(tmpdir(),"nexus-revocation-"));
  const db = openStageIdentity(dir);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const save = (sid,data)=>new Promise((resolve,reject)=>db.store.set(sid,data,e=>e?reject(e):resolve()));
  const destroy = sid=>new Promise((resolve,reject)=>db.store.destroy(sid,e=>e?reject(e):resolve()));
  const get = sid=>new Promise((resolve,reject)=>db.store.get(sid,(e,v)=>e?reject(e):resolve(v)));
  const data={userId:1,stageAuthenticatedAt:Date.now()};
  await save("session-fixture",data);assert.ok(await get("session-fixture"));
  await destroy("session-fixture");await save("session-fixture",data);
  assert.equal(await get("session-fixture"),null);
});
