import { z } from "zod";
import { HttpError, Platform, SearchPlatformOption } from "./types";

export const SHOPEE_ALLOWED_DOMAINS = ["shopee.com.br", "s.shopee.com.br", "shp.ee"] as const;
export const ML_ALLOWED_DOMAINS = ["mercadolivre.com.br", "meli.la", "mercadolivre.com"] as const;

export const searchRequestSchema = z.object({
  query: z
    .string({ required_error: "O campo query é obrigatório." })
    .trim()
    .min(1, "Informe um termo ou link para buscar.")
    .max(500, "A busca deve ter no máximo 500 caracteres."),
  platform: z.enum(["auto", "shopee", "mercadolivre"]).optional().default("auto"),
});

export type ParsedSearchInput =
  | {
      mode: "link";
      rawQuery: string;
      url: string;
      platform: Platform;
    }
  | {
      mode: "text";
      rawQuery: string;
      term: string;
      platform: SearchPlatformOption;
    };

export function isHostnameInAllowlist(hostname: string, allowlist: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  return allowlist.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function classifyUrlPlatform(rawUrl: string): Platform | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const host = parsed.hostname;
  if (isHostnameInAllowlist(host, SHOPEE_ALLOWED_DOMAINS)) {
    return "shopee";
  }
  if (isHostnameInAllowlist(host, ML_ALLOWED_DOMAINS)) {
    return "mercadolivre";
  }
  return null;
}

/**
 * Validates that a URL (including redirect targets) uses http(s) and belongs to the allowed domains.
 */
export function assertAllowedPlatformUrl(rawUrl: string, requiredPlatform?: Platform): Platform {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HttpError(400, "URL inválida.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "Apenas links http e https são suportados.");
  }

  const detected = classifyUrlPlatform(rawUrl);
  if (!detected) {
    throw new HttpError(
      400,
      "Link não suportado. Envie apenas links da Shopee ou do Mercado Livre."
    );
  }

  if (requiredPlatform && detected !== requiredPlatform) {
    throw new HttpError(
      400,
      `Redirecionamento para domínio não permitido para ${requiredPlatform}.`
    );
  }

  return detected;
}

function extractFirstHttpUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (!match) return null;
  // Trim trailing sentence punctuation such as ".", ",", ";", ")", "!" when pasted inline
  return match[0].replace(/[.,;!?)]+$/, "");
}

export function parseSearchInput(body: unknown): ParsedSearchInput {
  const parsed = searchRequestSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Requisição inválida.";
    throw new HttpError(400, firstIssue);
  }

  const { query, platform } = parsed.data;
  const extractedUrl = extractFirstHttpUrl(query);

  if (extractedUrl) {
    const detectedPlatform = assertAllowedPlatformUrl(extractedUrl);
    return {
      mode: "link",
      rawQuery: query,
      url: extractedUrl,
      platform: detectedPlatform,
    };
  }

  return {
    mode: "text",
    rawQuery: query,
    term: query,
    platform,
  };
}
