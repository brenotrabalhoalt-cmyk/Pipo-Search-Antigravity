import { AxiosInstance } from "axios";
import { IncomingMessage, ServerResponse } from "http";
import { TtlCache } from "../core/cache";
import { logEvent, redactSecrets } from "../core/logger";
import { mergePlatformProducts, WeightedProduct } from "../core/merge";
import { normalizeText } from "../core/normalize";
import { markCheapest, RESULT_COUNT } from "../core/pipeline";
import { RateLimiter } from "../core/rateLimit";
import { parseSearchInput } from "../core/router";
import { HttpError, Product, SearchResponse } from "../core/types";
import { searchMLByLink, searchMLByText } from "../platforms/mercadolivre/search";
import { MercadoLivreSession } from "../platforms/mercadolivre/session";
import { AffiliateConversionResult } from "../platforms/shopee/affiliate";
import { ShopeeClient } from "../platforms/shopee/client";
import { searchShopeeByLink, searchShopeeByText } from "../platforms/shopee/search";

export interface SearchRouteDeps {
  shopeeClient: ShopeeClient;
  mlSession: MercadoLivreSession;
  mlAffiliateTag: string;
  mlHttpClient?: AxiosInstance;
  searchCache: TtlCache<SearchResponse>;
  linkCache: TtlCache<AffiliateConversionResult>;
  rateLimiter: RateLimiter;
  cacheTtlSeconds: number;
}

export interface SearchHttpRequest {
  ip?: string;
  body?: unknown;
  headers?: IncomingMessage["headers"];
  socket?: { remoteAddress?: string };
}

export interface SearchHttpResponse {
  statusCode?: number;
  setHeader: (name: string, value: string) => unknown;
  status?: (code: number) => { json: (body: unknown) => unknown };
  end: (chunk?: string) => unknown;
}

const DEGRADED_CACHE_TTL_SECONDS = 10;

function hasDegradedAffiliate(response: SearchResponse): boolean {
  if (response.original && !response.original.affiliate) return true;
  if (response.products.some((p) => !p.affiliate)) return true;
  return response.warnings.some((w) => /sess[ãa]o|indispon[íi]vel/i.test(w));
}

function dedupeWarnings(warnings: readonly string[]): string[] {
  return Array.from(new Set(warnings.filter((w) => w.trim().length > 0)));
}

