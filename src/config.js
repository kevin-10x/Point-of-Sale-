import dotenv from "dotenv";

dotenv.config();

export const config = {
  PORT: parseInt(process.env.PORT || "3000", 10),
  SAAS_STAGE: process.env.NEXUS_SAAS_STAGE === "1",
  HOST: process.env.NEXUS_SAAS_STAGE === "1" ? "127.0.0.1" : "0.0.0.0",
  SECRET_KEY: process.env.SECRET_KEY || "dev-secret-change-in-production",
  SESSION_LIFETIME_MS: 12 * 60 * 60 * 1000, // 12 hours

  // Direct merchant M-Pesa is hard-disabled until a separately approved integration.
  // An inherited environment flag or legacy credential cannot re-enable it.
  MPESA_ENABLED: false,

  SUBSCRIPTION_PLANS: {
    starter: { name: "Starter", price: 500, label: "KES 500/month" },
    standard: { name: "Standard", price: 1500, label: "KES 1,500/month" },
    premium: { name: "Premium", price: 3000, label: "KES 3,000/month" },
  },
  SUBSCRIPTION_PERIOD_DAYS: parseInt(process.env.SUBSCRIPTION_PERIOD_DAYS || "30", 10),

  APP_BASE_URL: process.env.APP_BASE_URL || "http://localhost:3000",
  SUPER_ADMIN_USERNAME: process.env.SUPER_ADMIN_USERNAME || "admin",
  SUPER_ADMIN_PASSWORD: process.env.SUPER_ADMIN_PASSWORD || "admin123",
};
