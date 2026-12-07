import express, { Express, NextFunction, Request, Response } from "express";
import path from "path";
import { AppConfig, loadConfig } from "./config";
import { logEvent } from "./core/logger";
import { createSearchHandler, SearchRouteDeps } from "./routes/search";
import { buildSearchDeps } from "./runtime";

export function createApp(
  config: AppConfig,
  overrides: Partial<SearchRouteDeps> = {}
): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));

  // Handle malformed JSON body cleanly without leaking stack trace
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && "body" in err) {
      res.status(400).json({ error: "Corpo da requisição JSON inválido." });
      return;
    }
    next(err);
  });

  const deps = buildSearchDeps(config, overrides);

  app.post("/api/search", createSearchHandler(deps));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      mlSessionAvailable: deps.mlSession.isAvailable(),
    });
  });

  // Serve only the frontend directory (secrets/ and backend/ are never exposed)
  const frontendDir = path.resolve(__dirname, "../../frontend");
  app.use(express.static(frontendDir));

  return app;
}

if (require.main === module) {
  try {
    const config = loadConfig();
    const app = createApp(config);
    app.listen(config.port, () => {
      logEvent("info", `Servidor iniciado na porta ${config.port}`);
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
