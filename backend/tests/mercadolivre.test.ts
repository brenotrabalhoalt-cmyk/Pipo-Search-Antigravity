import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AxiosInstance } from "axios";
import { TtlCache } from "../src/core/cache";
import { createMLAffiliateLinks } from "../src/platforms/mercadolivre/affiliate";
import {
  cleanMercadoLivreUrl,
  findSubtitleUrl,
  resolveMercadoLivreUrl,
} from "../src/platforms/mercadolivre/resolver";
import {
  fetchMLCandidates,
  parseMLListingHtml,
  searchMLByLink,
  searchMLByText,
} from "../src/platforms/mercadolivre/search";
import { MercadoLivreSession } from "../src/platforms/mercadolivre/session";

function createTempSessionFile(cookies: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-session-test-"));
  const filePath = path.join(dir, "mercadolivre.json");
  fs.writeFileSync(filePath, JSON.stringify({ cookies, origins: [] }), "utf-8");
  return filePath;
}

test("MercadoLivreSession handles missing file gracefully, filters domain/expiry, and guards host", () => {
  const missing = new MercadoLivreSession("C:/non-existent-path/ml.json");
  assert.equal(missing.isAvailable(), false);

  const nowSec = Math.floor(Date.now() / 1000);
  const filePath = createTempSessionFile([
    { name: "ssid", value: "SECRET_SESSION_VAL", domain: ".mercadolivre.com.br", expires: nowSec + 3600 },
    { name: "_csrf", value: "CSRF_TOK", domain: "www.mercadolivre.com.br", expires: -1 },
    { name: "expired", value: "OLD_VAL", domain: ".mercadolivre.com.br", expires: nowSec - 100 },
    { name: "other", value: "GOOGLE_VAL", domain: ".google.com", expires: nowSec + 3600 },
  ]);

  const session = new MercadoLivreSession(filePath);
  assert.equal(session.isAvailable(), true);
  const mlHeader = session.getCookieHeaderForHost("https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/createLink");
  assert.ok(mlHeader?.includes("ssid=SECRET_SESSION_VAL"));
  assert.ok(mlHeader?.includes("_csrf=CSRF_TOK"));
  assert.ok(!mlHeader?.includes("OLD_VAL"));
  assert.ok(!mlHeader?.includes("GOOGLE_VAL"));

  // Must NEVER send cookies to non-mercadolivre.com.br hosts
  assert.equal(session.getCookieHeaderForHost("https://evil.com/steal"), null);
  assert.equal(session.getCookieHeaderForHost("https://meli.la/abc"), null);
});

test("MercadoLivreSession supports ML_SESSION_JSON and ML_COOKIE_HEADER without disk files", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const jsonSession = new MercadoLivreSession({
    sessionJson: JSON.stringify({
      cookies: [
        { name: "ssid", value: "ENV_JSON_COOKIE", domain: ".mercadolivre.com.br", expires: nowSec + 3600 },
        { name: "expired", value: "OLD", domain: ".mercadolivre.com.br", expires: nowSec - 10 },
      ],
    }),
  });
  assert.equal(jsonSession.isAvailable(), true);
  assert.equal(
    jsonSession.getCookieHeaderForHost("https://www.mercadolivre.com.br/afiliados"),
    "ssid=ENV_JSON_COOKIE"
  );

  const directCookieSession = new MercadoLivreSession({
    cookieHeader: "ssid=DIRECT_ENV_COOKIE; _csrf=ABC",
  });
  assert.equal(directCookieSession.isAvailable(), true);
  assert.equal(
    directCookieSession.getCookieHeaderForHost("https://www.mercadolivre.com.br/afiliados"),
    "ssid=DIRECT_ENV_COOKIE; _csrf=ABC"
  );
  assert.equal(directCookieSession.getCookieHeaderForHost("https://evil.com"), null);
});

test("cleanMercadoLivreUrl strips tracking params and fragment while preserving wid/sku/pdp_filters", () => {
  const dirty =
    "https://www.mercadolivre.com.br/tenis-nike/p/MLB12345?matt_tool=999&utm_source=ig&tracking_id=abc&wid=MLB999&sku=42&pdp_filters=item_id:MLB999#reviews";
  const cleaned = cleanMercadoLivreUrl(dirty);
  assert.equal(
    cleaned,
    "https://www.mercadolivre.com.br/tenis-nike/p/MLB12345?wid=MLB999&sku=42&pdp_filters=item_id%3AMLB999"
  );
});

