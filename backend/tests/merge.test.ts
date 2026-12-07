import assert from "node:assert/strict";
import test from "node:test";
import { mergePlatformProducts, WeightedProduct } from "../src/core/merge";

function makeWP(id: string, platform: "shopee" | "mercadolivre", price: number, weight: number): WeightedProduct {
  return {
    weight,
    product: {
      id,
      platform,
      name: `Produto ${id}`,
      price,
      originalPrice: 0,
      image: "https://img.example.com/1.jpg",
      link: `https://example.com/${id}`,
      affiliate: true,
      rating: 4.5,
      sales: 100,
      isCheapest: false,
    },
  };
}

test("mergePlatformProducts enforces min quota 4 per platform and recalculates isCheapest", () => {
  const shopee = Array.from({ length: 8 }, (_, i) =>
    makeWP(`s${i}`, "shopee", 100 + i * 10, 100 - i)
  );
  const ml = Array.from({ length: 8 }, (_, i) =>
    makeWP(`m${i}`, "mercadolivre", 50 + i * 20, 95 - i * 5)
  );

  const merged = mergePlatformProducts(shopee, ml, 10, 4);
  assert.equal(merged.length, 10);

  const shopeeCount = merged.filter((p) => p.platform === "shopee").length;
  const mlCount = merged.filter((p) => p.platform === "mercadolivre").length;
  assert.ok(shopeeCount >= 4);
  assert.ok(mlCount >= 4);

  const cheapestItems = merged.filter((p) => p.isCheapest);
  assert.equal(cheapestItems.length, 1);
  assert.equal(cheapestItems[0].id, "m0");
});

test("mergePlatformProducts fills up to 10 from the remaining platform when one has fewer than quota", () => {
  const shopee = Array.from({ length: 10 }, (_, i) =>
    makeWP(`s${i}`, "shopee", 90 + i, 50 - i)
  );
  const ml = [makeWP("m0", "mercadolivre", 70, 60)];

  const merged = mergePlatformProducts(shopee, ml, 10, 4);
  assert.equal(merged.length, 10);
  assert.equal(merged.filter((p) => p.platform === "shopee").length, 9);
  assert.equal(merged.filter((p) => p.platform === "mercadolivre").length, 1);
  assert.equal(merged.find((p) => p.isCheapest)?.id, "m0");
});
