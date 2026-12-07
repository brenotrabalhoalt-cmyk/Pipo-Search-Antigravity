import { TtlCache } from "../../core/cache";
import { logEvent } from "../../core/logger";
import { slugifySubId } from "../../core/normalize";
import { ShopeeClient } from "./client";

export const MUTATION_SHORT_LINK = `
mutation($origin: String!, $subIds: [String!]) {
  generateShortLink(input: { originUrl: $origin, subIds: $subIds }) {
    shortLink
  }
}`;

interface ShortLinkResponse {
  generateShortLink?: {
    shortLink?: string | null;
  } | null;
}

export const MAX_SHOPEE_SUB_IDS = 5;

export function sanitizeShopeeSubIds(subIds?: readonly string[]): string[] {
  const sanitized = (subIds ?? [])
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => slugifySubId(item))
    .slice(0, MAX_SHOPEE_SUB_IDS);

  return sanitized.length > 0 ? sanitized : ["gruposrf"];
}

export interface AffiliateConversionResult {
  link: string;
  affiliate: boolean;
}

export async function generateShopeeAffiliateLink(
  client: ShopeeClient,
  originUrl: string,
  subIds?: readonly string[],
  linkCache?: TtlCache<AffiliateConversionResult>
): Promise<AffiliateConversionResult> {
  if (!originUrl) {
    return { link: "", affiliate: false };
  }

  const cleanSubIds = sanitizeShopeeSubIds(subIds);
  const cacheKey = `shopee:${originUrl}::${cleanSubIds.join(",")}`;

  const cached = linkCache?.get(cacheKey);
  if (cached) {
    return cached;
  }

  try {
    const data = await client.graphql<ShortLinkResponse>(MUTATION_SHORT_LINK, {
      origin: originUrl,
      subIds: cleanSubIds,
    });

    const shortLink = data.generateShortLink?.shortLink;
    if (typeof shortLink === "string" && shortLink.trim().length > 0) {
      const result: AffiliateConversionResult = {
        link: shortLink.trim(),
        affiliate: true,
      };
      linkCache?.set(cacheKey, result);
      return result;
    }

    logEvent("warn", "Shopee generateShortLink retornou vazio; usando link original", {
      platform: "shopee",
    });
    return { link: originUrl, affiliate: false };
  } catch (err) {
    logEvent("warn", "Falha ao gerar link de afiliado Shopee; aplicando fallback", {
      platform: "shopee",
      error: err instanceof Error ? err.message : String(err),
    });
    return { link: originUrl, affiliate: false };
  }
}
