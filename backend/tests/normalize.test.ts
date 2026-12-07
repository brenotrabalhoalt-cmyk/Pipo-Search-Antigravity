import assert from "node:assert/strict";
import test from "node:test";
import {
  extractRelevantKeyword,
  normalizeText,
  slugifySearchTerm,
  slugifySubId,
  tokenize,
} from "../src/core/normalize";
import { sanitizeShopeeSubIds } from "../src/platforms/shopee/affiliate";

test("normalizeText strips accents, punctuation, and collapses spaces", () => {
  assert.equal(normalizeText("Tênis Nike — Masculino! 42"), "tenis nike masculino 42");
});

test("tokenize filters words shorter than 2 chars and short stopwords", () => {
  assert.deepEqual(tokenize("Capa de celular para o iPhone 15"), [
    "capa",
    "celular",
    "iphone",
    "15",
  ]);
});

test("slugifySubId removes accents, emojis, spaces, caps at 50, never empty", () => {
  assert.equal(slugifySubId("Tênis 🚀 Café com Leite!"), "TenisCafecomLeite");
  assert.equal(slugifySubId("🔥🔥🔥   !!!"), "produto");
  assert.equal(slugifySubId(""), "produto");
  const longText = "A".repeat(80);
  assert.equal(slugifySubId(longText).length, 50);
});

test("sanitizeShopeeSubIds enforces max 5 non-empty sanitized items", () => {
  const result = sanitizeShopeeSubIds([
    "Chat",
    "Tênis 🚀 Promoção",
    "   ",
    "Extra 1",
    "Extra 2",
    "Extra 3",
    "Extra 4",
  ]);
  assert.equal(result.length, 5);
  assert.deepEqual(result, ["Chat", "TenisPromocao", "Extra1", "Extra2", "Extra3"]);
  assert.deepEqual(sanitizeShopeeSubIds([]), ["gruposrf"]);
});

test("extractRelevantKeyword keeps up to 6 meaningful words", () => {
  assert.equal(
    extractRelevantKeyword("Tênis de Corrida Nike Revolution 7 Preto e Branco Masculino", 6),
    "tenis corrida nike revolution preto branco"
  );
});

test("slugifySearchTerm builds hyphenated ML listing slug", () => {
  assert.equal(slugifySearchTerm("Tênis Nike!"), "tenis-nike");
});
