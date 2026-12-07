export type Platform = "shopee" | "mercadolivre";
export type SearchPlatformOption = "auto" | Platform;

export interface Product {
  id: string;
  platform: Platform;
  name: string;
  price: number;
  originalPrice: number;
  image: string | null;
  link: string;
  affiliate: boolean;
  rating: number;
  sales: number;
  isCheapest: boolean;
}

export interface SearchResponse {
  query: string;
  mode: "link" | "text";
  original: Product | null;
  products: Product[];
  warnings: string[];
}

export interface PipelineCandidate {
  id: string;
  platform: Platform;
  name: string;
  price: number;
  originalPrice: number;
  image: string | null;
  rawUrl: string;
  rating: number;
  sales: number;
}

export type RelevanceTier = 0 | 1 | 2 | 3 | 4;

export interface SelectedCandidate<T extends PipelineCandidate = PipelineCandidate> {
  candidate: T;
  tier: RelevanceTier;
  qualityWeight: number;
  finalWeight: number;
}

export class HttpError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.name = "HttpError";
  }
}
