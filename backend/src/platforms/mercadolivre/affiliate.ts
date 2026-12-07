import axios, { AxiosInstance } from "axios";
import { TtlCache } from "../../core/cache";
import { logEvent } from "../../core/logger";
import { MercadoLivreSession } from "./session";

export const ML_LINKBUILDER_URL = "https://www.mercadolivre.com.br/afiliados/linkbuilder";
export const ML_CREATE_LINK_ENDPOINT =
  "https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/createLink";

export const ML_DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export const ML_BATCH_SIZE = 15;
const ML_CREATE_LINK_TIMEOUT_MS = 15_000;

interface CreateLinkUrlItem {
  created?: boolean;
  short_url?: string;
  long_url?: string;
  origin_url?: string;
  message?: string;
  error_code?: number;
}

interface CreateLinkResponse {
  status?: number;
  urls?: CreateLinkUrlItem[];
}

export interface MLConversionItem {
  originUrl: string;
  link: string;
  affiliate: boolean;
}

export interface MLBatchConversionResult {
  results: MLConversionItem[];
  warning?: string;
  sessionError: boolean;
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export async function createMLAffiliateLinks(
  urls: readonly string[],
  tag: string,
  session: MercadoLivreSession,
  httpClient?: AxiosInstance,
  linkCache?: TtlCache<{ link: string; affiliate: boolean }>
): Promise<MLBatchConversionResult> {
  if (urls.length === 0) {
    return { results: [], sessionError: false };
  }

  const finalResults: MLConversionItem[] = urls.map((u) => ({
    originUrl: u,
    link: u,
    affiliate: false,
  }));

  if (!session.isAvailable()) {
    return {
      results: finalResults,
      warning: "Conversão do Mercado Livre indisponível no momento (sessão inválida).",
      sessionError: true,
    };
  }

  // Check cache first for individual URLs
  const uncachedIndices: number[] = [];
  for (let i = 0; i < urls.length; i += 1) {
    const cacheKey = `ml:${tag}:${urls[i]}`;
    const cached = linkCache?.get(cacheKey);
    if (cached && cached.affiliate) {
      finalResults[i] = {
        originUrl: urls[i],
        link: cached.link,
        affiliate: true,
      };
    } else {
      uncachedIndices.push(i);
    }
  }

  if (uncachedIndices.length === 0) {
    return { results: finalResults, sessionError: false };
  }

  const http =
    httpClient ??
    axios.create({
      timeout: ML_CREATE_LINK_TIMEOUT_MS,
    });
  const timeoutMs = httpClient?.defaults?.timeout || ML_CREATE_LINK_TIMEOUT_MS;

  const batches = chunkArray(uncachedIndices, ML_BATCH_SIZE);
  let sessionError = false;
  let warning: string | undefined;

  for (const batchIndices of batches) {
    const batchUrls = batchIndices.map((idx) => urls[idx]);
    let cookieHeader = session.getCookieHeaderForHost(ML_CREATE_LINK_ENDPOINT);

    if (!cookieHeader) {
      sessionError = true;
      warning = "Conversão do Mercado Livre indisponível no momento (sessão inválida).";
      break;
    }

    const callCreateLink = async (cookie: string) =>
      http.post<CreateLinkResponse>(
        ML_CREATE_LINK_ENDPOINT,
        { urls: batchUrls, tag },
        {
          headers: {
            "content-type": "application/json",
            cookie,
            "user-agent": ML_DESKTOP_USER_AGENT,
            referer: ML_LINKBUILDER_URL,
            origin: "https://www.mercadolivre.com.br",
            accept: "application/json, text/plain, */*",
            "accept-language": "pt-BR,pt;q=0.9,en;q=0.8",
          },
          timeout: timeoutMs,
          validateStatus: () => true,
        }
      );

    try {
      let response = await callCreateLink(cookieHeader);

      if (response.status === 401 || response.status === 403) {
        // Reload session from disk once in case the owner updated secrets/mercadolivre.json
        const previousCookie = cookieHeader;
        session.loadFromDisk();
        const reloadedCookie = session.getCookieHeaderForHost(ML_CREATE_LINK_ENDPOINT);

        if (reloadedCookie && reloadedCookie !== previousCookie) {
          cookieHeader = reloadedCookie;
          response = await callCreateLink(cookieHeader);
        }
      }

      if (response.status === 401 || response.status === 403) {
        session.markSessionRejected(response.status);
        sessionError = true;
        warning = "Conversão do Mercado Livre indisponível no momento (sessão inválida).";
        break;
      }

      if (response.status < 200 || response.status >= 300) {
        logEvent("warn", `createLink do Mercado Livre retornou status ${response.status}`, {
          platform: "mercadolivre",
          status: response.status,
        });
        warning = "Não foi possível converter todos os links do Mercado Livre no momento.";
        continue;
      }

      const returnedUrls = response.data?.urls ?? [];
      for (let j = 0; j < batchIndices.length; j += 1) {
        const targetIdx = batchIndices[j];
        const originUrl = urls[targetIdx];

        // Match by index first and verify origin_url when available
        let entry = returnedUrls[j];
        if (entry?.origin_url && entry.origin_url !== originUrl) {
          const matched = returnedUrls.find((u) => u.origin_url === originUrl);
          if (matched) entry = matched;
        }

        if (entry && entry.created === true && typeof entry.short_url === "string" && entry.short_url) {
          const shortUrl = entry.short_url.trim();
          finalResults[targetIdx] = {
            originUrl,
            link: shortUrl,
            affiliate: true,
          };
          linkCache?.set(`ml:${tag}:${originUrl}`, { link: shortUrl, affiliate: true });
        }
      }
    } catch (err) {
      // Never include cookie header in error logs or messages
      logEvent("warn", "Falha de rede ao chamar createLink do Mercado Livre", {
        platform: "mercadolivre",
        error: err instanceof Error ? err.message : "Erro de rede",
      });
      warning = "Não foi possível converter todos os links do Mercado Livre no momento.";
    }
  }

  return { results: finalResults, warning, sessionError };
}
