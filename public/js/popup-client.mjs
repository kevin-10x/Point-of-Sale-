// Browser helper: resume ONLY a server-initialized test intent. Never initialize
// Paystack client-side, collect OTP/PIN, or treat any SDK callback as proof.
const REF=/^hzb-test-[a-f0-9-]{36}$/
const codeOK=s=>typeof s==='string'&&/^(?!sk_|pk_|whsec_)[A-Za-z0-9_-]{8,128}$/.test(s)
const trustedURL=s=>{try{const u=new URL(s);return u.protocol==='https:'&&u.hostname==='checkout.paystack.com'&&!u.port&&!u.username&&!u.password?u.href:null}catch{return null}}
const owns=p=>p?.ownerMayResume===true&&typeof p.reference==='string'&&REF.test(p.reference)&&p.status==='awaiting-verification'
let loading
export function loadOfficialPopup(){
 if(typeof globalThis.PaystackPop==='function')return Promise.resolve(globalThis.PaystackPop)
 if(loading)return loading
 loading=new Promise((resolve,reject)=>{
  if(typeof document==='undefined'){reject(Error('Popup unavailable'));return}
  const script=document.createElement('script')
  script.src='https://js.paystack.co/v2/inline.js';script.async=true;script.referrerPolicy='no-referrer'
  const fail=()=>{clearTimeout(timer);script.remove();reject(Error('Popup unavailable'))}
  const timer=setTimeout(fail,12000)
  script.onerror=fail
  script.onload=()=>{clearTimeout(timer);if(typeof globalThis.PaystackPop==='function')resolve(globalThis.PaystackPop);else fail()}
  document.head.append(script)
 }).catch(()=>{loading=null;throw Error('Popup unavailable')})
 return loading
}
export async function openExistingPopup(pending,{loadSdk=loadOfficialPopup,onHint=()=>{},verifyReference,reviewedResumeWithCallbacks}={}){
 const fallbackAvailable=owns(pending)&&!!trustedURL(pending.checkoutUrl)
 if(!owns(pending)||pending.popupAvailable!==true||!codeOK(pending.accessCode))return {opened:false,fallbackAvailable,reason:'popup-unavailable'}
 const reference=pending.reference
 try{
  const Popup=await loadSdk(),instance=new Popup()
  if(typeof instance.resumeTransaction!=='function')throw Error('Popup unsupported')
  let verificationHintUsed=false
  // Advisory ONLY. The official Kenya documentation shows one-argument resumeTransaction.
  // A deployment may supply a callback adapter only after checking the actual SDK version.
  const callbacks={
   onLoad:()=>onHint({kind:'loaded',reference}),
   onCancel:()=>onHint({kind:'closed-check-status',reference}),
   onError:()=>onHint({kind:'sdk-error-check-status',reference}),
   onSuccess:async response=>{
    if(verificationHintUsed)return
    verificationHintUsed=true
    if(response?.reference&&response.reference!==reference){onHint({kind:'reference-mismatch-check-status',reference});return}
    onHint({kind:'verify-required',reference})
    if(typeof verifyReference==='function'){
     try{await verifyReference(reference)}catch{onHint({kind:'verification-unavailable-check-status',reference})}
    }
   }
  }
  const result=typeof reviewedResumeWithCallbacks==='function'
   ?reviewedResumeWithCallbacks(instance,pending.accessCode,callbacks)
   :instance.resumeTransaction(pending.accessCode)
  if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>onHint({kind:'sdk-error-check-status',reference}))
  onHint({kind:'opened-check-status',reference})
  return {opened:true,fallbackAvailable,reference}
 }catch{return {opened:false,fallbackAvailable,reason:'popup-unavailable',reference}}
}
export function redirectExistingIntent(pending,{confirmNotPaid=()=>false,navigate=url=>location.assign(url)}={}){
 if(!owns(pending))return false
 const url=trustedURL(pending.checkoutUrl)
 if(!url||confirmNotPaid()!==true)return false
 navigate(url);return true
}
