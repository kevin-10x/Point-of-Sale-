import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {randomBytes} from "node:crypto";
import net from "node:net";
import {db} from "../src/store.js";
import {darajaClient} from "../src/mpesa.js";
import {initiateSalePayment,initiateSubscriptionPayment,finalizePayment,processStkCallback,queryPaymentStatus} from "../src/paymentHandlers.js";
import {createSaleFromCart} from "../src/utils.js";

test("all legacy provider/settlement methods reject before network or local mutation",async()=>{
 const owner=db.users.find(u=>u.username==="kipkoech"),product=db.products.find(p=>p.shop_id===owner.shop_id);
 const before={sales:db.sales.all().length,payments:db.mpesaPayments.all().length,stock:product.stock_quantity,plan:db.shops.get(owner.shop_id).subscription_status};
 assert.equal(darajaClient.isConfigured(),false);
 for(const request of [()=>darajaClient.getAccessToken(),()=>darajaClient.stkPush({}),()=>darajaClient.stkQuery("fixture"),
   ()=>initiateSalePayment({shopId:owner.shop_id}),()=>initiateSubscriptionPayment({shopId:owner.shop_id}),()=>queryPaymentStatus({status:"pending"})]){
  await assert.rejects(request,/disabled|unavailable/i);
 }
 for(const request of [()=>finalizePayment({status:"pending",payment_type:"sale"}),()=>processStkCallback({Body:{stkCallback:{ResultCode:0}}})]){
  assert.throws(request,/unavailable/i);
 }
 for(const paymentMethod of ["mpesa","card","split","unexpected",undefined])assert.throws(()=>createSaleFromCart({
   cartItems:[{product_id:product.id,quantity:1}],shopId:owner.shop_id,cashierId:owner.id,paymentMethod
 }),/unavailable/i);
 assert.throws(()=>createSaleFromCart({cartItems:[{product_id:product.id,quantity:1}],shopId:owner.shop_id,cashierId:owner.id,
   paymentMethod:"cash",mpesaReceiptNumber:"fixture-fake-receipt"}),/unavailable/i);
 assert.deepEqual({sales:db.sales.all().length,payments:db.mpesaPayments.all().length,stock:product.stock_quantity,plan:db.shops.get(owner.shop_id).subscription_status},before);
});

