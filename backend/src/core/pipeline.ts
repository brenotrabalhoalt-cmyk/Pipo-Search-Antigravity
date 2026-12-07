import { normalizeText, tokenize } from "./normalize";
import { PipelineCandidate, Product, RelevanceTier, SelectedCandidate } from "./types";

export const RESULT_COUNT = 10;
export const VARIATION_PREFIX_LENGTH = 30;

export const TIER_MULTIPLIER: Record<RelevanceTier, number> = {
  0: 4,
  1: 3,
  2: 2,
  3: 1,
  4: 0.5,
};

export function computeQualityWeight(candidate: {
  rating?: number;
  sales?: number;
  image?: string | null;
  price?: number;
}): number {
  let s = 1;
  const rating = Number(candidate.rating) || 0;
  const sales = Number(candidate.sales) || 0;
  const price = Number(candidate.price) || 0;

  if (rating > 0) {
    s += Math.min(rating, 5) * 4;
  } else {
    s -= 6;
  }

  if (sales >= 1000) {
    s += 22;
  } else if (sales >= 100) {
    s += 12;
  } else if (sales >= 10) {
    s += 4;
  } else {
    s -= 8;
  }

  if (!candidate.image) {
    s -= 30;
  }

  if (price > 0 && price < 3) {
    s -= 12;
  }

  return Math.max(s, 0.5);
}

export function assignTier(name: string, normTerm: string, tokens: string[]): RelevanceTier {
  const normName = normalizeText(name);
  if (normTerm && normName.startsWith(normTerm)) {
    return 0;
  }
  if (normTerm && normName.includes(normTerm)) {
    return 1;
  }
  if (tokens.length > 0) {
    if (tokens.every((token) => normName.includes(token))) {
      return 2;
    }
    if (tokens.some((token) => normName.includes(token))) {
      return 3;
    }
  }
  return 4;
}

interface EnrichedCandidate<T extends PipelineCandidate> {
  candidate: T;
  tier: RelevanceTier;
  qualityWeight: number;
  normPrefix: string;
}

/**
 * Removes variations of the same product using the first ~30 chars of the normalized name,
 * keeping only the candidate with the highest qualityWeight in each group.
 */
export function deduplicateVariations<T extends PipelineCandidate>(
  candidates: readonly T[],
  normTerm: string,
  tokens: string[]
): EnrichedCandidate<T>[] {
  const groups = new Map<string, EnrichedCandidate<T>>();

  for (const candidate of candidates) {
    const normName = normalizeText(candidate.name);
    const normPrefix = normName.slice(0, VARIATION_PREFIX_LENGTH) || candidate.id;
    const qualityWeight = computeQualityWeight(candidate);
    const tier = assignTier(candidate.name, normTerm, tokens);

    const existing = groups.get(normPrefix);
    if (!existing) {
      groups.set(normPrefix, { candidate, tier, qualityWeight, normPrefix });
      continue;
    }

    const isBetter =
      qualityWeight > existing.qualityWeight ||
      (qualityWeight === existing.qualityWeight && candidate.sales > existing.candidate.sales) ||
      (qualityWeight === existing.qualityWeight &&
        candidate.sales === existing.candidate.sales &&
        candidate.price > 0 &&
        (existing.candidate.price <= 0 || candidate.price < existing.candidate.price));

    if (isBetter) {
      groups.set(normPrefix, { candidate, tier, qualityWeight, normPrefix });
    }
  }

  return Array.from(groups.values());
}

/**
 * Efraimidis-Spirakis weighted sampling without replacement.
 * key = random()^(1 / weight); pick largest keys.
 */
function weightedSampleWithoutReplacement<T>(
  items: readonly { item: T; weight: number }[],
  count: number,
  rng: () => number
): T[] {
  if (count <= 0 || items.length === 0) return [];
  const scored = items.map((entry) => {
    const w = Math.max(entry.weight, 0.01);
    const u = Math.max(rng(), 1e-12);
    const key = Math.pow(u, 1 / w);
    return { item: entry.item, key };
  });

  scored.sort((a, b) => b.key - a.key);
  return scored.slice(0, count).map((s) => s.item);
}

