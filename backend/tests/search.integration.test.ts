import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { AxiosInstance } from "axios";
import { Express } from "express";
import { loadConfig } from "../src/config";
import { TtlCache } from "../src/core/cache";
import { RateLimiter } from "../src/core/rateLimit";
import { SearchResponse } from "../src/core/types";
import { MercadoLivreSession } from "../src/platforms/mercadolivre/session";
import { ShopeeClient } from "../src/platforms/shopee/client";
import { createSearchHandler } from "../src/routes/search";
import { buildSearchDeps } from "../src/runtime";
import { createApp } from "../src/server";

async function invokeApp(
  app: Express,
  opts: { method: string; url: string; body?: unknown; ip?: string }
): Promise<{ status: number; bodyText: string; json: () => unknown }> {
  const socket = new PassThrough() as unknown as http.IncomingMessage["socket"];
  Object.defineProperty(socket, "remoteAddress", { value: opts.ip ?? "127.0.0.1" });

  const req = new http.IncomingMessage(socket);
  req.method = opts.method;
  req.url = opts.url;
  req.headers = {};

  if (opts.body !== undefined) {
    const raw = Buffer.from(JSON.stringify(opts.body), "utf-8");
    req.headers["content-type"] = "application/json";
    req.headers["content-length"] = String(raw.length);
    req.push(raw);
  }
  req.push(null);

  const res = new http.ServerResponse(req);
  const chunks: Buffer[] = [];

  const origWrite = res.write.bind(res);
  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof res.write;

  await new Promise<void>((resolve) => {
    const origEnd = res.end.bind(res);
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== "function") {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const ret = (origEnd as (...args: unknown[]) => http.ServerResponse)(chunk, ...rest);
      resolve();
      return ret;
    }) as typeof res.end;

    app(req, res);
  });

  const bodyText = Buffer.concat(chunks).toString("utf-8");
  return {
    status: res.statusCode,
    bodyText,
    json: () => JSON.parse(bodyText),
  };
}

function buildMockShopeeClient(): ShopeeClient {
  const mockHttp = {
    post: async (_url: string, body: string) => {
      const parsed = JSON.parse(body);
      if (parsed.query.includes("generateShortLink")) {
        return {
          status: 200,
          data: { data: { generateShortLink: { shortLink: "https://s.shopee.com.br/mock_aff" } } },
        };
      }
      const nodes = Array.from({ length: 10 }, (_, i) => ({
        itemId: String(2000 + i),
        shopId: String(100 + i),
        productName: `Tênis Nike Shopee ${i + 1}`,
        price: String(110 + i * 10),
        sales: String(50 + i * 30),
        ratingStar: "4.8",
        imageUrl: "https://cf.shopee.com.br/img.jpg",
        offerLink: `https://s.shopee.com.br/o${i}`,
      }));
      return { status: 200, data: { data: { productOfferV2: { nodes } } } };
    },
  } as unknown as AxiosInstance;

  return new ShopeeClient({ partnerId: "test_id", partnerKey: "SECRET_SHOPEE_KEY" }, mockHttp);
}

test("POST /api/search handles auto merge, missing ML session, disallowed URLs, and rate limit", async () => {
  const mlHttp = {
    get: async (url: string) => {
      if (url.includes("api.mercadolibre.com")) {
        return {
          status: 200,
          data: {
            results: Array.from({ length: 8 }, (_, i) => ({
              id: `MLB${9000 + i}`,
              title: `Tênis Nike ML ${i + 1}`,
              price: 95 + i * 15,
              permalink: `https://www.mercadolivre.com.br/tenis-${i}/p/MLB${9000 + i}`,
              thumbnail: "https://http2.mlstatic.com/img.jpg",
              sold_quantity: 100 + i * 10,
              reviews: { rating_average: 4.9 },
            })),
          },
        };
      }
      return { status: 404, data: "" };
    },
  } as unknown as AxiosInstance;

  // Missing mercadolivre.json: server boots, ML degrades to affiliate: false + warning, Shopee works
  const app = createApp(
    {
      shopeePartnerId: "test_id",
      shopeePartnerKey: "SECRET_SHOPEE_KEY",
      mlAffiliateTag: "gruposrf",
      mlSessionFile: "C:/does-not-exist/mercadolivre.json",
      port: 0,
      cacheTtlSeconds: 300,
      rateLimitPerMinute: 4,
    },
    {
      shopeeClient: buildMockShopeeClient(),
      mlSession: new MercadoLivreSession("C:/does-not-exist/mercadolivre.json"),
      mlHttpClient: mlHttp,
      searchCache: new TtlCache<SearchResponse>(300),
      rateLimiter: new RateLimiter(4),
    }
  );

  // 1. Auto text search with missing ML session -> Shopee affiliate:true, ML affiliate:false + warning
  const res1 = await invokeApp(app, {
    method: "POST",
    url: "/api/search",
    body: { query: "tênis nike", platform: "auto" },
  });
  assert.equal(res1.status, 200);
  const data1 = res1.json() as SearchResponse;
  assert.equal(data1.mode, "text");
  assert.equal(data1.original, null);
  assert.equal(data1.products.length, 10);
  assert.ok(data1.products.filter((p) => p.platform === "shopee").length >= 4);
  assert.ok(data1.products.filter((p) => p.platform === "mercadolivre").length >= 4);
  assert.ok(data1.products.filter((p) => p.platform === "shopee").every((p) => p.affiliate === true));
  assert.ok(data1.products.filter((p) => p.platform === "mercadolivre").every((p) => p.affiliate === false));
  assert.equal(data1.products.filter((p) => p.isCheapest).length, 1);
  assert.ok(data1.warnings.some((w) => w.includes("sessão")));
  assert.ok(!res1.bodyText.includes("SECRET_SHOPEE_KEY"));

  // 2. Disallowed domain -> 400
  const res2 = await invokeApp(app, {
    method: "POST",
    url: "/api/search",
    body: { query: "https://amazon.com.br/produto/123" },
  });
  assert.equal(res2.status, 400);
  const data2 = res2.json() as { error: string };
  assert.ok(data2.error.toLowerCase().includes("não suportado"));

  // 3. Static secrets must NOT be served
  const resSecret = await invokeApp(app, {
    method: "GET",
    url: "/secrets/mercadolivre.json",
  });
  assert.equal(resSecret.status, 404);

  // 4. Rate limit (4 allowed, 5th returns 429)
  await invokeApp(app, { method: "POST", url: "/api/search", body: { query: "fone", platform: "shopee" } });
  await invokeApp(app, { method: "POST", url: "/api/search", body: { query: "mouse", platform: "shopee" } });
  const resRate = await invokeApp(app, {
    method: "POST",
    url: "/api/search",
    body: { query: "teclado", platform: "shopee" },
  });
  assert.equal(resRate.status, 429);
});

