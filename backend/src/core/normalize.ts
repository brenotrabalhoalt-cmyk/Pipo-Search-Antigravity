const STOPWORDS = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "em",
  "na",
  "no",
  "nas",
  "nos",
  "para",
  "por",
  "com",
  "sem",
  "um",
  "uma",
  "uns",
  "umas",
  "ao",
  "aos",
  "as",
  "os",
  "ou",
]);

/**
 * Normalizes text for search matching and pipeline ranking:
 * lowercase, strip accents (NFD), replace punctuation with space, collapse spaces.
 */
export function normalizeText(text: string): string {
  if (!text || typeof text !== "string") return "";
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts meaningful tokens (2+ chars, excluding common short Portuguese stopwords).
 */
export function tokenize(text: string): string[] {
  const normalized = normalizeText(text);
  if (!normalized) return [];
  return normalized
    .split(" ")
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word));
}

/**
 * Sanitizes a Shopee subId:
 * - removes accents (NFD)
 * - keeps only [a-zA-Z0-9]
 * - max 50 chars
 * - never returns empty/null (falls back to "produto")
 */
export function slugifySubId(text: string, maxLen = 50): string {
  if (!text || typeof text !== "string") return "produto";
  const withoutAccents = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const alphanumeric = withoutAccents.replace(/[^a-zA-Z0-9]+/g, "");
  const sliced = alphanumeric.slice(0, maxLen);
  return sliced || "produto";
}

/**
 * Builds a clean ~6-word keyword from a product title for similar-item searches.
 */
export function extractRelevantKeyword(title: string, maxWords = 6): string {
  const tokens = tokenize(title);
  if (tokens.length > 0) {
    return tokens.slice(0, maxWords).join(" ");
  }
  const fallbackWords = normalizeText(title).split(" ").filter(Boolean);
  return fallbackWords.slice(0, maxWords).join(" ");
}

/**
 * Converts a search query into a hyphenated slug for ML listing URLs.
 */
export function slugifySearchTerm(term: string): string {
  const normalized = normalizeText(term);
  return normalized ? normalized.replace(/\s+/g, "-") : "ofertas";
}
