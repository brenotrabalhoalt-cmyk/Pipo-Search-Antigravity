import assert from "node:assert/strict";
import test from "node:test";
import {
  assignTier,
  computeQualityWeight,
  markCheapest,
  selectCandidates,
} from "../src/core/pipeline";
import { PipelineCandidate, Product } from "../src/core/types";

function makeCandidate(overrides: Partial<PipelineCandidate> & { id: string; name: string }): PipelineCandidate {
  return {
    platform: "shopee",
    price: 100,
    originalPrice: 150,
    image: "https://img.example.com/a.jpg",
    rawUrl: `https://shopee.com.br/product/1/${overrides.id}`,
    rating: 4.8,
    sales: 200,
    ...overrides,
  };
}

test("assignTier classifies tiers 0..4 accurately", () => {
  const normTerm = "tenis nike";
  const tokens = ["tenis", "nike"];
  assert.equal(assignTier("Tênis Nike Revolution 7", normTerm, tokens), 0);
  assert.equal(assignTier("Promoção Tênis Nike Corrida", normTerm, tokens), 1);
  assert.equal(assignTier("Nike Corrida Tênis Masculino", normTerm, tokens), 2);
  assert.equal(assignTier("Meia Nike Esportiva", normTerm, tokens), 3);
  assert.equal(assignTier("Fone Bluetooth TWS", normTerm, tokens), 4);
});

test("computeQualityWeight follows exact scoring formula and floor 0.5", () => {
  // rating 5 (+20), sales 1000 (+22), has image (0), price 100 (0) => 1 + 20 + 22 = 43
  assert.equal(computeQualityWeight({ rating: 5, sales: 1000, image: "x", price: 100 }), 43);
  // no rating (-6), sales 0 (-8), no image (-30), price 2 (-12) => floored to 0.5
  assert.equal(computeQualityWeight({ rating: 0, sales: 0, image: null, price: 2 }), 0.5);
});

test("selectCandidates deduplicates variations, guarantees cheapest and best-seller in top tier, and returns 10", () => {
  const candidates: PipelineCandidate[] = [
    // Variation duplicates (first 30 chars identical normalized)
    makeCandidate({ id: "dup1", name: "Tênis Nike Revolution 7 Masculino Preto", price: 250, sales: 50, rating: 4.0 }),
    makeCandidate({ id: "dup2", name: "Tênis Nike Revolution 7 Masculino Azul", price: 240, sales: 1500, rating: 4.9 }),
    // Cheapest in Tier 0
    makeCandidate({ id: "cheap0", name: "Tênis Nike Downshifter 12 Original", price: 120, sales: 80, rating: 4.7 }),
    // Price 0 should not steal cheapest guarantee
    makeCandidate({ id: "zero0", name: "Tênis Nike Air Max Sem Preço", price: 0, sales: 10, rating: 4.5 }),
    // More Tier 0 and Tier 1..3 candidates
    makeCandidate({ id: "t0_a", name: "Tênis Nike Pegasus 40 Running", price: 400, sales: 300 }),
    makeCandidate({ id: "t0_b", name: "Tênis Nike Court Vision Low", price: 320, sales: 250 }),
    makeCandidate({ id: "t1_a", name: "Oferta Tênis Nike Zoom Fly", price: 500, sales: 600 }),
    makeCandidate({ id: "t2_a", name: "Nike Masculino Esportivo Tênis", price: 199, sales: 90 }),
    makeCandidate({ id: "t2_b", name: "Nike Infantil Conforto Tênis", price: 149, sales: 120 }),
    makeCandidate({ id: "t3_a", name: "Meia Nike Cano Alto Pack", price: 49, sales: 500 }),
    makeCandidate({ id: "t3_b", name: "Boné Nike Dri-Fit Preto", price: 89, sales: 210 }),
    makeCandidate({ id: "t4_a", name: "Mochila Esportiva Preta", price: 99, sales: 40 }),
  ];

  // Deterministic RNG
  let seed = 0.5;
  const rng = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const selected = selectCandidates(candidates, "tênis nike", 10, rng);
  assert.equal(selected.length, 10);

  const ids = selected.map((s) => s.candidate.id);
  // dup1 should be dropped in favor of higher-quality dup2
  assert.ok(!ids.includes("dup1"));
  assert.ok(ids.includes("dup2"));
  // Cheapest positive-price item in Tier 0 and best-seller in Tier 0 must be present
  assert.ok(ids.includes("cheap0"));
  assert.ok(ids.includes("dup2"));
  // No duplicate IDs
  assert.equal(new Set(ids).size, 10);
});

test("markCheapest marks exactly one item with lowest positive price", () => {
  const products: Product[] = [
    { id: "1", platform: "shopee", name: "A", price: 0, originalPrice: 0, image: null, link: "u", affiliate: true, rating: 0, sales: 0, isCheapest: false },
    { id: "2", platform: "shopee", name: "B", price: 80, originalPrice: 0, image: null, link: "u", affiliate: true, rating: 0, sales: 0, isCheapest: true },
    { id: "3", platform: "mercadolivre", name: "C", price: 45, originalPrice: 0, image: null, link: "u", affiliate: true, rating: 0, sales: 0, isCheapest: false },
  ];

  markCheapest(products);
  assert.deepEqual(
    products.map((p) => p.isCheapest),
    [false, false, true]
  );
});
