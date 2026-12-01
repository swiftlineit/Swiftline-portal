const REDACTED = "[redacted]";
const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_LENGTH = 2000;

/**
 * Metadata keys that must never reach the Activity API, a browser download, or
 * a support screen. Matching is done on the normalised key so `aadhaarNumber`,
 * `kyc_aadhaar`, and `Aadhaar` all follow the same rule.
 */
const secretKeyPatterns: RegExp[] = [
  /password/,
  /passcode/,
  /otp/,
  /secret/,
  /token/,
  /authorization/,
  /cookie/,
  /api[_-]?key/,
  /private[_-]?key/,
  /credential/,
  /aadhaar/,
  /aadhar/,
  /passport/,
  /voter/,
  /^pan$/,
  /pan[_-]?number/,
  /gstin/,
  /gst[_-]?number/,
  /registration[_-]?number/,
  /cin$/,
  /bank[_-]?account/,
  /account[_-]?number/,
  /ifsc/,
  /upi/,
  /vpa/,
  /card[_-]?number/,
  /card[_-]?cvv/,
  /cvv/,
  /razorpay/,
  /payment[_-]?id/,
  /refund[_-]?id/,
  /order[_-]?id/,
  /transaction[_-]?id/,
  /storage[_-]?key/,
  /signed[_-]?url/,
  /download[_-]?url/,
  /file[_-]?key/,
  /document[_-]?key/,
  /object[_-]?key/
];

function normalizedKey(key: string) {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function shouldRedact(key: string) {
  const normalized = normalizedKey(key);
  return secretKeyPatterns.some((pattern) => pattern.test(normalized));
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return String(value);
  if (depth >= MAX_DEPTH) return REDACTED;
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeValue(item, depth + 1, seen));
    }

    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(source).slice(0, MAX_OBJECT_KEYS)) {
      result[key] = shouldRedact(key) ? REDACTED : sanitizeValue(child, depth + 1, seen);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

/**
 * Removes credentials, identifiers, and storage coordinates from audit
 * metadata while keeping the operational facts an auditor needs: amounts,
 * statuses, methods, reasons, and timestamps.
 */
export function sanitizeAuditMetadata(metadata: unknown): Record<string, unknown> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};
  return sanitizeValue(metadata, 0, new WeakSet()) as Record<string, unknown>;
}
