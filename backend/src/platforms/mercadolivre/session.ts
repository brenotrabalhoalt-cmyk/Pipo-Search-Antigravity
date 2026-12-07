import fs from "fs";
import { logEvent } from "../../core/logger";

export interface PlaywrightCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
}

interface StorageState {
  cookies?: PlaywrightCookie[];
  origins?: unknown[];
}

export interface MercadoLivreSessionOptions {
  filePath?: string;
  sessionJson?: string;
  cookieHeader?: string;
}

type SessionSource = "env_cookie" | "env_json" | "file";

const STAT_CHECK_INTERVAL_MS = 30_000;

export function extractValidMLCookieHeader(rawJson: string): {
  cookieHeader: string | null;
  count: number;
} {
  const parsed = JSON.parse(rawJson) as StorageState;
  const nowSeconds = Date.now() / 1000;

  const validCookies = (parsed.cookies ?? []).filter((cookie) => {
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string") {
      return false;
    }
    if (typeof cookie.domain !== "string" || !cookie.domain.includes("mercadolivre.com.br")) {
      return false;
    }
    // Keep session cookies (expires <= 0 / -1) and unexpired cookies
    if (typeof cookie.expires === "number" && cookie.expires > 0 && cookie.expires < nowSeconds) {
      return false;
    }
    return true;
  });

  if (validCookies.length === 0) {
    return { cookieHeader: null, count: 0 };
  }

  return {
    cookieHeader: validCookies.map((c) => `${c.name}=${c.value}`).join("; "),
    count: validCookies.length,
  };
}

export class MercadoLivreSession {
  private readonly filePath?: string;
  private readonly envSessionJson?: string;
  private readonly envCookieHeader?: string;
  private source: SessionSource = "file";
  private cookieHeader: string | null = null;
  private lastMtimeMs: number | null = null;
  private lastStatCheckAt = 0;
  private unavailableReason: string | null = null;

  constructor(options: string | MercadoLivreSessionOptions) {
    if (typeof options === "string") {
      this.filePath = options;
    } else {
      this.filePath = options.filePath;
      this.envSessionJson = options.sessionJson?.trim() || undefined;
      this.envCookieHeader = options.cookieHeader?.trim() || undefined;
    }
    this.loadFromSource();
  }

  loadFromSource(): boolean {
    if (this.envCookieHeader) {
      this.source = "env_cookie";
      this.cookieHeader = this.envCookieHeader;
      this.unavailableReason = null;
      logEvent("info", "Sessão do Mercado Livre carregada via ML_COOKIE_HEADER.", {
        platform: "mercadolivre",
      });
      return true;
    }

    if (this.envSessionJson) {
      this.source = "env_json";
      try {
        const { cookieHeader, count } = extractValidMLCookieHeader(this.envSessionJson);
        if (!cookieHeader) {
          this.cookieHeader = null;
          this.unavailableReason =
            "ML_SESSION_JSON sem cookies válidos para mercadolivre.com.br.";
          logEvent("warn", this.unavailableReason, { platform: "mercadolivre" });
          return false;
        }
        this.cookieHeader = cookieHeader;
        this.unavailableReason = null;
        logEvent("info", `Sessão do Mercado Livre carregada via ML_SESSION_JSON (${count} cookies válidos).`, {
          platform: "mercadolivre",
        });
        return true;
      } catch (err) {
        this.cookieHeader = null;
        this.unavailableReason = "ML_SESSION_JSON inválido. Conversão do ML desativada.";
        logEvent("warn", this.unavailableReason, {
          platform: "mercadolivre",
          error: err instanceof Error ? err.message : "Erro ao interpretar ML_SESSION_JSON",
        });
        return false;
      }
    }

    this.source = "file";
    return this.loadFromDisk();
  }

  loadFromDisk(): boolean {
    if (this.source !== "file") {
      return Boolean(this.cookieHeader);
    }

    try {
      if (!this.filePath || !fs.existsSync(this.filePath)) {
        this.cookieHeader = null;
        this.lastMtimeMs = null;
        this.unavailableReason =
          "Arquivo de sessão do Mercado Livre não encontrado. Conversão de links do ML desativada.";
        logEvent("warn", this.unavailableReason, {
          platform: "mercadolivre",
          detail:
            "Configure ML_SESSION_JSON / ML_COOKIE_HEADER ou coloque um storageState válido em ML_SESSION_FILE.",
        });
        return false;
      }

      const stat = fs.statSync(this.filePath);
      const raw = fs.readFileSync(this.filePath, "utf-8");
      const { cookieHeader, count } = extractValidMLCookieHeader(raw);

      this.lastMtimeMs = stat.mtimeMs;
      this.lastStatCheckAt = Date.now();

      if (!cookieHeader) {
        this.cookieHeader = null;
        this.unavailableReason =
          "Sessão do Mercado Livre sem cookies válidos para mercadolivre.com.br.";
        logEvent("warn", this.unavailableReason, {
          platform: "mercadolivre",
          detail: "Substitua secrets/mercadolivre.json por um arquivo de sessão novo.",
        });
        return false;
      }

      this.cookieHeader = cookieHeader;
      this.unavailableReason = null;
      logEvent("info", `Sessão do Mercado Livre carregada (${count} cookies válidos).`, {
        platform: "mercadolivre",
      });
      return true;
    } catch (err) {
      this.cookieHeader = null;
      this.unavailableReason =
        "Não foi possível ler o arquivo de sessão do Mercado Livre. Conversão do ML desativada.";
      logEvent("warn", this.unavailableReason, {
        platform: "mercadolivre",
        error: err instanceof Error ? err.message : "Erro ao carregar JSON de sessão",
      });
      return false;
    }
  }

  /**
   * Checks file mtime periodically when running from disk. No-op for env-based sessions.
   */
  refreshIfModified(): void {
    if (this.source !== "file" || !this.filePath) {
      return;
    }

    const now = Date.now();
    if (now - this.lastStatCheckAt < STAT_CHECK_INTERVAL_MS) {
      return;
    }
    this.lastStatCheckAt = now;

    try {
      if (!fs.existsSync(this.filePath)) {
        if (this.cookieHeader !== null) {
          this.loadFromDisk();
        }
        return;
      }
      const stat = fs.statSync(this.filePath);
      if (this.lastMtimeMs === null || stat.mtimeMs !== this.lastMtimeMs) {
        this.loadFromDisk();
      }
    } catch {
      // Keep current state on transient stat error
    }
  }

  isAvailable(): boolean {
    this.refreshIfModified();
    return Boolean(this.cookieHeader);
  }

  getUnavailableReason(): string | null {
    return this.unavailableReason;
  }

  /**
   * Returns cookies ONLY for *.mercadolivre.com.br hosts.
   */
  getCookieHeaderForHost(targetUrl: string): string | null {
    this.refreshIfModified();
    if (!this.cookieHeader) return null;

    try {
      const host = new URL(targetUrl).hostname.toLowerCase();
      if (host === "mercadolivre.com.br" || host.endsWith(".mercadolivre.com.br")) {
        return this.cookieHeader;
      }
    } catch {
      return null;
    }
    return null;
  }

  markSessionRejected(status: number): void {
    this.unavailableReason = `Sessão do Mercado Livre rejeitada (HTTP ${status}).`;
    logEvent("warn", `Sessão do Mercado Livre inválida ou expirada (status ${status}).`, {
      platform: "mercadolivre",
      status,
      detail:
        this.source === "file"
          ? "Substitua secrets/mercadolivre.json por um arquivo de sessão novo."
          : "Atualize a variável de ambiente de sessão do Mercado Livre com cookies novos.",
    });
  }
}