test("resolveMercadoLivreUrl resolves meli.la action button landing page", async () => {
  const mockHttp = {
    get: async (url: string) => {
      if (url === "https://meli.la/1AbCd") {
        return {
          status: 302,
          headers: { location: "https://www.mercadolivre.com.br/sec/landing123" },
        };
      }
      if (url.includes("/sec/landing123")) {
        return {
          status: 200,
          headers: {},
          data: `<html><body><a class="poly-component__link poly-component__link--action-link" href="https://produto.mercadolivre.com.br/MLB-555666-tenis-nike?matt_tool=123">Ver produto</a></body></html>`,
        };
      }
      return {
        status: 200,
        headers: {},
        data: `<html><head><meta property="og:image" content="https://http2.mlstatic.com/img.jpg"></head><body><h1 class="ui-pdp-title">Tênis Nike Revolution 7</h1><div class="ui-pdp-price__second-line"><span class="andes-money-amount__fraction">279</span><span class="andes-money-amount__cents">90</span></div></body></html>`,
      };
    },
  } as unknown as AxiosInstance;

  const resolved = await resolveMercadoLivreUrl("https://meli.la/1AbCd", mockHttp);
  assert.equal(resolved.isProduct, true);
  assert.equal(resolved.cleanUrl, "https://produto.mercadolivre.com.br/MLB-555666-tenis-nike");
  assert.equal(resolved.details.title, "Tênis Nike Revolution 7");
  assert.equal(resolved.details.price, 279.9);
  assert.equal(resolved.details.mlbId, "MLB555666");
});

test("resolveMercadoLivreUrl resolves /social/ page via social/tabs API", async () => {
  let calledSocialApi = "";
  const mockHttp = {
    get: async (url: string) => {
      if (url.includes("/social/ofertas-nike")) {
        return { status: 200, headers: {}, data: "<html><body>Social page</body></html>" };
      }
      if (url.includes("/api/home/recommendations/social/tabs")) {
        calledSocialApi = url;
        return {
          status: 200,
          data: {
            tabs: [{ items: [{ subtitle: { url: "https://www.mercadolivre.com.br/tenis-nike-air/p/MLB888999?utm_source=x" } }] }],
          },
        };
      }
      return {
        status: 200,
        headers: {},
        data: `<html><body><h1 class="ui-pdp-title">Tênis Nike Air Max</h1></body></html>`,
      };
    },
  } as unknown as AxiosInstance;

  assert.equal(
    findSubtitleUrl({ a: [{ subtitle: { url: "https://mercadolivre.com.br/x" } }] }),
    "https://mercadolivre.com.br/x"
  );

  const resolved = await resolveMercadoLivreUrl(
    "https://www.mercadolivre.com.br/social/ofertas-nike?forceInApp=true",
    mockHttp
  );
  assert.ok(calledSocialApi.includes("sub_path=ofertas-nike"));
  assert.ok(calledSocialApi.includes("landingId=social"));
  assert.ok(calledSocialApi.includes("source=affiliate-profile"));
  assert.equal(resolved.isProduct, true);
  assert.equal(resolved.details.mlbId, "MLB888999");
  assert.equal(resolved.cleanUrl, "https://www.mercadolivre.com.br/tenis-nike-air/p/MLB888999");
});

test("createMLAffiliateLinks batches URLs and handles 401/403 without leaking cookies", async () => {
  const filePath = createTempSessionFile([
    { name: "ssid", value: "TOP_SECRET_ML_COOKIE_XYZ", domain: ".mercadolivre.com.br", expires: -1 },
  ]);
  const session = new MercadoLivreSession(filePath);

  // Success batch test
  let postCount = 0;
  const okHttp = {
    post: async (_url: string, body: { urls: string[]; tag: string }) => {
      postCount += 1;
      return {
        status: 200,
        data: {
          urls: body.urls.map((u, idx) => ({
            created: idx !== 1,
            short_url: idx !== 1 ? `https://meli.la/short_${idx}` : undefined,
            origin_url: u,
          })),
        },
      };
    },
  } as unknown as AxiosInstance;

  const okRes = await createMLAffiliateLinks(
    ["https://www.mercadolivre.com.br/p/MLB1", "https://www.mercadolivre.com.br/p/MLB2"],
    "gruposrf",
    session,
    okHttp,
    new TtlCache(60)
  );
  assert.equal(postCount, 1);
  assert.equal(okRes.results[0].affiliate, true);
  assert.equal(okRes.results[0].link, "https://meli.la/short_0");
  assert.equal(okRes.results[1].affiliate, false);
  assert.equal(okRes.results[1].link, "https://www.mercadolivre.com.br/p/MLB2");

  // 401 session failure test
  const failHttp = {
    post: async () => ({ status: 401, data: { message: "Unauthorized" } }),
  } as unknown as AxiosInstance;

  const failRes = await createMLAffiliateLinks(
    ["https://www.mercadolivre.com.br/p/MLB3"],
    "gruposrf",
    session,
    failHttp,
    new TtlCache(60)
  );
  assert.equal(failRes.sessionError, true);
  assert.equal(failRes.results[0].affiliate, false);
  assert.ok(failRes.warning && !failRes.warning.includes("TOP_SECRET_ML_COOKIE_XYZ"));
});

