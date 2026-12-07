import axios, { AxiosInstance } from "axios";
import crypto from "crypto";
import { redactSecrets } from "../../core/logger";

export const SHOPEE_API_URL = "https://open-api.affiliate.shopee.com.br/graphql";
const SHOPEE_TIMEOUT_MS = 12_000;

export interface ShopeeCredentials {
  partnerId: string;
  partnerKey: string;
  timeoutMs?: number;
}

export interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message?: string; extensions?: unknown }>;
}

export function signShopeePayload(
  partnerId: string,
  partnerKey: string,
  payloadString: string,
  timestampSeconds?: number
): { timestamp: number; signature: string } {
  const timestamp = timestampSeconds ?? Math.floor(Date.now() / 1000);
  const base = partnerId + String(timestamp) + payloadString + partnerKey;
  const signature = crypto.createHash("sha256").update(base).digest("hex");
  return { timestamp, signature };
}

export class ShopeeClient {
  private readonly partnerId: string;
  private readonly partnerKey: string;
  private readonly timeoutMs: number;
  private readonly http: AxiosInstance;

  constructor(credentials: ShopeeCredentials, httpClient?: AxiosInstance) {
    this.partnerId = credentials.partnerId;
    this.partnerKey = credentials.partnerKey;
    this.timeoutMs = credentials.timeoutMs ?? SHOPEE_TIMEOUT_MS;
    this.http =
      httpClient ??
      axios.create({
        timeout: this.timeoutMs,
      });
  }

  getHttpClient(): AxiosInstance {
    return this.http;
  }

  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    // Must be serialized once and sent identically to what was signed
    const payloadString = JSON.stringify({ query, variables });
    const { timestamp, signature } = signShopeePayload(
      this.partnerId,
      this.partnerKey,
      payloadString
    );

    const response = await this.http.post<GraphQLResponse<T>>(SHOPEE_API_URL, payloadString, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `SHA256 Credential=${this.partnerId}, Timestamp=${timestamp}, Signature=${signature}`,
      },
      timeout: this.timeoutMs,
      validateStatus: () => true,
    });

    if (response.status >= 400) {
      const apiMsg =
        response.data?.errors?.map((e) => e.message).filter(Boolean).join("; ") ||
        `HTTP ${response.status}`;
      throw new Error(redactSecrets(`Shopee API retornou erro: ${apiMsg}`));
    }

    if (response.data?.errors?.length) {
      const messages = response.data.errors
        .map((e) => e.message || JSON.stringify(e))
        .join("; ");
      throw new Error(redactSecrets(`Shopee API retornou erro: ${messages}`));
    }

    if (!response.data?.data) {
      throw new Error("Shopee API retornou resposta sem campo data.");
    }

    return response.data.data;
  }
}
