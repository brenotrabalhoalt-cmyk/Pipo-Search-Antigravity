import axios, { AxiosInstance } from "axios";
import * as cheerio from "cheerio";
import { assertAllowedPlatformUrl } from "../../core/router";
import { HttpError } from "../../core/types";
import { ML_DESKTOP_USER_AGENT } from "./affiliate";

const MAX_REDIRECTS = 5;
const RESOLVE_TIMEOUT_MS = 12_000;

/**
 * Editable selectors for intermediate landing pages (e.g. meli.la single-offer pages).
 * If Mercado Livre changes button classes, update this list.
 */
export const ML_ACTION_LINK_SELECTORS: readonly string[] = [
  "a.poly-component__link.poly-component__link--action-link",
  "a.poly-component__link--action-link",
  "a[class*='action-link']",
  ".ui-recommendations-card a[href*='mercadolivre.com.br']",
];

/**
 * Known third-party affiliate/tracking query parameters removed before link conversion.
 * Item/variant parameters (wid, sku, pdp_filters, item_id) are preserved.
 */
export const ML_TRACKING_QUERY_PARAMS = new Set([
  "tracking_id",
  "ref",
  "forceinapp",
  "gid",
  "polycard_client",
  "reco_id",
  "c_id",
  "c_uid",
  "deal_print_id",
  "promotion_type",
  "position",
  "search_layout",
  "type",
  "sid",
  "fbclid",
  "gclid",
  "is_advertising",
  "searchVariation",
]);

const ML_PRESERVED_PARAMS = new Set(["wid", "sku", "pdp_filters", "item_id"]);

export function cleanMercadoLivreUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";

  const keysToDelete: string[] = [];
  parsed.searchParams.forEach((_, key) => {
    const lower = key.toLowerCase();
    if (ML_PRESERVED_PARAMS.has(lower)) return;
    if (
      lower.startsWith("matt_") ||
      lower.startsWith("utm_") ||
      ML_TRACKING_QUERY_PARAMS.has(lower) ||
      ML_TRACKING_QUERY_PARAMS.has(key)
    ) {
      keysToDelete.push(key);
    }
  });

  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }

  return parsed.toString();
}

export function findSubtitleUrl(obj: unknown): string | null {
  if (!obj || typeof obj !== "object") return null;

  const record = obj as Record<string, unknown>;
  if (
    record.subtitle &&
    typeof record.subtitle === "object" &&
    typeof (record.subtitle as Record<string, unknown>).url === "string"
  ) {
    return (record.subtitle as Record<string, string>).url;
  }

  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findSubtitleUrl(item);
      if (found) return found;
    }
    return null;
  }

  for (const value of Object.values(record)) {
    const found = findSubtitleUrl(value);
    if (found) return found;
  }

  return null;
}

export async function fetchWithSafeMLRedirects(
  startUrl: string,
  httpClient?: AxiosInstance,
  extraHeaders: Record<string, string> = {}
): Promise<{ finalUrl: string; html: string; status: number }> {
  const http =
    httpClient ??
    axios.create({
      timeout: RESOLVE_TIMEOUT_MS,
    });
  const timeoutMs = httpClient?.defaults?.timeout || RESOLVE_TIMEOUT_MS;

  let currentUrl = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertAllowedPlatformUrl(currentUrl, "mercadolivre");

    const response = await http.get<string>(currentUrl, {
      maxRedirects: 0,
      timeout: timeoutMs,
      headers: {
        "User-Agent": ML_DESKTOP_USER_AGENT,
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        ...extraHeaders,
      },
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const locationHeader = response.headers?.location as string | undefined;
    if (response.status >= 300 && response.status < 400 && locationHeader) {
      if (hop === MAX_REDIRECTS) {
        throw new HttpError(400, "Muitos redirecionamentos ao resolver o link do Mercado Livre.");
      }
      const nextUrl = new URL(locationHeader, currentUrl).toString();
      assertAllowedPlatformUrl(nextUrl, "mercadolivre");
      currentUrl = nextUrl;
      continue;
    }

    const responseUrl =
      (response.request as { res?: { responseUrl?: string } } | undefined)?.res?.responseUrl ||
      currentUrl;
    assertAllowedPlatformUrl(responseUrl, "mercadolivre");

    return {
      finalUrl: responseUrl,
      html: typeof response.data === "string" ? response.data : "",
      status: response.status,
    };
  }

  throw new HttpError(400, "Não foi possível resolver os redirecionamentos do Mercado Livre.");
}

export function extractActionLinkFromHtml(html: string, baseUrl: string): string | null {
  const $ = cheerio.load(html);
  for (const selector of ML_ACTION_LINK_SELECTORS) {
    const href = $(selector).first().attr("href");
    if (href && href.trim()) {
      return new URL(href.trim(), baseUrl).toString();
    }
  }
  return null;
}

export function extractMlbId(url: string, html?: string): string | null {
  const urlMatch = url.match(/MLB-?(\d+)/i);
  if (urlMatch) return `MLB${urlMatch[1]}`;

  if (html) {
    const htmlMatch = html.match(/"item_id"\s*:\s*"(MLB\d+)"/i) || html.match(/MLB(\d{7,})/);
    if (htmlMatch) {
      return htmlMatch[1].startsWith("MLB") ? htmlMatch[1] : `MLB${htmlMatch[1]}`;
    }
  }

  return null;
}

export function isMercadoLivreProductPage(url: string, html: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname;

    if (/\/MLB-?\d+/i.test(path) || /\/p\/MLB\d+/i.test(path)) {
      return true;
    }
    if (host.startsWith("produto.") && /MLB/i.test(path)) {
      return true;
    }
  } catch {
    return false;
  }

  if (html) {
    const $ = cheerio.load(html);
    if ($("h1.ui-pdp-title").length > 0) {
      return true;
    }
  }

  return false;
}

