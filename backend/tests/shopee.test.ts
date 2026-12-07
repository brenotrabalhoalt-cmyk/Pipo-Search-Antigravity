import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { AxiosInstance } from "axios";
import { TtlCache } from "../src/core/cache";
import { HttpError } from "../src/core/types";
import { ShopeeClient, signShopeePayload } from "../src/platforms/shopee/client";
import { extractShopeeIdsFromUrl, resolveShopeeUrl } from "../src/platforms/shopee/resolver";
import {
  fetchShopeeExactProduct,
  mapShopeeNodeToCandidate,
  searchShopeeByLink,
  searchShopeeByText,
} from "../src/platforms/shopee/search";

function makeMockShopeeNodes(count: number, prefix = "Tênis Nike") {
  return Array.from({ length: count }, (_, i) => ({
    itemId: String(10000 + i),
    shopId: String(500 + i),
    productName: `${prefix} Modelo ${i + 1} Único`,
    price: i === 0 ? "0" : String(100 + i * 15),
    priceMin: String(95 + i * 15),
    priceMax: String(180 + i * 15),
    historicalPrice: String(200 + i * 15),
    sales: String(10 + i * 120),
    ratingStar: "4.8",
    imageUrl: `https://cf.shopee.com.br/file/${i}.jpg`,
    offerLink: `https://s.shopee.com.br/offer${i}`,
    productLink: `https://shopee.com.br/product/${500 + i}/${10000 + i}`,
  }));
}

test("signShopeePayload computes exact SHA-256 signature", () => {
  const payload = JSON.stringify({ query: "{ ping }", variables: {} });
  const { timestamp, signature } = signShopeePayload("12345", "secretKey", payload, 1700000000);
  const expected = crypto
    .createHash("sha256")
    .update("123451700000000" + payload + "secretKey")
    .digest("hex");
  assert.equal(timestamp, 1700000000);
  assert.equal(signature, expected);
});

