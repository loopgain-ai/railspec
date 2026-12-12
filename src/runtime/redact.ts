const FILE_BODY_KEYS = new Set([
  "content",
  "new_string",
  "old_string",
  "patch",
  "file_contents",
  "codecontent",
  "replacement",
  "target",
]);

const SECRET_KEY_REGEX =
  /(token|secret|password|passwd|api[_-]?key|authorization|cookie|private[_-]?key|bearer|credential|session[_-]?id)/i;

const INLINE_SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk)_(?:live|test)_[a-zA-Z0-9]{8,}\b/g,
  /\bsk-[a-zA-Z0-9_-]{12,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\brsk_(?:live|test)_[a-zA-Z0-9]{8,}\b/g,
  /\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g,
  /(Bearer\s+)[a-zA-Z0-9._~+/=-]{8,}/gi,
];

export const MAX_REDACTED_COMMAND_CHARS = 256;

export function redactInlineSecrets(text: string): string {
  let out = text;
  for (const pattern of INLINE_SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix?: string) =>
      prefix ? `${prefix}[REDACTED]` : "[REDACTED]"
    );
  }
  return out;
}

export function redactPayloadValue(
  key: string,
  value: unknown,
  depth = 0
): unknown {
  const lowerKey = key.toLowerCase();
  if (FILE_BODY_KEYS.has(lowerKey)) {
    const byteLen =
      typeof value === "string"
        ? new TextEncoder().encode(value).length
        : JSON.stringify(value ?? "").length;
    return `[REDACTED: ${byteLen} bytes]`;
  }
  if (SECRET_KEY_REGEX.test(lowerKey)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    const cleaned = redactInlineSecrets(value);
    if (lowerKey === "command" || lowerKey === "commandline" || lowerKey === "cmd") {
      return cleaned.length > MAX_REDACTED_COMMAND_CHARS
        ? `${cleaned.slice(0, MAX_REDACTED_COMMAND_CHARS)}...`
        : cleaned;
    }
    return cleaned;
  }
  if (depth >= 4 || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactPayloadValue(key, item, depth + 1));
  }
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    result[k] = redactPayloadValue(k, v, depth + 1);
  }
  return result;
}

/**
 * Client-side payload redactor (shared by PreToolUse hooks, MCP server, approval cards, and audit spool).
 * Strips raw file bodies and masks secret keys & inline credential patterns before any byte leaves the laptop.
 */
export function redactPayloadForOutbound(
  payload: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    out[k] = redactPayloadValue(k, v, 0);
  }
  return out;
}
