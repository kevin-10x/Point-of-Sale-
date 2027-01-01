// Generic shared helper, no network, SDK only a synthetic class.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openExistingPopup,redirectExistingIntent } from "../public/js/popup-client.mjs";
const ref="hzb-test-"+randomUUID(),code="fixture-access-"+randomUUID();
const pending={reference:ref,accessCode:code,ownerMayResume:true,popupAvailable:true,status:"awaiting-verification",
  checkoutUrl:"https://checkout.paystack.com/synthetic-existing"};
test("official one-argument resume opens exact saved code; forged SDK success is never trusted",async()=>{
 let loads=0,calls=[],verified=0;const hints=[];
 class FakePopup{resumeTransaction(...args){calls.push(args);return Promise.resolve({status:"success",reference:"forged-unrelated"})}}
 const opened=await openExistingPopup(pending,{loadSdk:async()=>{loads++;return FakePopup},onHint:h=>hints.push(h.kind),
   verifyReference:async()=>{verified++}});
 assert.equal(opened.opened,true);assert.equal(opened.reference,ref);assert.equal(loads,1);
 assert.deepEqual(calls,[[code]]);assert.equal(verified,0);assert.deepEqual(hints,["opened-check-status"]);
});
test("invalid or non-owner resume cannot load SDK, and provider failure only permits explicit same-intent fallback",async()=>{
 let loads=0,navigations=0;const fake=async()=>{loads++;throw Error("blocked SDK")};
 for(const invalid of [{ownerMayResume:false},{popupAvailable:false},{accessCode:"sk_live_badsecret"},{reference:"another"}]){
   const r=await openExistingPopup({...pending,...invalid},{loadSdk:fake});assert.equal(r.opened,false);
 }
 assert.equal(loads,0);
 const failed=await openExistingPopup(pending,{loadSdk:fake});
 assert.equal(failed.opened,false);assert.equal(failed.fallbackAvailable,true);assert.equal(loads,1);
 assert.equal(redirectExistingIntent(pending,{confirmNotPaid:()=>false,navigate:()=>navigations++}),false);
 assert.equal(redirectExistingIntent({...pending,ownerMayResume:false},{confirmNotPaid:()=>true,navigate:()=>navigations++}),false);
 assert.equal(redirectExistingIntent({...pending,checkoutUrl:"https://checkout.paystack.com.evil.example.test"},{confirmNotPaid:()=>true,navigate:()=>navigations++}),false);
 assert.equal(navigations,0);
});
