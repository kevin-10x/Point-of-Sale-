// Test-only preloader: stale synthetic rows reproduce the reported screens without real phones.
import { db } from "../src/store.js";
const owner=db.users.find(u=>u.username==="kipkoech");
const p=db.products.find(x=>x.shop_id===owner.shop_id&&x.barcode==="1002");
db.mpesaPayments.insert({id:3,shop_id:owner.shop_id,payment_type:"sale",status:"pending",amount:70,
  phone_number:"fixture-phone-never-render",checkout_request_id:"fixture-checkout-3",sale_id:null,
  cart_json:JSON.stringify([{product_id:p.id,quantity:1}]),cashier_id:owner.id,created_at:new Date()});
db.mpesaPayments.insert({id:4,shop_id:owner.shop_id,payment_type:"subscription",status:"completed",amount:500,
  phone_number:"fixture-phone-never-render",checkout_request_id:"fixture-checkout-4",sale_id:null,subscription_plan:"starter",
  mpesa_receipt_number:"fixture-fake-receipt",created_at:new Date()});
globalThis.fetch=async()=>{throw new Error("Network blocked by legacy payment regression fixture");};
