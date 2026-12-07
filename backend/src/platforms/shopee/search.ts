import { TtlCache } from "../../core/cache";
import { mapWithConcurrency } from "../../core/concurrency";
import { logEvent } from "../../core/logger";
import { extractRelevantKeyword, normalizeText } from "../../core/normalize";
import { markCheapest, RESULT_COUNT, selectCandidates } from "../../core/pipeline";
import { WeightedProduct } from "../../core/merge";
import { PipelineCandidate, Product } from "../../core/types";
import { AffiliateConversionResult, generateShopeeAffiliateLink } from "./affiliate";
import { ShopeeClient } from "./client";
import { extractShopeeSlugTitle, resolveShopeeUrl } from "./resolver";

export const SHOPEE_MAX_CONCURRENCY = 8;

export const QUERY_PRODUCT_SEARCH = `
query($keyword: String, $sortType: Int, $page: Int, $limit: Int) {
  productOfferV2(keyword: $keyword, sortType: $sortType, page: $page, limit: $limit) {
    nodes {
      itemId
      shopId
      productName
      priceMin
      priceMax
      priceDiscountRate
      sales
      ratingStar
      imageUrl
      offerLink
      productLink
    }
  }
}`;

// Shopee Affiliate Open API uses Int64 (or Int in some schema revisions) for itemId and shopId
export const QUERY_PRODUCT_EXACT_INT64 = `
query($itemId: Int64, $shopId: Int64, $limit: Int) {
  productOfferV2(itemId: $itemId, shopId: $shopId, limit: $limit) {
    nodes {
      itemId
      shopId
      productName
      priceMin
      priceMax
      priceDiscountRate
      sales
      ratingStar
      imageUrl
      offerLink
      productLink
    }
  }
}`;

export const QUERY_PRODUCT_EXACT_INT = `
query($itemId: Int, $shopId: Int, $limit: Int) {
  productOfferV2(itemId: $itemId, shopId: $shopId, limit: $limit) {
    nodes {
      itemId
      shopId
      productName
      priceMin
      priceMax
      priceDiscountRate
      sales
      ratingStar
      imageUrl
      offerLink
      productLink
    }
  }
}`;

export interface ShopeeOfferNode {
  itemId?: string | number;
  shopId?: string | number;
  productName?: string;
  price?: string | number;
  priceMin?: string | number;
  priceMax?: string | number;
  priceDiscountRate?: string | number;
  historicalPrice?: string | number;
  sales?: string | number;
  ratingStar?: string | number;
  imageUrl?: string;
  offerLink?: string;
  productLink?: string;
}

interface ProductOfferV2Response {
  productOfferV2?: {
    nodes?: ShopeeOfferNode[];
  } | null;
}

export interface ShopeeCandidate extends PipelineCandidate {
  itemId: string;
  shopId: string;
  dedupKey: string;
}

function toNumber(val: unknown): number {
  const num = Number(val);
  return Number.isFinite(num) ? num : 0;
}

function toGraphqlInt64(id: string): number | string {
  const parsed = Number(id);
  return Number.isSafeInteger(parsed) ? parsed : id;
}

