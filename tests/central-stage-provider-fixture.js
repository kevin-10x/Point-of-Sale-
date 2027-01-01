// Test subprocess preload only; intercepts every server fetch. No real network.
// Optional NEXUS_CENTRAL_FIXTURE_DIR points to the exact shared release candidate;
// otherwise CI runs an independent durable minimal contract mock with Nexus-only price.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const path=process.env.NEXUS_CENTRAL_FIXTURE_STATE, dbPath=process.env.NEXUS_CENTRAL_FIXTURE_DB;
const key=process.env.NEXUS_CENTRAL_ASSERTION_KEY;
const load=()=>JSON.parse(readFileSync(path,"utf8"));
const save=s=>writeFileSync(path,JSON.stringify(s));
const provider=async (url,opts)=>{
  const state=load();
  assert.equal(opts.redirect,"error");
  assert.ok(url.startsWith("https://api.paystack.co/transaction/"));
  if(url.endsWith("/initialize")){
    const body=JSON.parse(opts.body);
    assert.equal(body.amount,50000);assert.equal(body.currency,"KES");
    assert.equal(JSON.parse(body.metadata).product,"nexus-pos");assert.match(body.email,/^nexus-[a-f0-9-]+@example\.com$/);
    state.initializations++;state.orders[body.reference]={...body,id:state.initializations,status:"pending",domain:"test",
      channel:body.channels[0],customer:{email:body.email}};
    save(state);
    if(state.loseNext){state.loseNext=false;save(state);throw Error("fixture lost response")}
    return Response.json({status:true,data:{reference:body.reference,authorization_url:"https://checkout.paystack.com/fixture-"+body.reference,access_code:"fixture-access-"+body.reference}});
  }
  const order=state.orders[url.split("/").at(-1)];
  if(!order||state.verifyOffline)throw Error("fixture provider offline");
  return Response.json({status:true,data:{...order,...(state.patch||{})}});
};
let central;
if(process.env.NEXUS_CENTRAL_FIXTURE_DIR){
 const root=process.env.NEXUS_CENTRAL_FIXTURE_DIR;
 const {createHandler}=await import(pathToFileURL(join(root,"src/worker.mjs")));
 const fresh=!existsSync(dbPath),sqlite=new DatabaseSync(dbPath);sqlite.exec("PRAGMA foreign_keys=ON");
 if(fresh){sqlite.exec(readFileSync(join(root,"migrations/0001_billing.sql"),"utf8"));sqlite.exec(readFileSync(join(root,"migrations/0002_popup_access.sql"),"utf8"));}
 const {foreignReference,foreignTenant,otherActorReference,otherActorTenant}=load();
 if(fresh)sqlite.prepare(`INSERT INTO billing_intents(reference,product,account,actor,payer_email,plan,amount_minor,currency,mode,channel,idempotency_key,created_at)
 VALUES(?,'school',?,'test-foreign-owner','foreign@example.com','manual-30-day',1,'KES','test','card',?,?)`).run(foreignReference,foreignTenant,randomUUID(),Math.floor(Date.now()/1000));
 if(fresh)sqlite.prepare(`INSERT INTO billing_intents(reference,product,account,actor,payer_email,plan,amount_minor,currency,mode,channel,idempotency_key,created_at,checkout_url)
 VALUES(?,'nexus-pos',?,'test-other-actor','foreign@example.com','manual-30-day',50000,'KES','test','card',?,?,?)`).run(otherActorReference,otherActorTenant,randomUUID(),Math.floor(Date.now()/1000),"https://checkout.paystack.com/fixture-hidden-other");
 const DB={prepare(sql){return{bind(...v){const q=sqlite.prepare(sql);return{async first(column){const row=q.get(...v)??null;return column?row?.[column]??null:row},async run(){return q.run(...v)}}}}}};
 const env={DB,BILLING_MODE:"test",ALLOW_TEST_CHECKOUT:"1",ALLOW_LIVE_PAYMENTS:"0",PUBLISH_APPROVED_PRICES:"0",BILLING_TEST_PRODUCTS:"nexus-pos",
    BILLING_CALLBACK_ORIGIN:"https://billing.example.test",PAYSTACK_TEST_SECRET_KEY:"sk_test_fixtureonly",NEXUS_ASSERTION_KEY:key,ALLOW_TEST_POPUP:"1",PAYSTACK_TEST_POPUP_ENCRYPTION_KEY:process.env.NEXUS_FIXTURE_POPUP_KEY};
 const handler=createHandler({providerFetch:provider});central=req=>handler(req,env);
}else{
 const db=new DatabaseSync(dbPath);
 db.exec(`CREATE TABLE IF NOT EXISTS intents(ref TEXT PRIMARY KEY,tenant TEXT NOT NULL,actor TEXT NOT NULL,email TEXT NOT NULL,
 channel TEXT NOT NULL, idem TEXT NOT NULL,url TEXT, access_code TEXT, paid INTEGER DEFAULT 0, UNIQUE(tenant,idem));
 CREATE UNIQUE INDEX IF NOT EXISTS oneOpen ON intents(tenant) WHERE paid=0;`);
 const {otherActorReference,otherActorTenant}=load();
 db.prepare("INSERT OR IGNORE INTO intents(ref,tenant,actor,email,channel,idem,url,access_code) VALUES(?,?,?,?,?,?,?,?)")
 .run(otherActorReference,otherActorTenant,"test-other-actor","foreign@example.com","card","fixture-other-id","https://checkout.paystack.com/fixture-hidden-other","fixture-access-hidden-other");
 function view(c){
  const tenant=c.tenant;
  const open=db.prepare("SELECT * FROM intents WHERE tenant=? AND paid=0").get(tenant);
  const paid=db.prepare("SELECT * FROM intents WHERE tenant=? AND paid>0 ORDER BY paid DESC LIMIT 1").get(tenant);
  return {mode:"test",product:"nexus-pos",amountMinor:50000,currency:"KES",intervalDays:30,autoRenew:false,
   productionEntitlement:false,priceStatus:"approved-private-test-only",
   testPass:{active:Boolean(paid&&paid.paid+2592000000>Date.now()),expiresAt:paid?new Date(paid.paid+2592000000).toISOString():null},
   receipt:paid?{reference:paid.ref,amountMinor:50000,currency:"KES",channel:paid.channel,verifiedAt:new Date(paid.paid).toISOString()}:null,
   pending:open?{reference:open.ref,amountMinor:50000,currency:"KES",channel:open.channel,
      checkoutUrl:open.actor===c.sub&&open.email===c.email?open.url:null,
      accessCode:open.actor===c.sub&&open.email===c.email?open.access_code:null,
      ownerMayResume:open.actor===c.sub&&open.email===c.email,popupAvailable:!!(open.actor===c.sub&&open.email===c.email&&open.access_code),
      status:open.url?"awaiting-verification":"initialization-uncertain"}:null};
 }
 central=async req=>{
  try{
   const url=new URL(req.url),action=url.pathname.split("/").at(-1);
   assert.match(url.pathname,/^\/v1\/products\/nexus-pos\/(status|checkout|verify)$/);
   const token=req.headers.get("authorization").slice(7).split(".");
   const signature=createHmac("sha256",key).update(token[0]+"."+token[1]).digest();
   assert.equal(timingSafeEqual(signature,Buffer.from(token[2],"base64url")),true);
   assert.deepEqual(JSON.parse(Buffer.from(token[0],"base64url")),{alg:"HS256",typ:"JWT"});
   const c=JSON.parse(Buffer.from(token[1],"base64url"));
   assert.equal(c.iss,"nexus-pos");assert.equal(c.scope,"billing:admin");assert.equal(c.aud,"hauzral-central-billing-test");
   assert.match(c.tenant,/^test-nexus-[a-f0-9-]+$/);assert.match(c.sub,/^test-nexus-owner-[0-9]+-[a-f0-9-]+$/);
   assert.equal(c.email,"nexus-"+c.tenant.slice(11)+"@example.com");assert.equal(c.exp-c.iat,90);assert.ok(c.exp>Math.floor(Date.now()/1000));
   const b=await req.json(),tenant=c.tenant;
   if(action==="status"){assert.deepEqual(b,{});return Response.json(view(c))}
   if(action==="checkout"){
    assert.deepEqual(Object.keys(b).sort(),["channel","idempotencyKey"]);
    const prior=db.prepare("SELECT * FROM intents WHERE tenant=? AND idem=?").get(tenant,b.idempotencyKey);
    if(prior||view(c).pending||view(c).testPass.active)return Response.json(view(c));
    const ref="hzb-test-"+randomUUID();
    db.prepare("INSERT INTO intents(ref,tenant,actor,email,channel,idem) VALUES(?,?,?,?,?,?)").run(ref,tenant,c.sub,c.email,b.channel,b.idempotencyKey);
    const p=await provider("https://api.paystack.co/transaction/initialize",{redirect:"error",body:JSON.stringify({amount:50000,currency:"KES",email:c.email,reference:ref,channels:[b.channel],metadata:JSON.stringify({product:"nexus-pos"})})});
    const v=await p.json();db.prepare("UPDATE intents SET url=?,access_code=? WHERE ref=?").run(v.data.authorization_url,v.data.access_code,ref);
    return Response.json(view(c));
   }
   assert.deepEqual(Object.keys(b),["reference"]);
   const row=db.prepare("SELECT * FROM intents WHERE tenant=? AND ref=?").get(tenant,b.reference);
   if(!row)return Response.json({error:"Payment not found"},{status:404});
   if(row.paid)return Response.json({...view(c),verification:"confirmed"});
   const p=await provider("https://api.paystack.co/transaction/verify/"+row.ref,{redirect:"error"}),d=(await p.json()).data;
   if(d.status!=="success")return Response.json({...view(c),verification:"pending"});
   if(d.amount!==50000||d.currency!=="KES"||d.domain!=="test"||d.reference!==row.ref||d.customer.email!==row.email||d.channel!==row.channel)return Response.json({error:"Mismatch"},{status:409});
   db.prepare("UPDATE intents SET paid=?,url=NULL,access_code=NULL WHERE ref=? AND paid=0").run(Date.now(),row.ref);
   return Response.json({...view(c),verification:"confirmed"});
  }catch{return Response.json({error:"Fixture unavailable"},{status:502})}
 };
}
globalThis.fetch=async(url,opts)=>{
 const state=load();
 if(!String(url).startsWith("https://billing.example.test/v1/products/nexus-pos/"))throw Error("Fixture blocks all other network");
 if(state.centralOffline)throw Error("Synthetic central outage");
 if(state.badResponse)return Response.json(state.badResponse);
 state.calls=(state.calls||0)+1;save(state);
 assert.equal(opts.redirect,"error");
 return central(new Request(url,{method:opts.method,headers:opts.headers,body:opts.body}));
};
