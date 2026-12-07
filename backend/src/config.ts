import dotenv from "dotenv";
import path from "path";

export interface AppConfig {
  shopeePartnerId: string;
  shopeePartnerKey: string;
  mlAffiliateTag: string;
  mlSessionFile: string;
  mlSessionJson?: string;
  mlCookieHeader?: string;
  port: number;
  cacheTtlSeconds: number;
  rateLimitPerMinute: number;
  httpTimeoutMs: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(envPath?: string): AppConfig {
  const backendRoot = path.resolve(__dirname, "..");
  dotenv.config({ path: envPath ?? path.join(backendRoot, ".env") });

  const shopeePartnerId = process.env.SHOPEE_PARTNER_ID?.trim();
  const shopeePartnerKey = process.env.SHOPEE_PARTNER_KEY?.trim();

  if (!shopeePartnerId || !shopeePartnerKey) {
    throw new Error(
      "SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY não encontrados. " +
        "Crie um arquivo .env (baseado em .env.example) ou configure as variáveis de ambiente."
    );
  }

  const rawSessionFile = process.env.ML_SESSION_FILE?.trim() || "./secrets/mercadolivre.json";
  const mlSessionFile = path.isAbsolute(rawSessionFile)
    ? rawSessionFile
    : path.resolve(backendRoot, rawSessionFile);

  const defaultTimeoutMs = process.env.VERCEL === "1" ? 7500 : 12_000;

  return {
    shopeePartnerId,
    shopeePartnerKey,
    mlAffiliateTag: process.env.ML_AFFILIATE_TAG?.trim() || "gruposrf",
    mlSessionFile,
    mlSessionJson: process.env.ML_SESSION_JSON?.trim() || undefined,
    mlCookieHeader: process.env.ML_COOKIE_HEADER?.trim() || undefined,
    port: parsePositiveInt(process.env.PORT, 3000),
    cacheTtlSeconds: parsePositiveInt(process.env.CACHE_TTL_SECONDS, 300),
    rateLimitPerMinute: parsePositiveInt(process.env.RATE_LIMIT_PER_MINUTE, 20),
    httpTimeoutMs: parsePositiveInt(process.env.HTTP_TIMEOUT_MS, defaultTimeoutMs),
  };
}