export function mapShopeeNodeToCandidate(node: ShopeeOfferNode): ShopeeCandidate | null {
  const rawUrl = (node.offerLink || node.productLink || "").trim();
  const name = (node.productName || "").trim();
  if (!rawUrl || !name) return null;

  const itemId = node.itemId !== undefined && node.itemId !== null ? String(node.itemId) : "";
  const shopId = node.shopId !== undefined && node.shopId !== null ? String(node.shopId) : "";

  const directPrice = toNumber(node.price);
  const priceMin = toNumber(node.priceMin);
  const price = directPrice > 0 ? directPrice : priceMin;

  const historicalPrice = toNumber(node.historicalPrice);
  const discountRate = toNumber(node.priceDiscountRate);
  const priceMax = toNumber(node.priceMax);

  let originalPrice = 0;
  if (historicalPrice > price) {
    originalPrice = historicalPrice;
  } else if (price > 0 && discountRate > 0 && discountRate < 100) {
    originalPrice = Math.round((price / (1 - discountRate / 100)) * 100) / 100;
  } else if (priceMax > price) {
    originalPrice = priceMax;
  }

  const id =
    shopId && itemId
      ? `shopee:${shopId}_${itemId}`
      : `shopee:${shopId || "0"}_${Buffer.from(name).toString("hex").slice(0, 12)}`;

  const dedupKey = itemId || `${shopId}-${name}`;

  return {
    id,
    platform: "shopee",
    name,
    price,
    originalPrice,
    image: node.imageUrl?.trim() || null,
    rawUrl,
    rating: toNumber(node.ratingStar),
    sales: toNumber(node.sales),
    itemId,
    shopId,
    dedupKey,
  };
}

export async function fetchShopeeExactProduct(
  client: ShopeeClient,
  shopId: string,
  itemId: string
): Promise<ShopeeCandidate | null> {
  const variables = {
    itemId: toGraphqlInt64(itemId),
    shopId: toGraphqlInt64(shopId),
    limit: 1,
  };

  let data: ProductOfferV2Response;
  try {
    data = await client.graphql<ProductOfferV2Response>(QUERY_PRODUCT_EXACT_INT64, variables);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/expecting type\s+Int\b|Unknown type\s+"?Int64"?/i.test(msg)) {
      data = await client.graphql<ProductOfferV2Response>(QUERY_PRODUCT_EXACT_INT, variables);
    } else {
      throw err;
    }
  }

  const nodes = data.productOfferV2?.nodes ?? [];
  if (nodes.length === 0) return null;
  return mapShopeeNodeToCandidate(nodes[0]);
}