test("POST /api/search auto mode returns Shopee with warning if ML throws completely", async () => {
  const failingMlHttp = {
    get: async () => {
      throw new Error("Network down");
    },
  } as unknown as AxiosInstance;

  const app = createApp(
    {
      shopeePartnerId: "test_id",
      shopeePartnerKey: "SECRET_SHOPEE_KEY",
      mlAffiliateTag: "gruposrf",
      mlSessionFile: "C:/does-not-exist/mercadolivre.json",
      port: 0,
      cacheTtlSeconds: 300,
      rateLimitPerMinute: 20,
    },
    {
      shopeeClient: buildMockShopeeClient(),
      mlSession: new MercadoLivreSession("C:/does-not-exist/mercadolivre.json"),
      mlHttpClient: failingMlHttp,
    }
  );

  const res = await invokeApp(app, {
    method: "POST",
    url: "/api/search",
    body: { query: "tênis nike", platform: "auto" },
  });
  assert.equal(res.status, 200);
  const data = res.json() as SearchResponse;
  assert.equal(data.products.length, 10);
  assert.ok(data.products.every((p) => p.platform === "shopee"));
  assert.ok(data.warnings.length > 0);
});

test("loadConfig fails with clear error when Shopee credentials are missing", () => {
  const prevId = process.env.SHOPEE_PARTNER_ID;
  const prevKey = process.env.SHOPEE_PARTNER_KEY;
  delete process.env.SHOPEE_PARTNER_ID;
  delete process.env.SHOPEE_PARTNER_KEY;

  try {
    assert.throws(() => loadConfig("C:/non-existent-env/.env"), /SHOPEE_PARTNER_ID/);
  } finally {
    if (prevId !== undefined) process.env.SHOPEE_PARTNER_ID = prevId;
    if (prevKey !== undefined) process.env.SHOPEE_PARTNER_KEY = prevKey;
  }
});

test("Serverless handler works on raw Node IncomingMessage/ServerResponse with x-forwarded-for and ML_COOKIE_HEADER", async () => {
  const deps = buildSearchDeps(
    {
      shopeePartnerId: "test_id",
      shopeePartnerKey: "SECRET_SHOPEE_KEY",
      mlAffiliateTag: "gruposrf",
      mlSessionFile: "C:/does-not-exist/mercadolivre.json",
      mlCookieHeader: "ssid=ENV_TEST_COOKIE",
      port: 0,
      cacheTtlSeconds: 300,
      rateLimitPerMinute: 20,
      httpTimeoutMs: 7500,
    },
    {
      shopeeClient: buildMockShopeeClient(),
      mlHttpClient: {
        get: async () => ({ status: 403, data: { error: "forbidden" } }),
      } as unknown as AxiosInstance,
    }
  );

  assert.equal(deps.mlSession.isAvailable(), true);
  const handler = createSearchHandler(deps);

  const socket = new PassThrough() as unknown as http.IncomingMessage["socket"];
  const req = new http.IncomingMessage(socket);
  req.method = "POST";
  req.url = "/api/search";
  req.headers = { "x-forwarded-for": "203.0.113.10, 10.0.0.1" };
  const bodyObj = { query: "tênis nike", platform: "auto" };

  const res = new http.ServerResponse(req);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof res.write;

  await new Promise<void>((resolve) => {
    const origEnd = res.end.bind(res);
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== "function") {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const ret = (origEnd as (...args: unknown[]) => http.ServerResponse)(chunk, ...rest);
      resolve();
      return ret;
    }) as typeof res.end;

    void handler(Object.assign(req, { body: bodyObj }), res);
  });

  assert.equal(res.statusCode, 200);
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as SearchResponse;
  assert.equal(parsed.products.length, 10);
  assert.ok(parsed.products.every((p) => p.platform === "shopee"));
  assert.ok(parsed.warnings.length > 0);
});
