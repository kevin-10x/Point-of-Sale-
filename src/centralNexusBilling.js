// Server-only adapter for Hauzral's central TEST billing contract. No provider keys or live entitlements.
import { createHmac, randomUUID } from "node:crypto";
const product = "nexus-pos";
const amountMinor = 50000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refOK = r => typeof r === "string" && /^hzb-test-[a-f0-9-]{36}$/.test(r);
const channelOK = c => ["mobile_money","card"].includes(c);
const accessOK = c => typeof c === "string" && /^(?!sk_|pk_|whsec_)[A-Za-z0-9_-]{8,128}$/.test(c);
const ISO = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
function requireValue(ok, code) { if (!ok) throw Object.assign(new Error(code),{code}); }
function checkoutURL(raw) {
  if (raw === null) return null;
  try {
    const u = new URL(raw);
    requireValue(u.protocol === "https:" && u.hostname === "checkout.paystack.com" && !u.port &&
      !u.username && !u.password && u.pathname !== "/", "bad-response");
    return u.href;
  } catch { throw Object.assign(new Error("bad-response"),{code:"bad-response"}); }
}
function validatedResponse(value) {
  requireValue(value && value.mode === "test" && value.product === product &&
    value.priceStatus === "approved-private-test-only" && value.amountMinor === amountMinor &&
    value.currency === "KES" && value.intervalDays === 30 && value.autoRenew === false &&
    value.productionEntitlement === false, "bad-response");
  const p = value.testPass;
  requireValue(p && typeof p.active === "boolean" && (p.expiresAt === null || ISO(p.expiresAt)) &&
    (!p.active || p.expiresAt !== null), "bad-response");
  let receipt = null, pending = null;
  if (value.receipt !== null) {
    const r = value.receipt;
    requireValue(r && refOK(r.reference) && r.amountMinor === amountMinor && r.currency === "KES" &&
      channelOK(r.channel) && ISO(r.verifiedAt), "bad-response");
    receipt = { reference:r.reference, amountMinor, currency:"KES", channel:r.channel, verifiedAt:r.verifiedAt };
  }
  requireValue(Boolean(receipt) === Boolean(p.expiresAt), "bad-response");
  if (value.pending !== null) {
    const r = value.pending;
    requireValue(r && refOK(r.reference) && r.amountMinor === amountMinor && r.currency === "KES" &&
      channelOK(r.channel) && ["initialization-uncertain","awaiting-verification"].includes(r.status) &&
      !p.active, "bad-response");
    requireValue(typeof r.ownerMayResume === "boolean" && typeof r.popupAvailable === "boolean" &&
      (r.accessCode === null || accessOK(r.accessCode)), "bad-response");
    const url = checkoutURL(r.checkoutUrl);
    // The central service alone resolves the exact initiating signed actor. No older
    // response without these explicit permission fields can expose a resume credential.
    requireValue(r.ownerMayResume ? ((r.status === "awaiting-verification") === Boolean(url)) :
      (!url && r.accessCode === null && !r.popupAvailable), "bad-response");
    requireValue(r.popupAvailable === Boolean(r.ownerMayResume && url && accessOK(r.accessCode)), "bad-response");
    requireValue(r.accessCode === null || r.popupAvailable, "bad-response");
    pending = {reference:r.reference, amountMinor, currency:"KES", channel:r.channel, status:r.status,
      checkoutUrl:url, accessCode:r.accessCode, ownerMayResume:r.ownerMayResume, popupAvailable:r.popupAvailable};
  }
  requireValue(value.verification === undefined || ["pending","confirmed"].includes(value.verification), "bad-response");
  return {mode:"test",product,amountMinor,currency:"KES",intervalDays:30,autoRenew:false,productionEntitlement:false,
    testPass:{active:p.active,expiresAt:p.expiresAt}, receipt,pending,
    ...(value.verification === undefined ? {} : {verification:value.verification}) };
}
export function createCentralNexusBilling({origin, assertionKey, fetchImpl=fetch, clock=()=>Math.floor(Date.now()/1000)}) {
  let base;
  try { base = new URL(origin); } catch {}
  requireValue(base && base.protocol === "https:" && !base.username && !base.password && !base.port &&
    base.pathname === "/" && !base.search && !base.hash,"invalid-central-origin");
  requireValue(typeof assertionKey === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(assertionKey) &&
    Buffer.from(assertionKey,"base64url").length >= 32 && !/^(?:sk|pk)_(?:live|test)_/.test(assertionKey),"invalid-central-test-key");

  function bearer(owner) {
    // This object can only originate from the persisted stage identity session resolver.
    requireValue(owner?.role === "owner" && owner.emailVerified === true && Number.isSafeInteger(owner.id) &&
      owner.id > 0 && typeof owner.tenantId === "string" && uuid.test(owner.tenantId) &&
      typeof owner.email === "string" && /^[a-z0-9][a-z0-9._+-]{0,62}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.test$/.test(owner.email),
      "owner-required");
    // The central release accepts reserved example.com/org/net only. Use an immutable synthetic
    // alias (not user email, no personally identifying data); scope claims to this product.
    const t=owner.tenantId.toLowerCase(), now=clock();
    const claims={iss:product,aud:"hauzral-central-billing-test",scope:"billing:admin",
      sub:"test-nexus-owner-"+owner.id+"-"+t,tenant:"test-nexus-"+t,
      email:"nexus-"+t+"@example.com",jti:"test-"+randomUUID(),iat:now,exp:now+90};
    const h=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
    const p=Buffer.from(JSON.stringify(claims)).toString("base64url");
    return h+"."+p+"."+createHmac("sha256",assertionKey).update(h+"."+p).digest("base64url");
  }

  async function call(owner,action,body) {
    const token=bearer(owner);
    try {
      const res=await fetchImpl(base.origin+"/v1/products/"+product+"/"+action,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
        headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(body)
      });
      if (!res.ok) throw Object.assign(new Error("central-unavailable"),{upstreamStatus:res.status});
      // Refuse unbounded response; never expose arbitrary upstream fields or messages.
      const reader=res.body?.getReader(),chunks=[];let n=0;
      if (!reader) throw new Error("empty-response");
      while (true) { const {done,value}=await reader.read();if(done)break;n+=value.byteLength;
        if (n>16384) {await reader.cancel();throw new Error("large-response");} chunks.push(Buffer.from(value)); }
      return validatedResponse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))));
    } catch(e) {
      throw Object.assign(new Error("Central test billing unavailable; check existing reference before retry"),{
        code:"central-unavailable",upstreamStatus:e.upstreamStatus||503});
    }
  }
  return Object.freeze({
    status:owner=>call(owner,"status",{}),
    checkout:(owner,idempotencyKey,channel)=>{
      requireValue(typeof idempotencyKey==="string"&&uuid.test(idempotencyKey)&&channelOK(channel),"invalid-selection");
      return call(owner,"checkout",{idempotencyKey,channel});
    },
    verify:(owner,reference)=>{
      requireValue(refOK(reference),"invalid-reference");
      return call(owner,"verify",{reference});
    }
  });
}