export async function fetchShopeeCandidates(
  client: ShopeeClient,
  term: string
): Promise<ShopeeCandidate[]> {
  const trimmed = term.trim();
  const normalized = normalizeText(trimmed);

  const queries: Array<{ keyword: string; sortType: number }> = [
    { keyword: trimmed, sortType: 1 },
    { keyword: trimmed, sortType: 2 },
  ];

  if (normalized && normalized !== trimmed) {
    queries.push({ keyword: normalized, sortType: 1 }, { keyword: normalized, sortType: 2 });
  }

  const settled = await Promise.allSettled(
    queries.map((q) =>
      client.graphql<ProductOfferV2Response>(QUERY_PRODUCT_SEARCH, {
        keyword: q.keyword,
        sortType: q.sortType,
        page: 1,
        limit: 40,
      })
    )
  );

  const uniqueMap = new Map<string, ShopeeCandidate>();
  let successCount = 0;
  let lastError: unknown;

  for (const res of settled) {
    if (res.status === "fulfilled") {
      successCount += 1;
      const nodes = res.value.productOfferV2?.nodes ?? [];
      for (const node of nodes) {
        const candidate = mapShopeeNodeToCandidate(node);
        if (candidate && !uniqueMap.has(candidate.dedupKey)) {
          uniqueMap.set(candidate.dedupKey, candidate);
        }
      }
    } else {
      lastError = res.reason;
    }
  }

  if (successCount === 0 && lastError) {
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  return Array.from(uniqueMap.values());
}

async function convertShopeeCandidate(
  client: ShopeeClient,
  candidate: ShopeeCandidate,
  subIds: readonly string[],
  linkCache?: TtlCache<AffiliateConversionResult>
): Promise<Product> {
  const conversion = await generateShopeeAffiliateLink(
    client,
    candidate.rawUrl,
    subIds,
    linkCache
  );

  return {
    id: candidate.id,
    platform: "shopee",
    name: candidate.name,
    price: candidate.price,
    originalPrice: candidate.originalPrice,
    image: candidate.image,
    link: conversion.link || candidate.rawUrl,
    affiliate: conversion.affiliate,
    rating: candidate.rating,
    sales: candidate.sales,
    isCheapest: false,
  };
}

export async function searchShopeeByText(
  term: string,
  client: ShopeeClient,
  linkCache?: TtlCache<AffiliateConversionResult>,
  limit = RESULT_COUNT
): Promise<{ items: WeightedProduct[]; warnings: string[] }> {
  const candidates = await fetchShopeeCandidates(client, term);
  const selected = selectCandidates(candidates, term, limit);

  const converted = await mapWithConcurrency(
    selected,
    SHOPEE_MAX_CONCURRENCY,
    async (entry) => {
      const product = await convertShopeeCandidate(
        client,
        entry.candidate,
        ["Chat", entry.candidate.name],
        linkCache
      );
      return {
        product,
        weight: entry.finalWeight,
      };
    }
  );

  return { items: converted, warnings: [] };
}

export async function searchShopeeByLink(
  inputUrl: string,
  client: ShopeeClient,
  linkCache?: TtlCache<AffiliateConversionResult>
): Promise<{ original: Product | null; products: Product[]; warnings: string[] }> {
  const warnings: string[] = [];
  const { shopId, itemId, finalUrl } = await resolveShopeeUrl(inputUrl, client.getHttpClient());

  const exact = await fetchShopeeExactProduct(client, shopId, itemId);

  if (!exact) {
    logEvent("warn", "Produto exato não encontrado na Shopee API; convertendo URL resolvida", {
      platform: "shopee",
    });
    const fallbackTitle = extractShopeeSlugTitle(finalUrl) || `Produto Shopee ${itemId}`;
    const conversion = await generateShopeeAffiliateLink(
      client,
      finalUrl,
      ["Link", "Original"],
      linkCache
    );
    const original: Product = {
      id: `shopee:${shopId}_${itemId}`,
      platform: "shopee",
      name: fallbackTitle,
      price: 0,
      originalPrice: 0,
      image: null,
      link: conversion.link || finalUrl,
      affiliate: conversion.affiliate,
      rating: 0,
      sales: 0,
      isCheapest: false,
    };

    const keyword = extractRelevantKeyword(fallbackTitle, 6);
    let products: Product[] = [];
    if (keyword && !keyword.startsWith("produto shopee")) {
      const similarCandidates = (await fetchShopeeCandidates(client, keyword)).filter(
        (c) => c.itemId !== itemId
      );
      const selectedSimilars = selectCandidates(similarCandidates, keyword, 9);
      products = await mapWithConcurrency(
        selectedSimilars,
        SHOPEE_MAX_CONCURRENCY,
        (entry) =>
          convertShopeeCandidate(client, entry.candidate, ["Link", "Similar"], linkCache)
      );
      markCheapest(products);
    } else {
      warnings.push("Não foi possível obter os detalhes completos do produto original na Shopee.");
    }

    return { original, products, warnings };
  }

  const original = await convertShopeeCandidate(
    client,
    exact,
    ["Link", "Original"],
    linkCache
  );

  const keyword = extractRelevantKeyword(exact.name, 6);
  let products: Product[] = [];
  if (keyword) {
    try {
      const candidates = (await fetchShopeeCandidates(client, keyword)).filter(
        (c) => c.itemId !== itemId
      );
      const selected = selectCandidates(candidates, keyword, 9);
      products = await mapWithConcurrency(selected, SHOPEE_MAX_CONCURRENCY, (entry) =>
        convertShopeeCandidate(client, entry.candidate, ["Link", "Similar"], linkCache)
      );
      markCheapest(products);
    } catch (err) {
      logEvent("warn", "Falha ao buscar similares na Shopee", {
        platform: "shopee",
        error: err instanceof Error ? err.message : String(err),
      });
      warnings.push("Não foi possível buscar produtos similares na Shopee no momento.");
    }
  }

  return { original, products, warnings };
}