/**
 * Full selection pipeline:
 * 1. Normalize term & tokens
 * 2. Deduplicate product variations (keeping highest qualityWeight)
 * 3. Reserve 2 guaranteed slots in the highest non-empty tier: cheapest (price > 0) and highest sales
 * 4. Fill remaining slots tier-by-tier via Efraimidis-Spirakis weighted sampling
 */
export function selectCandidates<T extends PipelineCandidate>(
  candidates: readonly T[],
  searchTerm: string,
  limit = RESULT_COUNT,
  rng: () => number = Math.random
): SelectedCandidate<T>[] {
  if (candidates.length === 0 || limit <= 0) return [];

  const normTerm = normalizeText(searchTerm);
  const tokens = tokenize(searchTerm);

  const unique = deduplicateVariations(candidates, normTerm, tokens);

  const buckets: Record<RelevanceTier, EnrichedCandidate<T>[]> = {
    0: [],
    1: [],
    2: [],
    3: [],
    4: [],
  };

  for (const entry of unique) {
    buckets[entry.tier].push(entry);
  }

  const selected: SelectedCandidate<T>[] = [];
  const selectedIds = new Set<string>();

  const pushEntry = (entry: EnrichedCandidate<T>): void => {
    if (selectedIds.has(entry.candidate.id) || selected.length >= limit) return;
    selectedIds.add(entry.candidate.id);
    selected.push({
      candidate: entry.candidate,
      tier: entry.tier,
      qualityWeight: entry.qualityWeight,
      finalWeight: entry.qualityWeight * TIER_MULTIPLIER[entry.tier],
    });
  };

  // Step 7.4: Conversion guarantees in the most relevant non-empty tier
  const tierOrder: RelevanceTier[] = [0, 1, 2, 3, 4];
  const topTier = tierOrder.find((t) => buckets[t].length > 0);

  if (topTier !== undefined) {
    const topBucket = buckets[topTier];

    // 1. Cheapest item with price > 0
    const priced = topBucket.filter((e) => e.candidate.price > 0);
    if (priced.length > 0) {
      priced.sort((a, b) => a.candidate.price - b.candidate.price);
      pushEntry(priced[0]);
    }

    // 2. Best-selling item (without repeating the cheapest item)
    const remainingTop = topBucket.filter((e) => !selectedIds.has(e.candidate.id));
    if (remainingTop.length > 0 && selected.length < limit) {
      remainingTop.sort((a, b) => {
        if (b.candidate.sales !== a.candidate.sales) {
          return b.candidate.sales - a.candidate.sales;
        }
        return b.qualityWeight - a.qualityWeight;
      });
      pushEntry(remainingTop[0]);
    }
  }

  // Step 7.6: Fill remaining slots tier-by-tier with weighted sampling
  for (const tier of tierOrder) {
    if (selected.length >= limit) break;
    const remainingInTier = buckets[tier].filter((e) => !selectedIds.has(e.candidate.id));
    if (remainingInTier.length === 0) continue;

    const needed = limit - selected.length;
    const weightedInput = remainingInTier.map((entry) => ({
      item: entry,
      weight: entry.qualityWeight * TIER_MULTIPLIER[tier],
    }));

    const picked = weightedSampleWithoutReplacement(weightedInput, needed, rng);
    for (const entry of picked) {
      pushEntry(entry);
    }
  }

  return selected;
}

/**
 * Marks exactly one item with isCheapest = true (lowest price > 0).
 */
export function markCheapest(products: Product[]): Product[] {
  let cheapestIdx = -1;
  let cheapestPrice = Infinity;

  for (let i = 0; i < products.length; i += 1) {
    products[i].isCheapest = false;
    const price = products[i].price;
    if (price > 0 && price < cheapestPrice) {
      cheapestPrice = price;
      cheapestIdx = i;
    }
  }

  if (cheapestIdx >= 0) {
    products[cheapestIdx].isCheapest = true;
  }

  return products;
}
