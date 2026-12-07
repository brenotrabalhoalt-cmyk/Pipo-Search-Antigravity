import { markCheapest, RESULT_COUNT } from "./pipeline";
import { Product } from "./types";

export const PLATFORM_MIN_QUOTA = 4;

export interface WeightedProduct {
  product: Product;
  weight: number;
}

/**
 * Merges Shopee and Mercado Livre results for `platform: "auto"`:
 * - Guarantees up to `minQuota` (default 4) from each platform
 * - Fills remaining slots up to `limit` (default 10) by highest weight regardless of platform
 * - If one platform has fewer than `minQuota`, the other fills the gap
 * - Recalculates `isCheapest` on the final merged set
 */
export function mergePlatformProducts(
  shopeeItems: readonly WeightedProduct[],
  mlItems: readonly WeightedProduct[],
  limit = RESULT_COUNT,
  minQuota = PLATFORM_MIN_QUOTA
): Product[] {
  const selected: Product[] = [];
  const usedIds = new Set<string>();

  const shopeeQuota = shopeeItems.slice(0, minQuota);
  const mlQuota = mlItems.slice(0, minQuota);

  for (const item of shopeeQuota) {
    if (selected.length >= limit) break;
    if (!usedIds.has(item.product.id)) {
      usedIds.add(item.product.id);
      selected.push({ ...item.product, isCheapest: false });
    }
  }

  for (const item of mlQuota) {
    if (selected.length >= limit) break;
    if (!usedIds.has(item.product.id)) {
      usedIds.add(item.product.id);
      selected.push({ ...item.product, isCheapest: false });
    }
  }

  if (selected.length < limit) {
    const remainingPool = [...shopeeItems.slice(minQuota), ...mlItems.slice(minQuota)]
      .filter((item) => !usedIds.has(item.product.id))
      .sort((a, b) => b.weight - a.weight);

    for (const item of remainingPool) {
      if (selected.length >= limit) break;
      usedIds.add(item.product.id);
      selected.push({ ...item.product, isCheapest: false });
    }
  }

  return markCheapest(selected);
}
