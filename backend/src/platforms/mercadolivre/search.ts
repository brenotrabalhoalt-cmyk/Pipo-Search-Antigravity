import axios, { AxiosInstance } from "axios";
import * as cheerio from "cheerio";
import { TtlCache } from "../../core/cache";
import { logEvent } from "../../core/logger";
import { WeightedProduct } from "../../core/merge";
import { extractRelevantKeyword, slugifySearchTerm } from "../../core/normalize";
import { markCheapest, RESULT_COUNT, selectCandidates } from "../../core/pipeline";
import { PipelineCandidate, Product } from "../../core/types";
import { createMLAffiliateLinks, ML_DESKTOP_USER_AGENT } from "./affiliate";
import { cleanMercadoLivreUrl, extractMlbId, resolveMercadoLivreUrl } from "./resolver";
import { MercadoLivreSession } from "./session";

export type MLSortOption = "relevance" | "best_seller" | "price_asc";

export interface MLCandidate extends PipelineCandidate {
  mlbId: string;
}

export interface MLSearchResult {
  candidates: MLCandidate[];
  strategyUsed: "api" | "html" | "none";
  warning?: string;
}

/**
 * Editable selectors for Mercado Livre listing HTML (Strategy 2).
 * Update here if Mercado Livre changes card DOM classes.
 */
export const ML_LISTA_SELECTORS = {
  card: "li.ui-search-layout__item, .poly-card, .ui-search-result__wrapper",
  title: ".poly-component__title, h2.ui-search-item__title, a.poly-component__title",
  link: "a.poly-component__title, a.ui-search-link, a.ui-search-item__group__element, a[href*='MLB']",
  currentPriceContainer: ".poly-price__current, .ui-search-price__second-line",
  originalPriceContainer: ".andes-money-amount--previous, .ui-search-price__original-value",
  priceFraction: ".andes-money-amount__fraction",
  priceCents: ".andes-money-amount__cents",
  image: "img.poly-component__picture, img.ui-search-result-image__element, img",
  rating: ".poly-reviews__rating, .ui-search-reviews__rating-number",
  sales: ".poly-reviews__total, .ui-search-reviews__amount",
} as const;

interface MLApiSearchItem {
  id?: string;
  title?: string;
  price?: number;
  original_price?: number | null;
  permalink?: string;
  thumbnail?: string;
  sold_quantity?: number;
  reviews?: { rating_average?: number };
}

interface MLApiSearchResponse {
  results?: MLApiSearchItem[];
}

function parsePriceText(fraction: string, cents = ""): number {
  const f = fraction.replace(/[^\d]/g, "");
  if (!f) return 0;
  const c = cents.replace(/[^\d]/g, "");
  const val = Number.parseFloat(c ? `${f}.${c}` : f);
  return Number.isFinite(val) ? val : 0;
}