test("parseMLListingHtml & searchMLByText parse cards and convert 10 items in one createLink call", async () => {
  const cardsHtml = Array.from({ length: 12 }, (_, i) => `
    <li class="ui-search-layout__item">
      <div class="poly-card">
        <img class="poly-component__picture" src="https://http2.mlstatic.com/img${i}.jpg" />
        <a class="poly-component__title" href="https://www.mercadolivre.com.br/tenis-nike-${i}/p/MLB100${i}?matt_tool=99">Tênis Nike Modelo ${i}</a>
        <div class="poly-price__current">
          <span class="andes-money-amount__fraction">${150 + i * 10}</span>
          <span class="andes-money-amount__cents">90</span>
        </div>
        <span class="poly-reviews__rating">4.8</span>
        <span class="poly-reviews__total">(${100 + i * 20})</span>
      </div>
    </li>
  `).join("");

  const parsedCards = parseMLListingHtml(`<ul>${cardsHtml}</ul>`);
  assert.equal(parsedCards.length, 12);
  assert.equal(parsedCards[0].price, 150.9);

  const filePath = createTempSessionFile([
    { name: "ssid", value: "VALID", domain: ".mercadolivre.com.br", expires: -1 },
  ]);
  const session = new MercadoLivreSession(filePath);

  let createLinkCalls = 0;
  const mockHttp = {
    get: async (url: string) => {
      if (url.includes("api.mercadolibre.com")) {
        return { status: 403, data: { error: "forbidden" } };
      }
      return { status: 200, data: `<ul>${cardsHtml}</ul>` };
    },
    post: async (_url: string, body: { urls: string[] }) => {
      createLinkCalls += 1;
      return {
        status: 200,
        data: {
          urls: body.urls.map((u, i) => ({
            created: true,
            short_url: `https://meli.la/item_${i}`,
            origin_url: u,
          })),
        },
      };
    },
  } as unknown as AxiosInstance;

  const textRes = await searchMLByText("tênis nike", session, "gruposrf", mockHttp, new TtlCache(60), 10);
  assert.equal(textRes.items.length, 10);
  assert.equal(createLinkCalls, 1);
  assert.ok(textRes.items.every((item) => item.product.affiliate === true));
});

test("fetchMLCandidates falls back cleanly when both API and listing HTML are blocked", async () => {
  const mockHttp = {
    get: async (url: string) => {
      if (url.includes("api.mercadolibre.com")) {
        return { status: 403, data: { error: "forbidden" } };
      }
      return {
        status: 200,
        data: "<html>verification</html>",
        request: { res: { responseUrl: "https://www.mercadolivre.com.br/gz/account-verification" } },
      };
    },
  } as unknown as AxiosInstance;

  const res = await fetchMLCandidates("tênis nike", "relevance", { httpClient: mockHttp });
  assert.equal(res.candidates.length, 0);
  assert.equal(res.strategyUsed, "none");
  assert.ok(res.warning && res.warning.includes("indisponível"));
});

test("searchMLByLink returns single non-product item with warning when link is a listing", async () => {
  const filePath = createTempSessionFile([
    { name: "ssid", value: "VALID", domain: ".mercadolivre.com.br", expires: -1 },
  ]);
  const session = new MercadoLivreSession(filePath);

  const mockHttp = {
    get: async () => ({
      status: 200,
      headers: {},
      data: `<html><head><meta property="og:title" content="Ofertas do Dia | MercadoLivre"></head><body><div class="ui-search-results"></div></body></html>`,
    }),
    post: async (_url: string, body: { urls: string[] }) => ({
      status: 200,
      data: {
        urls: body.urls.map((u) => ({ created: true, short_url: "https://meli.la/ofertas", origin_url: u })),
      },
    }),
  } as unknown as AxiosInstance;

  const res = await searchMLByLink("https://www.mercadolivre.com.br/ofertas", session, "gruposrf", mockHttp);
  assert.ok(res.original);
  assert.equal(res.products.length, 0);
  assert.ok(res.warnings.some((w) => w.includes("similares")));
});