function parseBrazilianPrice(fractionText: string, centsText = ""): number {
  const cleanFraction = fractionText.replace(/[^\d]/g, "");
  if (!cleanFraction) return 0;
  const cleanCents = centsText.replace(/[^\d]/g, "");
  const combined = cleanCents ? `${cleanFraction}.${cleanCents}` : cleanFraction;
  const parsed = Number.parseFloat(combined);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseSalesCount(text: string): number {
  if (!text) return 0;
  const normalized = text.toLowerCase().trim();
  const milMatch = normalized.match(/(\d+(?:[.,]\d+)?)\s*mil/);
  if (milMatch) {
    const base = Number.parseFloat(milMatch[1].replace(",", "."));
    return Number.isFinite(base) ? Math.round(base * 1000) : 0;
  }
  const numMatch = normalized.match(/(\d+(?:\.\d+)?)/);
  if (numMatch) {
    const parsed = Number.parseInt(numMatch[1].replace(/\./g, ""), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function titleFromSlug(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const candidate =
      segments.find((s) => !/^MLB-?\d+/i.test(s) && s !== "p" && s !== "social") ||
      segments[0] ||
      "";
    const cleaned = decodeURIComponent(candidate)
      .replace(/^MLB-?\d+-/i, "")
      .replace(/-/g, " ")
      .trim();
    return cleaned || "Produto Mercado Livre";
  } catch {
    return "Produto Mercado Livre";
  }
}

export interface ExtractedMLProduct {
  id: string;
  mlbId: string | null;
  title: string;
  price: number;
  originalPrice: number;
  image: string | null;
  rating: number;
  sales: number;
  cleanUrl: string;
}

export function extractMLProductDetails(html: string, rawUrl: string): ExtractedMLProduct {
  const cleanUrl = cleanMercadoLivreUrl(rawUrl);
  const $ = cheerio.load(html || "");

  const h1Title = $("h1.ui-pdp-title").first().text().trim();
  const ogTitle = $('meta[property="og:title"]').attr("content")?.trim() ?? "";
  const cleanedOgTitle = ogTitle.replace(/\s*\|\s*Mercado\s*Livre.*$/i, "").trim();
  const title = h1Title || cleanedOgTitle || titleFromSlug(cleanUrl);

  const image =
    $('meta[property="og:image"]').attr("content")?.trim() ||
    $("img.ui-pdp-image").first().attr("src")?.trim() ||
    $("img.ui-pdp-image").first().attr("data-src")?.trim() ||
    null;

  // Price: prefer second-line current price, then meta[itemprop=price]
  let price = 0;
  const priceContainer = $(".ui-pdp-price__second-line").first();
  if (priceContainer.length > 0) {
    const frac = priceContainer.find(".andes-money-amount__fraction").first().text();
    const cents = priceContainer.find(".andes-money-amount__cents").first().text();
    price = parseBrazilianPrice(frac, cents);
  }
  if (price === 0) {
    const metaPrice = $('meta[itemprop="price"]').attr("content");
    if (metaPrice) {
      const parsed = Number.parseFloat(metaPrice);
      if (Number.isFinite(parsed)) price = parsed;
    }
  }
  if (price === 0) {
    const frac = $(".andes-money-amount__fraction").first().text();
    const cents = $(".andes-money-amount__cents").first().text();
    price = parseBrazilianPrice(frac, cents);
  }

  let originalPrice = 0;
  const origContainer = $(".ui-pdp-price__original-value").first();
  if (origContainer.length > 0) {
    const frac = origContainer.find(".andes-money-amount__fraction").first().text();
    const cents = origContainer.find(".andes-money-amount__cents").first().text();
    originalPrice = parseBrazilianPrice(frac, cents);
  }

  const ratingText = $("span.ui-pdp-review__rating").first().text().trim();
  const ratingParsed = Number.parseFloat(ratingText.replace(",", "."));
  const rating = Number.isFinite(ratingParsed) ? ratingParsed : 0;

  const subtitleText = $("span.ui-pdp-subtitle").first().text().trim();
  const sales = parseSalesCount(subtitleText);

  const mlbId = extractMlbId(cleanUrl, html);
  const id = mlbId
    ? `ml:${mlbId}`
    : `ml:${Buffer.from(cleanUrl).toString("hex").slice(0, 12)}`;

  return {
    id,
    mlbId,
    title,
    price,
    originalPrice: originalPrice > price ? originalPrice : 0,
    image,
    rating,
    sales,
    cleanUrl,
  };
}

export interface ResolvedMLTarget {
  cleanUrl: string;
  html: string;
  isProduct: boolean;
  details: ExtractedMLProduct;
}

export async function resolveMercadoLivreUrl(
  inputUrl: string,
  httpClient?: AxiosInstance
): Promise<ResolvedMLTarget> {
  const http =
    httpClient ??
    axios.create({
      timeout: RESOLVE_TIMEOUT_MS,
    });

  const inputHostname = new URL(inputUrl).hostname.toLowerCase();
  const startedAsShortLink = inputHostname === "meli.la" || inputHostname.endsWith(".meli.la");

  let { finalUrl, html } = await fetchWithSafeMLRedirects(inputUrl, http);
  let parsedFinal = new URL(finalUrl);

  // Case (c): /social/ coupon or recommendation page
  if (parsedFinal.pathname.startsWith("/social/")) {
    const api = new URL("https://www.mercadolivre.com.br/api/home/recommendations/social/tabs");
    parsedFinal.searchParams.forEach((value, key) => {
      api.searchParams.set(key, value);
    });
    api.searchParams.set("device", "desktop");
    api.searchParams.set("domain", "https://www.mercadolivre.com.br");
    api.searchParams.set("sub_path", parsedFinal.pathname.replace(/^\/social\//, ""));
    api.searchParams.set("landingId", "social");
    api.searchParams.set("source", "affiliate-profile");

    const timeoutMs = httpClient?.defaults?.timeout || RESOLVE_TIMEOUT_MS;
    const apiResp = await http.get(api.toString(), {
      timeout: timeoutMs,
      headers: {
        "User-Agent": ML_DESKTOP_USER_AGENT,
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        Accept: "application/json",
        Referer: finalUrl,
      },
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const subtitleUrl = findSubtitleUrl(apiResp.data);
    if (!subtitleUrl) {
      throw new HttpError(400, "Não encontrei subtitle.url na resposta da API do Mercado Livre.");
    }

    const resolvedTarget = new URL(subtitleUrl, "https://www.mercadolivre.com.br").toString();
    assertAllowedPlatformUrl(resolvedTarget, "mercadolivre");

    const followed = await fetchWithSafeMLRedirects(resolvedTarget, http);
    finalUrl = followed.finalUrl;
    html = followed.html;
    parsedFinal = new URL(finalUrl);
  }

  // If already a product page, skip action button search
  if (isMercadoLivreProductPage(finalUrl, html)) {
    const details = extractMLProductDetails(html, finalUrl);
    return { cleanUrl: details.cleanUrl, html, isProduct: true, details };
  }

  // Case (b): intermediate landing page with action link button
  const actionHref = extractActionLinkFromHtml(html, finalUrl);
  if (actionHref) {
    assertAllowedPlatformUrl(actionHref, "mercadolivre");
    const productPage = await fetchWithSafeMLRedirects(actionHref, http);
    const isProduct = isMercadoLivreProductPage(productPage.finalUrl, productPage.html);
    const details = extractMLProductDetails(productPage.html, productPage.finalUrl);
    return { cleanUrl: details.cleanUrl, html: productPage.html, isProduct, details };
  }

  // Distinguish broken short-link landing page (e.g. meli.la whose button selector changed)
  // vs generic non-product page (listing, offers, aggregated coupons)
  const looksLikeListingOrOffers =
    parsedFinal.hostname.startsWith("lista.") ||
    /\/(ofertas|cupons|lista)/i.test(parsedFinal.pathname) ||
    html.includes("ui-search-results");

  if (startedAsShortLink && !looksLikeListingOrOffers) {
    throw new HttpError(
      400,
      `Não encontrei o botão de ação (${ML_ACTION_LINK_SELECTORS[0]}) na página: ${finalUrl}. ` +
        "Possíveis causas: mudou a classe do botão ou a página exige JS para renderizar."
    );
  }

  const details = extractMLProductDetails(html, finalUrl);
  return { cleanUrl: details.cleanUrl, html, isProduct: false, details };
}