test("actual demo POS: KSh70 stale attempt unverified, all electronic sale/quote routes closed, cart preserved and demo cash receipt labeled",async t=>{
 const sock=net.createServer();await new Promise(r=>sock.listen(0,"127.0.0.1",r));const port=sock.address().port;await new Promise(r=>sock.close(r));
 const origin="http://127.0.0.1:"+port, adminPassword=randomBytes(20).toString("hex");
 const child=spawn(process.execPath,["--import","./tests/legacy-pos-payment-fixture.js","server.js"],{env:{
  ...process.env,PORT:String(port),NEXUS_SAAS_STAGE:"0",SECRET_KEY:randomBytes(32).toString("hex"),
  MPESA_ENABLED:"true",MPESA_ENVIRONMENT:"production",MPESA_CONSUMER_KEY:"fixture-not-real",MPESA_CONSUMER_SECRET:"fixture-not-real",
  MPESA_PASSKEY:"fixture-not-real",MPESA_SHORTCODE:"fixture",SUPER_ADMIN_USERNAME:"fixtureadmin",SUPER_ADMIN_PASSWORD:adminPassword
 },stdio:"pipe"});t.after(()=>child.kill());
 const started=await new Promise(r=>{child.stdout.on("data",c=>{if(c.toString().includes("Nexus POS running"))r(true)});child.once("exit",()=>r(false));setTimeout(()=>r(false),15000).unref()});
 assert.equal(started,true);
 function client(){let cookie="";return async(path,body,headers={})=>{
  const x=await fetch(origin+path,{redirect:"manual",method:body?"POST":"GET",headers:{...(cookie?{cookie}:{}),
   ...(body?{"Content-Type":"application/x-www-form-urlencoded",origin}:{}),...headers},...(body?{body:new URLSearchParams(body)}:{})});
  const c=x.headers.get("set-cookie");if(c)cookie=c.split(";")[0];return x;
 };}
 const csrf=html=>html.match(/name="csrf_token"\s+value="([^"]+)"/)?.[1];
 async function login(c,username,password){const page=await(await c("/login")).text(),r=await c("/login",{csrf_token:csrf(page),username,password});assert.equal(r.status,302);}
 const owner=client(),admin=client(),other=client();await login(owner,"kipkoech","password123");
 const salePage=await(await owner("/sales/")).text(),token=csrf(salePage);assert.ok(token);
 assert.match(salePage,/M-Pesa unavailable/);assert.match(salePage,/Card unavailable/);assert.match(salePage,/Record demo sale/);assert.match(salePage,/Demo records only/);
 assert.doesNotMatch(salePage,/name="mpesa_phone"|Simulated mode active|STK prompt will be sent/);
 const [bread]=await(await owner("/sales/search?q=1002")).json();assert.equal(bread.price,70);
 const added=await owner("/sales/cart/add",{csrf_token:token,product_id:String(bread.id),quantity:"1"});assert.equal(added.status,200);
 for(const body of [{payment_method:"mpesa",mpesa_phone:"fixture-phone-not-real"},{payment_method:"split",split_mpesa:"70"},
  {payment_method:"card"},{payment_method:"cash",mpesa_receipt_number:"fake-proof"},{payment_method:"invalid"}]){
  const denied=await owner("/sales/checkout",{csrf_token:token,...body});assert.equal(denied.status,303);assert.equal(denied.headers.get("location"),"/sales/");
  const cart=await(await owner("/sales/cart")).json();assert.equal(cart.count,1);
  const [same]=await(await owner("/sales/search?q=1002")).json();assert.equal(same.stock,bread.stock);
 }
 const stale=await(await owner("/sales/mpesa/3")).text();assert.match(stale,/M-Pesa payment unverified/);assert.match(stale,/KSh 70/);
 assert.doesNotMatch(stale,/M-Pesa prompt sent|Waiting for payment confirmation|fixture-phone-never-render|pollMpesaPayment/);
 const status=await owner("/api/mpesa/status/3");assert.equal(status.status,503);assert.equal((await status.json()).paymentConfirmed,false);
 const callback=await fetch(origin+"/api/mpesa/callback",{method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({Body:{stkCallback:{CheckoutRequestID:"fixture-checkout-3",ResultCode:0}}})});assert.equal(callback.status,503);
 const [still]=await(await owner("/sales/search?q=1002")).json();assert.equal(still.stock,bread.stock);
 const sub=await(await owner("/billing/")).text();assert.match(sub,/No money is accepted/);assert.match(sub,/Demo status: Trial/);assert.match(sub,/Unverified legacy demo entry/);
 assert.doesNotMatch(sub,/Plan upgrades simulate|fixture-fake-receipt|Switch with M-Pesa/);
 const oldSub=await(await owner("/billing/pending/4")).text();assert.match(oldSub,/Legacy subscription payment unverified/);assert.doesNotMatch(oldSub,/fixture-phone-never-render|pollMpesaPayment|Enter your M-Pesa PIN/);
 assert.equal((await owner("/billing/subscribe",{csrf_token:token,plan:"premium",phone:"fixture-only"})).status,503);
 await login(admin,"fixtureadmin",adminPassword);const adminPage=await(await admin("/admin/shops")).text();
 assert.match(adminPage,/Demo plan activation unavailable/);
 assert.equal((await admin("/admin/shops/1/subscription",{csrf_token:csrf(adminPage),subscription_plan:"premium",subscription_status:"active"})).status,503);
 const unchanged=await(await owner("/billing/")).text();assert.match(unchanged,/Demo status: Trial/);assert.doesNotMatch(unchanged,/Premium/);
 const registration=await(await other("/register")).text();await other("/register",{csrf_token:csrf(registration),shop_name:"Synthetic other shop",
  username:"other_fixture",email:"owner@example.test",password:"test-fixture-password"});
 await login(other,"other_fixture","test-fixture-password");
 assert.equal((await other("/sales/mpesa/3")).status,404);assert.equal((await other("/api/mpesa/status/3")).status,404);
 // Prevent quotation conversion as a backdoor that formerly booked M-Pesa without a provider result.
 const quote=await owner("/quotations/create",{csrf_token:token,product_id:String(bread.id),quantity:"1"});assert.equal(quote.status,302);
 const quotePath=quote.headers.get("location");assert.match(quotePath,/^\/quotations\/\d+$/);
 for(const method of ["mpesa","card","split"]){
  const denied=await owner(quotePath+"/convert",{csrf_token:token,payment_method:method});
  assert.equal(denied.status,303);assert.equal(denied.headers.get("location"),quotePath);
 }
 assert.equal((await(await owner("/sales/search?q=1002")).json())[0].stock,bread.stock);
 const cash=await owner("/sales/checkout",{csrf_token:token,payment_method:"cash",amount_tendered:"70"});
 assert.match(cash.headers.get("location"),/^\/sales\/receipt\/\d+$/);
 const receipt=await(await owner(cash.headers.get("location"))).text();assert.match(receipt,/DEMO RECEIPT · NOT PROOF OF PAYMENT/);assert.match(receipt,/SYNTHETIC CASH/);
 assert.equal((await(await owner("/sales/search?q=1002")).json())[0].stock,bread.stock-1);
});