function getClientIp(req: SearchHttpRequest): string {
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function parseBody(rawBody: unknown): unknown {
  if (typeof rawBody === "string") {
    try {
      return JSON.parse(rawBody);
    } catch {
      throw new HttpError(400, "Corpo da requisição JSON inválido.");
    }
  }
  return rawBody;
}

export function sendJson(res: SearchHttpResponse | ServerResponse, statusCode: number, body: unknown): void {
  const withStatus = res as SearchHttpResponse;
  if (typeof withStatus.status === "function") {
    const statusTarget = withStatus.status(statusCode);
    if (statusTarget && typeof statusTarget.json === "function") {
      statusTarget.json(body);
      return;
    }
  }

  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

export function createSearchHandler(deps: SearchRouteDeps) {
  return async function handleSearch(
    req: SearchHttpRequest,
    res: SearchHttpResponse | ServerResponse
  ): Promise<void> {
    const startMs = Date.now();
    const clientIp = getClientIp(req);
    let platformForLog = "unknown";

    try {
      const rateCheck = deps.rateLimiter.check(clientIp);
      if (!rateCheck.allowed) {
        res.setHeader("Retry-After", String(rateCheck.retryAfterSeconds));
        sendJson(res, 429, {
          error: "Muitas requisições em pouco tempo. Aguarde um minuto e tente novamente.",
        });
        logEvent("warn", "Rate limit excedido", {
          route: "/api/search",
          status: 429,
          durationMs: Date.now() - startMs,
        });
        return;
      }

      const parsed = parseSearchInput(parseBody(req.body));
      platformForLog = parsed.platform;

      const cacheKey =
        parsed.mode === "link"
          ? `link:${parsed.platform}:${parsed.url}`
          : `text:${parsed.platform}:${normalizeText(parsed.term)}`;

      const cached = deps.searchCache.get(cacheKey);
      if (cached) {
        const response: SearchResponse = {
          ...cached,
          query: parsed.rawQuery,
        };
        sendJson(res, 200, response);
        logEvent("info", "Busca atendida via cache", {
          route: "/api/search",
          platform: platformForLog,
          status: 200,
          durationMs: Date.now() - startMs,
        });
        return;
      }

      let original: Product | null = null;
      let products: Product[] = [];
      const warnings: string[] = [];

      if (parsed.mode === "link") {
        if (parsed.platform === "shopee") {
          const result = await searchShopeeByLink(parsed.url, deps.shopeeClient, deps.linkCache);
          original = result.original;
          products = result.products;
          warnings.push(...result.warnings);
        } else {
          const result = await searchMLByLink(
            parsed.url,
            deps.mlSession,
            deps.mlAffiliateTag,
            deps.mlHttpClient,
            deps.linkCache
          );
          original = result.original;
          products = result.products;
          warnings.push(...result.warnings);
        }
      } else {
        if (parsed.platform === "shopee") {
          const result = await searchShopeeByText(
            parsed.term,
            deps.shopeeClient,
            deps.linkCache,
            RESULT_COUNT
          );
          products = markCheapest(result.items.map((i) => i.product));
          warnings.push(...result.warnings);
        } else if (parsed.platform === "mercadolivre") {
          const result = await searchMLByText(
            parsed.term,
            deps.mlSession,
            deps.mlAffiliateTag,
            deps.mlHttpClient,
            deps.linkCache,
            RESULT_COUNT
          );
          products = markCheapest(result.items.map((i) => i.product));
          warnings.push(...result.warnings);
        } else {
          // platform === "auto": run both in parallel with partial-failure resilience
          const [shopeeRes, mlRes] = await Promise.allSettled([
            searchShopeeByText(parsed.term, deps.shopeeClient, deps.linkCache, RESULT_COUNT),
            searchMLByText(
              parsed.term,
              deps.mlSession,
              deps.mlAffiliateTag,
              deps.mlHttpClient,
              deps.linkCache,
              RESULT_COUNT
            ),
          ]);

          let shopeeItems: WeightedProduct[] = [];
          let mlItems: WeightedProduct[] = [];

          if (shopeeRes.status === "fulfilled") {
            shopeeItems = shopeeRes.value.items;
            warnings.push(...shopeeRes.value.warnings);
          } else {
            const rawErr =
              shopeeRes.reason instanceof Error
                ? shopeeRes.reason.message
                : String(shopeeRes.reason);
            const safeErr = redactSecrets(rawErr).slice(0, 180);
            logEvent("warn", "Shopee falhou na busca auto", {
              route: "/api/search",
              platform: "shopee",
              error: safeErr,
            });
            warnings.push(`Não foi possível buscar produtos na Shopee no momento (${safeErr}).`);
          }

          if (mlRes.status === "fulfilled") {
            mlItems = mlRes.value.items;
            warnings.push(...mlRes.value.warnings);
          } else {
            logEvent("warn", "Mercado Livre falhou na busca auto", {
              route: "/api/search",
              platform: "mercadolivre",
              error: mlRes.reason instanceof Error ? mlRes.reason.message : String(mlRes.reason),
            });
            warnings.push("Não foi possível buscar produtos no Mercado Livre no momento.");
          }

          if (shopeeRes.status === "rejected" && mlRes.status === "rejected") {
            throw new HttpError(
              500,
              "Não foi possível consultar nenhuma plataforma no momento. Tente novamente."
            );
          }

          products = mergePlatformProducts(shopeeItems, mlItems, RESULT_COUNT);
        }
      }

      const responseBody: SearchResponse = {
        query: parsed.rawQuery,
        mode: parsed.mode,
        original,
        products,
        warnings: dedupeWarnings(warnings),
      };

      const ttl = hasDegradedAffiliate(responseBody)
        ? Math.min(deps.cacheTtlSeconds, DEGRADED_CACHE_TTL_SECONDS)
        : deps.cacheTtlSeconds;

      deps.searchCache.set(cacheKey, responseBody, ttl);

      sendJson(res, 200, responseBody);
      logEvent("info", "Busca concluída", {
        route: "/api/search",
        platform: platformForLog,
        status: 200,
        durationMs: Date.now() - startMs,
      });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { error: redactSecrets(err.message) });
        logEvent("warn", "Erro de requisição na busca", {
          route: "/api/search",
          platform: platformForLog,
          status: err.statusCode,
          durationMs: Date.now() - startMs,
          error: err.message,
        });
        return;
      }

      const safeMessage = err instanceof Error ? redactSecrets(err.message) : "Erro desconhecido";
      logEvent("error", "Erro inesperado na busca", {
        route: "/api/search",
        platform: platformForLog,
        status: 500,
        durationMs: Date.now() - startMs,
        error: safeMessage,
      });

      sendJson(res, 500, {
        error: "Ocorreu um erro interno ao processar sua busca. Tente novamente.",
      });
    }
  };
}
