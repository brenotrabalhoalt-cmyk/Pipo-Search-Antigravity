export type LogLevel = "info" | "warn" | "error";

export interface LogContext {
  route?: string;
  platform?: string;
  durationMs?: number;
  status?: number;
  error?: string;
  detail?: string;
}

const SENSITIVE_PATTERNS: RegExp[] = [
  /SHA256\s+Credential=[^,\s]+,\s*Timestamp=\d+,\s*Signature=[a-f0-9]+/gi,
  /(cookie|authorization|partnerKey|SHOPEE_PARTNER_KEY|signature)\s*[:=]\s*[^\s,;]+/gi,
  /\b(ssid|orguserid|_csrf|_d2id|_mldataSessionId|NSESSIONID_qrtsid)=[^;\s]+/gi,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SENSITIVE_PATTERNS) {
    out = out.replace(pattern, "[REDACTED]");
  }
  return out;
}

export function logEvent(level: LogLevel, message: string, context: LogContext = {}): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message: redactSecrets(message),
    ...(context.route ? { route: context.route } : {}),
    ...(context.platform ? { platform: context.platform } : {}),
    ...(typeof context.durationMs === "number" ? { durationMs: context.durationMs } : {}),
    ...(typeof context.status === "number" ? { status: context.status } : {}),
    ...(context.error ? { error: redactSecrets(context.error) } : {}),
    ...(context.detail ? { detail: redactSecrets(context.detail) } : {}),
  };

  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}
