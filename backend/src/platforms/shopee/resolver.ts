import axios, { AxiosInstance } from "axios";
import { assertAllowedPlatformUrl } from "../../core/router";
import { HttpError } from "../../core/types";

const MAX_REDIRECTS = 5;
const RESOLVE_TIMEOUT_MS = 10_000;

export interface ShopeeProductIds {
  shopId: string;
  itemId: string;
  finalUrl: string;
}

export function extractShopeeIdsFromUrl(rawUrl: string): { shopId: string; itemId: string } | null {
  // Format 1: /product/{shopId}/{itemId}
  const productMatch = rawUrl.match(/\/product\/(\d+)\/(\d+)/i);
  if (productMatch) {
    return { shopId: productMatch[1], itemId: productMatch[2] };
  }

  // Format 2: ...-i.{shopId}.{itemId}
  const slugMatch = rawUrl.match(/-i\.(\d+)\.(\d+)/i);
  if (slugMatch) {
    return { shopId: slugMatch[1], itemId: slugMatch[2] };
  }

  return null;
}

/**
 * Follows up to 5 redirects manually, validating every hop stays on allowed Shopee domains.
 */
export async function resolveShopeeUrl(
  inputUrl: string,
  httpClient?: AxiosInstance
): Promise<ShopeeProductIds> {
  const http =
    httpClient ??
    axios.create({
      timeout: RESOLVE_TIMEOUT_MS,
    });

  let currentUrl = inputUrl;
  assertAllowedPlatformUrl(currentUrl, "shopee");

  // Fast path if IDs are already present on a canonical shopee.com.br URL
  const directIds = extractShopeeIdsFromUrl(currentUrl);
  if (directIds) {
    return { ...directIds, finalUrl: currentUrl };
  }

  const timeoutMs = httpClient?.defaults?.timeout || RESOLVE_TIMEOUT_MS;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertAllowedPlatformUrl(currentUrl, "shopee");

    const response = await http.get(currentUrl, {
      maxRedirects: 0,
      timeout: timeoutMs,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
      },
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const locationHeader = response.headers?.location as string | undefined;
    if (response.status >= 300 && response.status < 400 && locationHeader) {
      if (hop === MAX_REDIRECTS) {
        throw new HttpError(400, "Muitos redirecionamentos ao resolver o link da Shopee.");
      }

      const nextUrl = new URL(locationHeader, currentUrl).toString();
      assertAllowedPlatformUrl(nextUrl, "shopee");
      currentUrl = nextUrl;

      const idsAfterRedirect = extractShopeeIdsFromUrl(currentUrl);
      if (idsAfterRedirect) {
        return { ...idsAfterRedirect, finalUrl: currentUrl };
      }
      continue;
    }

    break;
  }

  const finalIds = extractShopeeIdsFromUrl(currentUrl);
  if (!finalIds) {
    throw new HttpError(
      400,
      "Não foi possível identificar o produto neste link da Shopee. Envie o link direto de um produto."
    );
  }

  return { ...finalIds, finalUrl: currentUrl };
}

export function extractShopeeSlugTitle(finalUrl: string): string {
  try {
    const parsed = new URL(finalUrl);
    const cleanedPath = parsed.pathname
      .replace(/-i\.\d+\.\d+.*$/i, "")
      .replace(/^\/+/, "")
      .replace(/-/g, " ")
      .trim();
    if (!cleanedPath || /^product\/\d+\/\d+$/i.test(cleanedPath)) {
      return "";
    }
    return cleanedPath;
  } catch {
    return "";
  }
}
