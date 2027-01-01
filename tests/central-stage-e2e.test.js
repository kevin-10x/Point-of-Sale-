import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes,randomUUID } from "node:crypto";
import { openStageIdentity } from "../src/stageIdentity.js";
import { createCentralNexusBilling } from "../src/centralNexusBilling.js";
const key=randomBytes(32).toString("base64url");
test("central adapter rejects unsafe configuration and non-test/mismatched response",async()=>{
  const opts={origin:"https://billing.example.test",assertionKey:key};
  for(const bad of [{origin:"http://billing.example.test"},{origin:"https://billing.example.test/path"},{assertionKey:"short"},
      {assertionKey:"sk_live_"+key}])assert.throws(()=>createCentralNexusBilling({...opts,...bad}));
  const owner={id:1,tenantId:randomUUID(),role:"owner",emailVerified:true,email:"fixture@example.test"};
  const valid={mode:"test",product:"nexus-pos",priceStatus:"approved-private-test-only",amountMinor:50000,currency:"KES",
    intervalDays:30,autoRenew:false,productionEntitlement:false,testPass:{active:false,expiresAt:null},receipt:null,pending:null};
  for(const bad of [{mode:"live"},{amountMinor:1},{product:"school"},{productionEntitlement:true},{autoRenew:true},
    {testPass:{active:true,expiresAt:null}}, {pending:{reference:"hzb-test-"+randomUUID(),amountMinor:50000,currency:"KES",channel:"card",
      status:"awaiting-verification",checkoutUrl:"https://checkout.paystack.com.evil.example.test/test"}}]) {
    const adapter=createCentralNexusBilling({...opts,fetchImpl:async()=>Response.json({...valid,...bad})});
    await assert.rejects(()=>adapter.status(owner),/Central test billing unavailable/);
  }
  const adapter=createCentralNexusBilling({...opts,fetchImpl:async()=>{throw Error("must not be called")}});
  for(const bad of [{role:"cashier"},{email:"person@actual.invalid"},{emailVerified:false},{tenantId:"claimed"}])await assert.rejects(()=>adapter.status({...owner,...bad}),/owner-required/);
});
test("actual Nexus HTTP stage routes against central test billing ("+(process.env.NEXUS_CENTRAL_FIXTURE_DIR?"exact Worker/D1 fixture":"durable CI contract fixture")+")",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"nexus-central-e2e-")),statePath=join(dir,"state.json"),dbPath=join(dir,"central.sqlite");
 const identity=openStageIdentity(dir), passA=randomBytes(20).toString("hex"),passB=randomBytes(20).toString("hex"),passC=randomBytes(20).toString("hex");
 const uuidA=identity.provision({username:"owner_alpha",email:"alpha@example.test",shopName:"Alpha Synthetic",password:passA});
 identity.provision({username:"owner_beta",email:"beta@example.test",shopName:"Beta Synthetic",password:passB});
 const uuidC=identity.provision({username:"owner_charlie",email:"charlie@example.test",shopName:"Charlie Synthetic",password:passC});identity.close();
 const foreignReference="hzb-test-"+randomUUID(),otherActorReference="hzb-test-"+randomUUID();
 writeFileSync(statePath,JSON.stringify({calls:0,initializations:0,orders:{},foreignReference,foreignTenant:"test-nexus-"+uuidA,otherActorReference,otherActorTenant:"test-nexus-"+uuidC}),{mode:0o600});
 const state=()=>JSON.parse(readFileSync(statePath,"utf8"));const change=fn=>writeFileSync(statePath,JSON.stringify(fn(state())));
 const socket=net.createServer();await new Promise(r=>socket.listen(0,"127.0.0.1",r));const port=socket.address().port;
 await new Promise(r=>socket.close(r));const origin="http://127.0.0.1:"+port;
 let child;
 const env={...process.env,PORT:String(port),NEXUS_SAAS_STAGE:"1",NEXUS_STAGE_DIR:dir,SECRET_KEY:randomBytes(32).toString("hex"),
   NEXUS_BILLING_BACKEND:"central-test",NEXUS_PAYSTACK_TEST_ENABLED:"0",NEXUS_CENTRAL_TEST_ENABLED:"1",NEXUS_CENTRAL_BILLING_ORIGIN:"https://billing.example.test",
   NEXUS_CENTRAL_ASSERTION_KEY:key,NEXUS_CENTRAL_POPUP_ENABLED:"1",NEXUS_FIXTURE_POPUP_KEY:randomBytes(32).toString("base64url"),NEXUS_CENTRAL_FIXTURE_STATE:statePath,NEXUS_CENTRAL_FIXTURE_DB:dbPath};
 async function stop(){if(child&&child.exitCode===null&&child.signalCode===null){const c=child;await new Promise(r=>{c.once("exit",r);c.kill()})}}
 async function start(overrides={}){
  child=spawn(process.execPath,["--import","./tests/central-stage-provider-fixture.js","server.js"],{env:{...env,...overrides},stdio:"pipe"});
  let err="";child.stderr.on("data",c=>err+=c.toString());
  const ok=await new Promise(r=>{child.stdout.on("data",v=>{if(v.toString().includes("Nexus POS running"))r(true)});child.once("exit",()=>r(false));setTimeout(()=>r(false),15000).unref()});
  assert.equal(ok,true,err);
 }
 t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true})});
 function client(){
  let cookie="";
  return {async req(path,body,headers={}){
   const res=await fetch(origin+path,{redirect:"manual",method:body?"POST":"GET",headers:{...(cookie?{cookie}:{}),...(body?{"Content-Type":"application/x-www-form-urlencoded",origin}:{}),...headers},
    ...(body?{body:new URLSearchParams(body)}:{})});
   const c=res.headers.get("set-cookie");if(c)cookie=c.split(";")[0];return res;
  }};
 }
 const csrf=p=>p.match(/name="csrf_token"\s+value="([^"]+)"/)?.[1];
 const requestKey=(p,channel)=>{const match=p.match(new RegExp('name="channel" value="'+channel+'"[^>]*>\\s*<input[^>]*name="requestKey" value="([^"]*)"'));return match?.[1]};
 async function login(c,username,password){const p=await(await c.req("/login")).text();assert.equal((await c.req("/login",{csrf_token:csrf(p),username,password})).status,302)}
 const a=client(),b=client(),c=client(),anonymous=client();
 await start({NEXUS_CENTRAL_TEST_ENABLED:"0"});await login(a,"owner_alpha",passA);
 const off=await(await a.req("/billing/")).text();assert.match(off,/KSh 500 \/ 30 days/);assert.match(off,/Central checkout is disabled/);assert.doesNotMatch(off,/1,500|3,000/);
 assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:csrf(off),requestKey:randomUUID(),channel:"card"})).status,503);
 assert.equal(state().calls,0);
 await stop();await start();await login(b,"owner_beta",passB);
 assert.equal((await anonymous.req("/billing/")).headers.get("location"),"/login");
 assert.equal((await fetch(origin+"/billing/paystack/webhook",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).status,503);
 const ap=await(await a.req("/billing/")).text();assert.match(ap,/Test access: <strong>Not activated/);
 assert.doesNotMatch(ap,new RegExp(key)); assert.doesNotMatch(ap,/@example\.com/);
 const ak=requestKey(ap,"mobile_money"),token=csrf(ap);assert.ok(ak&&token);
 for(const payload of [{tenantId:"forged"},{amount:"1"},{email:"other@example.com"},{product:"school"}]){
   assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:token,requestKey:ak,channel:"mobile_money",...payload})).status,400);
 }
 assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:token,requestKey:randomUUID(),channel:"mobile_money"})).status,409);
 assert.equal((await a.req("/billing/paystack/initialize",{csrf_token:token,requestKey:ak,channel:"mobile_money"},{origin:"https://evil.example.test"})).status,403);
 assert.equal(state().initializations,0);
 const first=await a.req("/billing/paystack/initialize",{csrf_token:token,requestKey:ak,channel:"mobile_money"});assert.equal(first.status,303);assert.equal(first.headers.get("location"),"/billing/");
 const ref=Object.keys(state().orders)[0];assert.ok(ref);assert.equal(state().orders[ref].amount,50000);
 const repeat=await a.req("/billing/paystack/initialize",{csrf_token:token,requestKey:ak,channel:"mobile_money"});assert.equal(repeat.headers.get("location"),first.headers.get("location"));
 assert.equal(state().initializations,1);
 const pendingResponse=await a.req("/billing/");
 const pending=await pendingResponse.text();assert.match(pending,new RegExp(ref));assert.match(pending,/Pending – not activated/);
 assert.match(pending,/Open secure Paystack test popup/);assert.match(pending,/same checkout on Paystack/i);
 assert.doesNotMatch(pending,new RegExp("fixture-access-"+ref));assert.doesNotMatch(pending,/https:\/\/checkout\.paystack\.com\/fixture/);
 assert.match(pendingResponse.headers.get("content-security-policy"),/https:\/\/js\.paystack\.co\/v2\/inline\.js/);
 const pop=await a.req("/billing/paystack/popup",{csrf_token:token,reference:ref});assert.equal(pop.status,200);
 assert.deepEqual(await pop.json(),{mode:"test",productionEntitlement:false,reference:ref,accessCode:"fixture-access-"+ref});
 assert.equal(pop.headers.get("cache-control"),"no-store");
 assert.equal((await a.req("/billing/paystack/popup",{csrf_token:token,reference:ref,accessCode:"forged"})).status,400);
 assert.equal((await a.req("/billing/paystack/popup",{reference:ref})).status,403);
 const fallback=await a.req("/billing/paystack/resume",{csrf_token:token,reference:ref});
 assert.match(fallback.headers.get("location"),/^https:\/\/checkout\.paystack\.com\/fixture-/);
 assert.equal(state().initializations,1);
 await login(c,"owner_charlie",passC);
 const cp=await(await c.req("/billing/")).text();assert.match(cp,new RegExp(otherActorReference));assert.doesNotMatch(cp,/Open secure Paystack test popup/);
 assert.doesNotMatch(cp,/fixture-hidden-other|fixture-access-hidden-other/);
 assert.equal((await c.req("/billing/paystack/popup",{csrf_token:csrf(cp),reference:otherActorReference})).status,404);
 assert.equal((await c.req("/billing/paystack/resume",{csrf_token:csrf(cp),reference:otherActorReference})).status,404);
 const bp=await(await b.req("/billing/")).text();assert.doesNotMatch(bp,new RegExp(ref));
 assert.equal((await b.req("/billing/paystack/verify",{csrf_token:csrf(bp),reference:ref})).status,404);
 assert.equal((await b.req("/billing/paystack/popup",{csrf_token:csrf(bp),reference:ref})).status,404);
 assert.equal((await b.req("/billing/paystack/resume",{csrf_token:csrf(bp),reference:ref})).status,404);
 assert.equal((await a.req("/billing/paystack/verify",{csrf_token:token,reference:foreignReference})).status,404);
 assert.equal((await a.req("/billing/paystack/callback?reference="+ref)).status,503);
 await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});assert.match(await(await a.req("/billing/")).text(),/Not activated/);
 change(s=>({...s,centralOffline:true}));
 const offline=await(await a.req("/billing/")).text();assert.match(offline,/Central status unavailable/);assert.match(offline,new RegExp(ref));assert.match(offline,/Unconfirmed/);
 change(s=>({...s,centralOffline:false,orders:{...s.orders,[ref]:{...s.orders[ref],status:"success"}},patch:{amount:1}}));
 await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});assert.match(await(await a.req("/billing/")).text(),/Not activated/);
 change(s=>({...s,patch:{}}));
 await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});
 const verified=await(await a.req("/billing/")).text();assert.match(verified,/Verified until/);assert.match(verified,/Verified test receipt/);assert.doesNotMatch(verified,/Open secure Paystack test popup/);
 assert.equal((await a.req("/billing/paystack/popup",{csrf_token:token,reference:ref})).status,404);assert.match(verified,/EAT/);
 const until=verified.match(/Verified until ([^<]+)/)?.[1];assert.ok(until);
 await a.req("/billing/paystack/verify",{csrf_token:token,reference:ref});
 assert.match(await(await a.req("/billing/")).text(),new RegExp(until.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")));
 assert.equal(state().initializations,1);
 // Another tenant gets one test intent even when the provider response is lost. Restart both central
 // fixture and Nexus session store; canonical central pending survives without a second initialize.
 change(s=>({...s,loseNext:true}));
 const bk=requestKey(bp,"card");await b.req("/billing/paystack/initialize",{csrf_token:csrf(bp),channel:"card",requestKey:bk});
 const bRef=Object.keys(state().orders).find(x=>x!==ref);assert.ok(bRef);
 await stop();await start();
 const recovered=await(await b.req("/billing/")).text();
 assert.match(recovered,new RegExp(bRef));assert.match(recovered,/initialization uncertain/i);
 await b.req("/billing/paystack/initialize",{csrf_token:csrf(bp),channel:"card",requestKey:bk});assert.equal(state().initializations,2);
 assert.match(await(await b.req("/billing/")).text(),/Not activated/);
 assert.ok(!existsSync(join(dir,"billing.sqlite")),"isolated local ledger must not be used in central stage");
});
