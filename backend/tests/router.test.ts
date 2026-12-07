import assert from "node:assert/strict";
import test from "node:test";
import { assertAllowedPlatformUrl, parseSearchInput } from "../src/core/router";
import { HttpError } from "../src/core/types";

test("parseSearchInput classifies text queries and defaults platform to auto", () => {
  const res = parseSearchInput({ query: "  tênis nike  " });
  assert.equal(res.mode, "text");
  if (res.mode === "text") {
    assert.equal(res.term, "tênis nike");
    assert.equal(res.platform, "auto");
  }
});

test("parseSearchInput detects Shopee and ML URLs and ignores body platform", () => {
  const shopee = parseSearchInput({
    query: "olha https://s.shopee.com.br/AbCd123",
    platform: "mercadolivre",
  });
  assert.equal(shopee.mode, "link");
  assert.equal(shopee.platform, "shopee");

  const ml = parseSearchInput({
    query: "https://produto.mercadolivre.com.br/MLB-123456-tenis",
    platform: "shopee",
  });
  assert.equal(ml.mode, "link");
  assert.equal(ml.platform, "mercadolivre");

  const mlSec = parseSearchInput({
    query: "https://www.mercadolivre.com/sec/2AbCdEf",
  });
  assert.equal(mlSec.mode, "link");
  assert.equal(mlSec.platform, "mercadolivre");
});

test("parseSearchInput rejects disallowed domains and SSRF lookalikes with 400", () => {
  for (const badUrl of [
    "https://evil.com/produto",
    "https://shopee.com.br.evil.com/produto",
    "https://fake-mercadolivre.com.br/MLB-1",
    "http://127.0.0.1:3000/api/health",
  ]) {
    assert.throws(
      () => parseSearchInput({ query: badUrl }),
      (err: unknown) => err instanceof HttpError && err.statusCode === 400
    );
  }
});

test("assertAllowedPlatformUrl rejects redirects across disallowed hosts", () => {
  assert.throws(
    () => assertAllowedPlatformUrl("https://evil.com/redirect", "shopee"),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400
  );
  assert.throws(
    () => assertAllowedPlatformUrl("https://www.mercadolivre.com.br/item", "shopee"),
    (err: unknown) => err instanceof HttpError && err.statusCode === 400
  );
});

test("parseSearchInput validates empty and >500 char queries", () => {
  assert.throws(() => parseSearchInput({ query: "   " }), HttpError);
  assert.throws(() => parseSearchInput({ query: "a".repeat(501) }), HttpError);
});
