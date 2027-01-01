/* Private test-stage only. Official shared helper opens server-issued existing intent.
 * Never trust browser/SDK callbacks; no payment credentials are collected in Nexus.
 */
import {loadOfficialPopup,openExistingPopup} from "./popup-client.mjs";
const button=document.querySelector("[data-popup-button]"),status=document.getElementById("popup-status");
if (button && status) {
  let busy=false;
  const failure="Popup unavailable, closed, or interrupted. Your saved reference is unchanged. Check payment or choose the same checkout fallback.";
  button.addEventListener("click",async()=>{
    if(busy)return;
    busy=true;button.disabled=true;
    status.textContent="Preparing the existing test checkout…";
    try {
      // Load only after explicit click; if SDK is blocked, don't even request a code.
      const Popup=await loadOfficialPopup();
      const expected=button.dataset.reference;
      if(!/^hzb-test-[a-f0-9-]{36}$/.test(expected))throw Error("Invalid reference");
      const response=await fetch("/billing/paystack/popup",{
        method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000),
        headers:{"content-type":"application/x-www-form-urlencoded"},
        body:new URLSearchParams({csrf_token:button.dataset.csrf,reference:expected})
      });
      if(!response.ok)throw Error("Resume unavailable");
      const data=await response.json();
      if(data.mode!=="test"||data.productionEntitlement!==false||data.reference!==expected||
         typeof data.accessCode!=="string"||!/^(?!sk_|pk_|whsec_)[A-Za-z0-9_-]{8,128}$/.test(data.accessCode))throw Error("Invalid resume");
      const pending={reference:expected,accessCode:data.accessCode,ownerMayResume:true,popupAvailable:true,status:"awaiting-verification"};
      data.accessCode=null;
      try {
        const result=await openExistingPopup(pending,{loadSdk:()=>Promise.resolve(Popup),onHint:hint=>{
          status.textContent=hint.kind==="opened-check-status"?
            "Paystack popup requested. Finish or close it, then use Check payment. No payment is confirmed here.":failure;
        }});
        if(!result.opened)throw Error("Popup unavailable");
      } finally {pending.accessCode=null;}
    }catch{status.textContent=failure;}
    finally{busy=false;button.disabled=false;}
  });
}
