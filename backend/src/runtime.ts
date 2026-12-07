import axios from "axios";
import { AppConfig } from "./config";
import { TtlCache } from "./core/cache";
import { RateLimiter } from "./core/rateLimit";
import { SearchResponse } from "./core/types";
import { MercadoLivreSession } from "./platforms/mercadolivre/session";
import { AffiliateConversionResult } from "./platforms/shopee/affiliate";
import { ShopeeClient } from "./platforms/shopee/client";
import { SearchRouteDeps } from "./routes/search";

export function buildSearchDeps(
  config: AppConfig,
  overrides: Partial<SearchRouteDeps> = {}
): SearchRouteDeps {
  return {
    shopeeClient:
      overrides.shopeeClient ??
      new ShopeeClient({
        partnerId: config.shopeePartnerId,
        partnerKey: config.shopeePartnerKey,
        timeoutMs: config.httpTimeoutMs,
      }),
    mlSession:
      overrides.mlSession ??
      new MercadoLivreSession({
        filePath: config.mlSessionFile,
        sessionJson: config.mlSessionJson,
        cookieHeader: config.mlCookieHeader,
      }),
    mlAffiliateTag: overrides.mlAffiliateTag ?? config.mlAffiliateTag,
    mlHttpClient: overrides.mlHttpClient ?? axios.create({ timeout: config.httpTimeoutMs }),
    searchCache: overrides.searchCache ?? new TtlCache<SearchResponse>(config.cacheTtlSeconds),
    linkCache: overrides.linkCache ?? new TtlCache<AffiliateConversionResult>(config.cacheTtlSeconds),
    rateLimiter: overrides.rateLimiter ?? new RateLimiter(config.rateLimitPerMinute),
    cacheTtlSeconds: config.cacheTtlSeconds,
  };
}
