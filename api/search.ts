import { IncomingMessage, ServerResponse } from "http";
import { logEvent, redactSecrets } from "../backend/src/core/logger";
import { SearchHttpRequest, sendJson } from "../backend/src/routes/search";
import { getServerlessRuntime } from "./_runtime";

type ServerlessRequest = IncomingMessage & SearchHttpRequest;

async function ensureBodyParsed(req: ServerlessRequest): Promise<void> {
  if (req.body !== undefined) return;
  if (req.readableEnded) return;

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const maxBytes = 32 * 1024;

  await new Promise<void>((resolve, reject) => {
    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve());
    req.on("error", (err) => reject(err));
  });

  if (chunks.length > 0) {
    req.body = Buffer.concat(chunks).toString("utf-8");
  }
}

export default async function handler(req: ServerlessRequest, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { error: "Método não permitido. Use POST." });
    return;
  }

  try {
    await ensureBodyParsed(req);
  } catch (err) {
    const msg =
      err instanceof Error && err.message === "BODY_TOO_LARGE"
        ? "Corpo da requisição muito grande."
        : "Erro ao ler o corpo da requisição.";
    sendJson(res, 400, { error: msg });
    return;
  }

  let runtime: ReturnType<typeof getServerlessRuntime>;
  try {
    runtime = getServerlessRuntime();
  } catch (err) {
    logEvent("error", "Falha de configuração no runtime serverless", {
      route: "/api/search",
      error: err instanceof Error ? redactSecrets(err.message) : "Erro de configuração",
    });
    sendJson(res, 500, {
      error: "Configuração do servidor incompleta. Verifique as variáveis de ambiente.",
    });
    return;
  }

  await runtime.searchHandler(req, res);
}
