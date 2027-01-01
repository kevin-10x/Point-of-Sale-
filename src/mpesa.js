// Legacy direct Daraja client disabled until a separate verified merchant integration
// and durable, authenticated reconciliation project is approved. Do not reuse
// Hauzral SaaS subscription credentials for retail funds.

export class MpesaError extends Error {
  constructor(message = "Direct M-Pesa provider disabled") {
    super(message);
    this.name = "MpesaError";
  }
}

export function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) return "254" + digits.slice(1);
  if (digits.startsWith("254") && digits.length === 12) return digits;
  if (digits.startsWith("7") && digits.length === 9) return "254" + digits;
  throw new Error("Invalid Kenyan phone number");
}

const disabled = async () => { throw new MpesaError(); };
export const darajaClient = Object.freeze({
  isConfigured: () => false,
  getAccessToken: disabled,
  stkPush: disabled,
  stkQuery: disabled,
});
