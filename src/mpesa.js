// Safaricom M-Pesa Daraja API client (Lipa Na M-Pesa STK Push)
import { config } from "./config.js";

const SANDBOX_BASE = "https://sandbox.safaricom.co.ke";
const PRODUCTION_BASE = "https://api.safaricom.co.ke";

export class MpesaError extends Error {
  constructor(message, response = null) {
    super(message);
    this.name = "MpesaError";
    this.response = response;
  }
}

export function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) return "254" + digits.slice(1);
  if (digits.startsWith("254") && digits.length === 12) return digits;
  if (digits.startsWith("7") && digits.length === 9) return "254" + digits;
  throw new Error("Enter a valid Kenyan phone number (e.g. 0712345678)");
}

class DarajaClient {
  get baseUrl() {
    return config.MPESA_ENVIRONMENT === "production" ? PRODUCTION_BASE : SANDBOX_BASE;
  }

  isConfigured() {
    return Boolean(
      config.MPESA_CONSUMER_KEY &&
        config.MPESA_CONSUMER_SECRET &&
        config.MPESA_SHORTCODE &&
        config.MPESA_PASSKEY
    );
  }

  async getAccessToken() {
    const url = `${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`;
    const auth = Buffer.from(`${config.MPESA_CONSUMER_KEY}:${config.MPESA_CONSUMER_SECRET}`).toString("base64");
    const resp = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Basic ${auth}` },
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new MpesaError(`OAuth failed: ${text}`, resp);
    }
    const data = await resp.json();
    return data.access_token;
  }

  _password() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const timestamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const raw = `${config.MPESA_SHORTCODE}${config.MPESA_PASSKEY}${timestamp}`;
    const password = Buffer.from(raw).toString("base64");
    return { timestamp, password };
  }

  _callbackUrl() {
    if (config.MPESA_CALLBACK_URL) return config.MPESA_CALLBACK_URL;
    return `${config.APP_BASE_URL.replace(/\/+$/, "")}/api/mpesa/callback`;
  }

  async stkPush({ phone, amount, accountReference, description }) {
    const normalizedPhone = normalizePhone(phone);
    const amountInt = Math.round(amount);
    if (amountInt < 1) throw new Error("Amount must be at least KES 1");

    const token = await this.getAccessToken();
    const { timestamp, password } = this._password();

    const payload = {
      BusinessShortCode: config.MPESA_SHORTCODE,
      Password: password,
      Timestamp: timestamp,
      TransactionType: config.MPESA_TRANSACTION_TYPE,
      Amount: amountInt,
      PartyA: normalizedPhone,
      PartyB: config.MPESA_SHORTCODE,
      PhoneNumber: normalizedPhone,
      CallBackURL: this._callbackUrl(),
      AccountReference: String(accountReference).slice(0, 12),
      TransactionDesc: String(description).slice(0, 13),
    };

    const resp = await fetch(`${this.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ResponseCode !== "0") {
      const msg = data.errorMessage || data.ResponseDescription || JSON.stringify(data);
      throw new MpesaError(`STK push failed: ${msg}`, resp);
    }
    return data;
  }

  async stkQuery(checkoutRequestId) {
    const token = await this.getAccessToken();
    const { timestamp, password } = this._password();

    const payload = {
      BusinessShortCode: config.MPESA_SHORTCODE,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    };

    const resp = await fetch(`${this.baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    return resp.json().catch(() => ({}));
  }
}

export const darajaClient = new DarajaClient();