test("ShopeeClient uses GraphQL variables for special chars and never leaks secrets in errors", async () => {
  let capturedBody = "";
  const mockHttp = {
    post: async (_url: string, body: string) => {
      capturedBody = body;
      return {
        status: 200,
        data: {
          errors: [{ message: "Simulated GraphQL error" }],
        },
      };
    },
  } as unknown as AxiosInstance;

  const client = new ShopeeClient(
    { partnerId: "PID_123", partnerKey: "SUPER_SECRET_KEY_999" },
    mockHttp
  );

  await assert.rejects(
    () =>
      client.graphql("query($keyword: String) { productOfferV2(keyword: $keyword) { nodes { itemId } } }", {
        keyword: 'tênis "nike" \\ } \n quebra',
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(!err.message.includes("SUPER_SECRET_KEY_999"));
      assert.ok(err.message.includes("Simulated GraphQL error"));
      return true;
    }
  );

  const parsed = JSON.parse(capturedBody);
  assert.equal(parsed.variables.keyword, 'tênis "nike" \\ } \n quebra');
});

test("resolveShopeeUrl follows redirects on allowed Shopee domains and blocks evil redirects", async () => {
  const mockHttp = {
    get: async (url: string) => {
      if (url === "https://s.shopee.com.br/short1") {
        return { status: 302, headers: { location: "https://shp.ee/step2" } };
      }
      if (url === "https://shp.ee/step2") {
        return {
          status: 301,
          headers: { location: "https://shopee.com.br/Tenis-Nike-i.9876.54321" },
        };
      }
      if (url === "https://s.shopee.com.br/evil") {
        return { status: 302, headers: { location: "https://evil.example.com/steal" } };
      }
      return { status: 200, headers: {} };
    },
  } as unknown as AxiosInstance;

  const resolved = await resolveShopeeUrl("https://s.shopee.com.br/short1", mockHttp);
  assert.equal(resolved.shopId, "9876");
  assert.equal(resolved.itemId, "54321");

  await assert.rejects(
    () => resolveShopeeUrl("https://s.shopee.com.br/evil", mockHttp),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400
  );

  assert.deepEqual(extractShopeeIdsFromUrl("https://shopee.com.br/product/111/222"), {
    shopId: "111",
    itemId: "222",
  });
});

test("searchShopeeByLink returns original + 9 similars excluding original item", async () => {
  const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const similarNodes = makeMockShopeeNodes(12, "Tênis Nike");
  // Include original item inside similarNodes to verify it gets excluded
  similarNodes[0].itemId = "54321";
  similarNodes[0].shopId = "9876";

  const mockHttp = {
    get: async () => ({ status: 200, headers: {} }),
    post: async (_url: string, body: string) => {
      const parsed = JSON.parse(body);
      calls.push(parsed);

      if (parsed.query.includes("generateShortLink")) {
        const subIds: string[] = parsed.variables.subIds;
        assert.ok(subIds.length > 0 && subIds.length <= 5);
        return {
          status: 200,
          data: {
            data: {
              generateShortLink: {
                shortLink: `https://s.shopee.com.br/aff_${subIds.join("_")}`,
              },
            },
          },
        };
      }

      if (parsed.variables.itemId) {
        return {
          status: 200,
          data: {
            data: {
              productOfferV2: {
                nodes: [
                  {
                    itemId: "54321",
                    shopId: "9876",
                    productName: "Tênis Nike Revolution Original",
                    price: "249.90",
                    historicalPrice: "349.90",
                    sales: "500",
                    ratingStar: "4.9",
                    imageUrl: "https://cf.shopee.com.br/orig.jpg",
                    offerLink: "https://s.shopee.com.br/origOffer",
                  },
                ],
              },
            },
          },
        };
      }

      return {
        status: 200,
        data: { data: { productOfferV2: { nodes: similarNodes } } },
      };
    },
  } as unknown as AxiosInstance;

  const client = new ShopeeClient({ partnerId: "123", partnerKey: "key" }, mockHttp);
  const res = await searchShopeeByLink(
    "https://shopee.com.br/product/9876/54321",
    client,
    new TtlCache(60)
  );

  assert.ok(res.original);
  assert.equal(res.original.id, "shopee:9876_54321");
  assert.equal(res.original.affiliate, true);
  assert.equal(res.products.length, 9);
  assert.ok(res.products.every((p) => p.affiliate === true));
  assert.ok(res.products.every((p) => p.id !== "shopee:9876_54321"));
});

test("searchShopeeByText runs parallel queries, returns 10 items, and applies fallback per failing item", async () => {
  const nodes = makeMockShopeeNodes(15, "Tênis Nike");

  const mockHttp = {
    post: async (_url: string, body: string) => {
      const parsed = JSON.parse(body);
      if (parsed.query.includes("generateShortLink")) {
        // Fail conversion only for offer1
        if (parsed.variables.origin === "https://s.shopee.com.br/offer1") {
          return { status: 200, data: { errors: [{ message: "Shortlink fail" }] } };
        }
        return {
          status: 200,
          data: {
            data: {
              generateShortLink: {
                shortLink: `https://s.shopee.com.br/conv_${parsed.variables.origin.slice(-3)}`,
              },
            },
          },
        };
      }

      return {
        status: 200,
        data: { data: { productOfferV2: { nodes } } },
      };
    },
  } as unknown as AxiosInstance;

  const client = new ShopeeClient({ partnerId: "123", partnerKey: "key" }, mockHttp);
  const res = await searchShopeeByText("Tênis Nike", client, new TtlCache(60), 10);

  assert.equal(res.items.length, 10);
  const failedItem = res.items.find((i) => i.product.id === "shopee:501_10001");
  if (failedItem) {
    assert.equal(failedItem.product.affiliate, false);
    assert.equal(failedItem.product.link, "https://s.shopee.com.br/offer1");
  }
  const okItems = res.items.filter((i) => i.product.id !== "shopee:501_10001");
  assert.ok(okItems.every((i) => i.product.affiliate === true));
});

test("mapShopeeNodeToCandidate computes price and originalPrice from priceMin/priceDiscountRate and fetchShopeeExactProduct falls back to Int", async () => {
  const mapped = mapShopeeNodeToCandidate({
    itemId: "999",
    shopId: "111",
    productName: "Tênis Promo",
    priceMin: "80",
    priceMax: "120",
    priceDiscountRate: "20",
    sales: "150",
    ratingStar: "4.9",
    imageUrl: "https://cf.shopee.com.br/a.jpg",
    offerLink: "https://s.shopee.com.br/abc",
  });
  assert.ok(mapped);
  assert.equal(mapped.price, 80);
  assert.equal(mapped.originalPrice, 100);

  let callNum = 0;
  const mockHttp = {
    post: async (_url: string, body: string) => {
      callNum += 1;
      const parsed = JSON.parse(body);
      if (callNum === 1 && parsed.query.includes("Int64")) {
        return {
          status: 200,
          data: { errors: [{ message: "Variable $itemId of type Int64 used in position expecting type Int" }] },
        };
      }
      return {
        status: 200,
        data: {
          data: {
            productOfferV2: {
              nodes: [
                {
                  itemId: "999",
                  shopId: "111",
                  productName: "Tênis Promo",
                  priceMin: "80",
                  offerLink: "https://s.shopee.com.br/abc",
                },
              ],
            },
          },
        },
      };
    },
  } as unknown as AxiosInstance;

  const client = new ShopeeClient({ partnerId: "123", partnerKey: "key" }, mockHttp);
  const exact = await fetchShopeeExactProduct(client, "111", "999");
  assert.equal(callNum, 2);
  assert.ok(exact);
  assert.equal(exact.price, 80);
});
