import { IncomingMessage, ServerResponse } from "http";
import { logEvent, redactSecrets } from "../backend/src/core/logger";
import { sendJson } from "../backend/src/routes/search";
import { getServerlessRuntime } from "./_runtime";

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    sendJson(res, 405, { error: "Método não permitido. Use GET." });
    return;
  }

  try {
    const { deps } = getServerlessRuntime();
    sendJson(res, 200, {
      ok: true,
      mlSessionAvailable: deps.mlSession.isAvailable(),
    });
  } catch (err) {
    logEvent("error", "Falha de configuração em /api/health", {
      route: "/api/health",
      error: err instanceof Error ? redactSecrets(err.message) : "Erro de configuração",
    });
    sendJson(res, 500, {
      ok: false,
      error: "Configuração do servidor incompleta.",
    });
  }
}
