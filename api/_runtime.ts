import { loadConfig } from "../backend/src/config";
import { createSearchHandler, SearchRouteDeps } from "../backend/src/routes/search";
import { buildSearchDeps } from "../backend/src/runtime";

interface WarmRuntime {
  deps: SearchRouteDeps;
  searchHandler: ReturnType<typeof createSearchHandler>;
}

let cachedRuntime: WarmRuntime | null = null;

export function getServerlessRuntime(): WarmRuntime {
  if (!cachedRuntime) {
    const config = loadConfig();
    const deps = buildSearchDeps(config);
    cachedRuntime = {
      deps,
      searchHandler: createSearchHandler(deps),
    };
  }
  return cachedRuntime;
}