function parseIntFromText(text: string): number {
  const match = text.replace(/\./g, "").match(/\d+/);
  if (!match) return 0;
  const parsed = Number.parseInt(match[0], 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeImageUrl(url: string | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("data:")) return null;
  return trimmed.replace(/^http:\/\//i, "https://");
}

/**
 * Parses Mercado Livre listing HTML (cards or embedded __PRELOADED_STATE__ JSON).
 */
export function parseMLListingHtml(html: string): MLCandidate[] {
  const $ = cheerio.load(html);
  const candidates: MLCandidate[] = [];
  const seenIds = new Set<string>();

  $(ML_LISTA_SELECTORS.card).each((_, el) => {
    const card = $(el);
    const titleEl = card.find(ML_LISTA_SELECTORS.title).first();
    const linkEl = card.find(ML_LISTA_SELECTORS.link).first();

    const title = titleEl.text().trim() || linkEl.attr("title")?.trim() || "";
    const href = linkEl.attr("href")?.trim() || "";
    if (!title || !href || !href.startsWith("http")) return;

    let cleanUrl: string;
    try {
      cleanUrl = cleanMercadoLivreUrl(href);
    } catch {
      return;
    }

    const mlbId =
      extractMlbId(cleanUrl) ||
      `ML_${Buffer.from(cleanUrl).toString("hex").slice(0, 10)}`;

    if (seenIds.has(mlbId)) return;

    const currentPriceEl = card.find(ML_LISTA_SELECTORS.currentPriceContainer).first();
    const priceScope = currentPriceEl.length > 0 ? currentPriceEl : card;
    const price = parsePriceText(
      priceScope.find(ML_LISTA_SELECTORS.priceFraction).first().text(),
      priceScope.find(ML_LISTA_SELECTORS.priceCents).first().text()
    );

    const origEl = card.find(ML_LISTA_SELECTORS.originalPriceContainer).first();
    const originalPrice =
      origEl.length > 0
        ? parsePriceText(
            origEl.find(ML_LISTA_SELECTORS.priceFraction).first().text(),
            origEl.find(ML_LISTA_SELECTORS.priceCents).first().text()
          )
        : 0;

    const imgEl = card.find(ML_LISTA_SELECTORS.image).first();
    const image = normalizeImageUrl(imgEl.attr("data-src") || imgEl.attr("src"));

    const ratingText = card.find(ML_LISTA_SELECTORS.rating).first().text().trim();
    const ratingVal = Number.parseFloat(ratingText.replace(",", "."));
    const rating = Number.isFinite(ratingVal) ? ratingVal : 0;

    const salesText = card.find(ML_LISTA_SELECTORS.sales).first().text().trim();
    const sales = parseIntFromText(salesText);

    seenIds.add(mlbId);
    candidates.push({
      id: `ml:${mlbId}`,
      mlbId,
      platform: "mercadolivre",
      name: title,
      price,
      originalPrice: originalPrice > price ? originalPrice : 0,
      image,
      rawUrl: cleanUrl,
      rating,
      sales,
    });
  });

  if (candidates.length > 0) {
    return candidates;
  }

  // Fallback: inspect embedded JSON state if present
  const preloadedRaw = $("script#__PRELOADED_STATE__").html();
  if (preloadedRaw) {
    try {
      const state = JSON.parse(preloadedRaw) as {
        pageState?: { initialState?: { results?: MLApiSearchItem[] } };
      };
      const items = state.pageState?.initialState?.results ?? [];
      for (const item of items) {
        if (!item.id || !item.title || !item.permalink) continue;
        const cleanUrl = cleanMercadoLivreUrl(item.permalink);
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        const price = Number(item.price) || 0;
        const orig = Number(item.original_price) || 0;
        candidates.push({
          id: `ml:${item.id}`,
          mlbId: item.id,
          platform: "mercadolivre",
          name: item.title.trim(),
          price,
          originalPrice: orig > price ? orig : 0,
          image: normalizeImageUrl(item.thumbnail),
          rawUrl: cleanUrl,
          rating: Number(item.reviews?.rating_average) || 0,
          sales: Number(item.sold_quantity) || 0,
        });
      }
    } catch {
      // Ignore malformed embedded state
    }
  }

  return candidates;
}

/**
 * Isolated ML candidate search with automatic fallback chain:
 * 1. Public API: https://api.mercadolibre.com/sites/MLB/search
 *    (Empirical check on 2026-12-04: returned HTTP 403 forbidden without OAuth token)
 * 2. Listing page: https://lista.mercadolivre.com.br/{slug} parsed with cheerio
 *    (Empirical check on 2026-12-04: redirected to /gz/account-verification without cookies
 *     and /captcha/wall/web-risk-verification/logged with cookies)
 * 3. Graceful empty fallback + warning so Shopee results still work in auto mode.
 */
export async function fetchMLCandidates(
  term: string,
  sort: MLSortOption = "relevance",
  options: { httpClient?: AxiosInstance; session?: MercadoLivreSession } = {}
): Promise<MLSearchResult> {
  const http =
    options.httpClient ??
    axios.create({
      timeout: 12_000,
    });
  const timeoutMs = options.httpClient?.defaults?.timeout || 12_000;

  // Strategy 1: Public API
  let apiFailureReason = "";
  try {
    const apiUrl = new URL("https://api.mercadolibre.com/sites/MLB/search");
    apiUrl.searchParams.set("q", term);
    apiUrl.searchParams.set("limit", "40");
    if (sort === "price_asc") {
      apiUrl.searchParams.set("sort", "price_asc");
    }

    const apiResp = await http.get<MLApiSearchResponse>(apiUrl.toString(), {
      timeout: timeoutMs,
      headers: {
        "User-Agent": ML_DESKTOP_USER_AGENT,
        Accept: "application/json",
      },
      validateStatus: () => true,
    });

    if (apiResp.status === 200 && Array.isArray(apiResp.data?.results)) {
      const candidates: MLCandidate[] = [];
      const seen = new Set<string>();

      for (const item of apiResp.data.results) {
        if (!item.id || !item.title || !item.permalink) continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const price = Number(item.price) || 0;
        const orig = Number(item.original_price) || 0;
        candidates.push({
          id: `ml:${item.id}`,
          mlbId: item.id,
          platform: "mercadolivre",
          name: item.title.trim(),
          price,
          originalPrice: orig > price ? orig : 0,
          image: normalizeImageUrl(item.thumbnail),
          rawUrl: cleanMercadoLivreUrl(item.permalink),
          rating: Number(item.reviews?.rating_average) || 0,
          sales: Number(item.sold_quantity) || 0,
        });
      }

      if (candidates.length > 0) {
        return { candidates, strategyUsed: "api" };
      }
      apiFailureReason = "API retornou 0 resultados";
    } else {
      apiFailureReason = `API retornou HTTP ${apiResp.status}`;
    }
  } catch (err) {
    apiFailureReason = err instanceof Error ? err.message : "falha na API pública";
  }

  // Strategy 2: Listing HTML via cheerio
  let htmlFailureReason = "";
  try {
    const slug = slugifySearchTerm(term);
    const sortSuffix = sort === "price_asc" ? "_OrderId_PRICE" : "";
    const listaUrl = `https://lista.mercadolivre.com.br/${slug}${sortSuffix}`;

    const headers: Record<string, string> = {
      "User-Agent": ML_DESKTOP_USER_AGENT,
      "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    };

    const cookieHeader = options.session?.getCookieHeaderForHost(listaUrl);
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const htmlResp = await http.get<string>(listaUrl, {
      timeout: timeoutMs,
      maxRedirects: 5,
      headers,
      validateStatus: () => true,
    });

    const finalUrl =
      (htmlResp.request as { res?: { responseUrl?: string } } | undefined)?.res?.responseUrl ||
      listaUrl;

    if (
      /account-verification|\/captcha\/|web-risk-verification|\/login/i.test(finalUrl)
    ) {
      htmlFailureReason = "página de listagem exigiu verificação anti-bot/login";
    } else if (htmlResp.status >= 200 && htmlResp.status < 300 && typeof htmlResp.data === "string") {
      const parsed = parseMLListingHtml(htmlResp.data);
      if (parsed.length > 0) {
        return { candidates: parsed, strategyUsed: "html" };
      }
      htmlFailureReason = "nenhum card extraído do HTML da listagem";
    } else {
      htmlFailureReason = `listagem retornou HTTP ${htmlResp.status}`;
    }
  } catch (err) {
    htmlFailureReason = err instanceof Error ? err.message : "falha ao acessar listagem";
  }

  // Strategy 3: Empty + clear warning
  logEvent("warn", "Busca por texto no Mercado Livre falhou em todas as estratégias", {
    platform: "mercadolivre",
    detail: `${apiFailureReason}; ${htmlFailureReason}`,
  });

  return {
    candidates: [],
    strategyUsed: "none",
    warning: `Busca por texto no Mercado Livre indisponível no momento (${apiFailureReason}; ${htmlFailureReason}).`,
  };
}

export async function searchMLByText(
  term: string,
  session: MercadoLivreSession,
  tag: string,
  httpClient?: AxiosInstance,
  linkCache?: TtlCache<{ link: string; affiliate: boolean }>,
  limit = RESULT_COUNT
): Promise<{ items: WeightedProduct[]; warnings: string[] }> {
  const warnings: string[] = [];
  const searchRes = await fetchMLCandidates(term, "relevance", { httpClient, session });

  if (searchRes.warning) {
    warnings.push(searchRes.warning);
  }

  if (searchRes.candidates.length === 0) {
    return { items: [], warnings };
  }

  const selected = selectCandidates(searchRes.candidates, term, limit);
  const urlsToConvert = selected.map((s) => s.candidate.rawUrl);
  const batchResult = await createMLAffiliateLinks(
    urlsToConvert,
    tag,
    session,
    httpClient,
    linkCache
  );

  if (batchResult.warning) {
    warnings.push(batchResult.warning);
  }

  const items: WeightedProduct[] = selected.map((entry, idx) => {
    const conv = batchResult.results[idx];
    const product: Product = {
      id: entry.candidate.id,
      platform: "mercadolivre",
      name: entry.candidate.name,
      price: entry.candidate.price,
      originalPrice: entry.candidate.originalPrice,
      image: entry.candidate.image,
      link: conv?.link || entry.candidate.rawUrl,
      affiliate: conv?.affiliate ?? false,
      rating: entry.candidate.rating,
      sales: entry.candidate.sales,
      isCheapest: false,
    };
    return {
      product,
      weight: entry.finalWeight,
    };
  });

  return { items, warnings };
}

export async function searchMLByLink(
  inputUrl: string,
  session: MercadoLivreSession,
  tag: string,
  httpClient?: AxiosInstance,
  linkCache?: TtlCache<{ link: string; affiliate: boolean }>
): Promise<{ original: Product | null; products: Product[]; warnings: string[] }> {
  const warnings: string[] = [];
  const resolved = await resolveMercadoLivreUrl(inputUrl, httpClient);

  if (!resolved.isProduct) {
    const convRes = await createMLAffiliateLinks(
      [resolved.cleanUrl],
      tag,
      session,
      httpClient,
      linkCache
    );
    if (convRes.warning) warnings.push(convRes.warning);
    warnings.push(
      "O link informado não aponta para um produto específico; não foi possível buscar similares."
    );

    const conv = convRes.results[0];
    const original: Product = {
      id: resolved.details.id,
      platform: "mercadolivre",
      name: resolved.details.title,
      price: resolved.details.price,
      originalPrice: resolved.details.originalPrice,
      image: resolved.details.image,
      link: conv?.link || resolved.cleanUrl,
      affiliate: conv?.affiliate ?? false,
      rating: resolved.details.rating,
      sales: resolved.details.sales,
      isCheapest: false,
    };

    return { original, products: [], warnings };
  }

  // Search similars before converting so we can convert original + up to 9 similars in ONE createLink call
  const keyword = extractRelevantKeyword(resolved.details.title, 6);
  let selectedSimilars: ReturnType<typeof selectCandidates<MLCandidate>> = [];

  if (keyword) {
    const similarRes = await fetchMLCandidates(keyword, "relevance", { httpClient, session });
    if (similarRes.warning) {
      warnings.push(similarRes.warning);
    }
    const filtered = similarRes.candidates.filter(
      (c) =>
        c.mlbId !== resolved.details.mlbId &&
        c.rawUrl !== resolved.cleanUrl
    );
    selectedSimilars = selectCandidates(filtered, keyword, 9);
  }

  const allUrls = [resolved.cleanUrl, ...selectedSimilars.map((s) => s.candidate.rawUrl)];
  const batchResult = await createMLAffiliateLinks(
    allUrls,
    tag,
    session,
    httpClient,
    linkCache
  );
  if (batchResult.warning) {
    warnings.push(batchResult.warning);
  }

  const origConv = batchResult.results[0];
  const original: Product = {
    id: resolved.details.id,
    platform: "mercadolivre",
    name: resolved.details.title,
    price: resolved.details.price,
    originalPrice: resolved.details.originalPrice,
    image: resolved.details.image,
    link: origConv?.link || resolved.cleanUrl,
    affiliate: origConv?.affiliate ?? false,
    rating: resolved.details.rating,
    sales: resolved.details.sales,
    isCheapest: false,
  };

  const products: Product[] = selectedSimilars.map((entry, idx) => {
    const conv = batchResult.results[idx + 1];
    return {
      id: entry.candidate.id,
      platform: "mercadolivre",
      name: entry.candidate.name,
      price: entry.candidate.price,
      originalPrice: entry.candidate.originalPrice,
      image: entry.candidate.image,
      link: conv?.link || entry.candidate.rawUrl,
      affiliate: conv?.affiliate ?? false,
      rating: entry.candidate.rating,
      sales: entry.candidate.sales,
      isCheapest: false,
    };
  });

  markCheapest(products);
  return { original, products, warnings };
}
