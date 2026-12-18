import {
  createHash,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyLike,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type SignedWaiverToken,
  SignedWaiverTokenSchema,
} from "../src/ir/schema";

export const MAX_WAIVER_TTL_SECONDS = 14_400; // 4 hours (inv: ttl_seconds <= 14400)

export function defaultWaiversDir(): string {
  return process.env.RAILSPEC_WAIVERS_DIR?.trim()
    ? resolve(process.env.RAILSPEC_WAIVERS_DIR.trim())
    : join(homedir(), ".railspec", "waivers");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
    .join(",")}}`;
}

export function hashToolPayload(payload: Record<string, unknown>): string {
  const hex = createHash("sha256").update(stableJson(payload), "utf8").digest("hex");
  return `sha256-${hex}`;
}

export function canonicalWaiverSigningPayload(
  waiver: Omit<SignedWaiverToken, "signature">
): Buffer {
  const canonical = stableJson({
    waiver_id: waiver.waiver_id,
    org_id: waiver.org_id,
    repo: waiver.repo,
    invariant_id: waiver.invariant_id,
    actor: waiver.actor,
    approver: waiver.approver,
    scope: waiver.scope,
    payload_hash: waiver.payload_hash ?? null,
    issued_at: waiver.issued_at ?? null,
    expires_at: waiver.expires_at,
    reason: waiver.reason ?? null,
  });
  return Buffer.from(canonical, "utf8");
}

export function signWaiverToken(
  waiver: Omit<SignedWaiverToken, "signature">,
  privateKeyPem: KeyLike
): SignedWaiverToken {
  const data = canonicalWaiverSigningPayload(waiver);
  const sig = cryptoSign(null, data, privateKeyPem).toString("base64");
  return SignedWaiverTokenSchema.parse({
    ...waiver,
    signature: `ed25519-${sig}`,
  });
}

export interface WaiverVerificationContext {
  orgId: string;
  repo: string;
  invariantId: string;
  actor: string;
  payload: Record<string, unknown>;
  publicKeyPem: KeyLike;
  allowSelfApproval?: boolean;
  revokedIds?: ReadonlySet<string>;
  consumedOnceIds?: ReadonlySet<string>;
  now?: Date;
}

export interface WaiverVerificationResult {
  valid: boolean;
  code:
    | "ok"
    | "invalid_schema"
    | "invalid_signature"
    | "expired"
    | "ttl_exceeded"
    | "self_approval_blocked"
    | "scope_mismatch"
    | "payload_mismatch"
    | "already_consumed"
    | "revoked";
  reason: string;
}

/**
 * Deterministic, offline (<1ms) Ed25519 waiver verifier enforcing:
 * - Valid Ed25519 signature (edge-02)
 * - Unexpired & TTL <= 4h (ttl_seconds <= 14400)
 * - No self-approval when allowSelfApproval === false (edge-05)
 * - Exact (org_id, repo, invariant_id, actor) scope match (edge-08)
 * - Single-use payload_hash & nonce check (edge-03)
 * - Early revocation check (edge-09)
 */
export function verifySignedWaiver(
  rawWaiver: unknown,
  ctx: WaiverVerificationContext
): WaiverVerificationResult {
  const parsed = SignedWaiverTokenSchema.safeParse(rawWaiver);
  if (!parsed.success) {
    return {
      valid: false,
      code: "invalid_schema",
      reason: "Waiver token failed schema validation.",
    };
  }
  const waiver = parsed.data;

  // 1. Check Ed25519 signature first (prevents tampering with expires_at or scope)
  const rawSig = waiver.signature.startsWith("ed25519-")
    ? waiver.signature.slice("ed25519-".length)
    : waiver.signature;
  let signatureOk = false;
  try {
    const { signature: _ignored, ...unsigned } = waiver;
    signatureOk = cryptoVerify(
      null,
      canonicalWaiverSigningPayload(unsigned),
      ctx.publicKeyPem,
      Buffer.from(rawSig, "base64")
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) {
    return {
      valid: false,
      code: "invalid_signature",
      reason: `Waiver "${waiver.waiver_id}" has an invalid Ed25519 signature (tampered or untrusted key).`,
    };
  }

  // 2. Check revocation (edge-09)
  if (ctx.revokedIds?.has(waiver.waiver_id)) {
    return {
      valid: false,
      code: "revoked",
      reason: `Waiver "${waiver.waiver_id}" was revoked early.`,
    };
  }

  // 3. Check expiration & max TTL (<= 4h) — enforced even if issued_at is omitted
  const nowMs = (ctx.now ?? new Date()).getTime();
  const expMs = Date.parse(waiver.expires_at);
  if (!Number.isFinite(expMs) || nowMs >= expMs) {
    return {
      valid: false,
      code: "expired",
      reason: `Waiver "${waiver.waiver_id}" expired at ${waiver.expires_at}.`,
    };
  }
  if ((expMs - nowMs) / 1000 > MAX_WAIVER_TTL_SECONDS) {
    return {
      valid: false,
      code: "ttl_exceeded",
      reason: `Waiver "${waiver.waiver_id}" remaining lifetime exceeds maximum allowed TTL (${MAX_WAIVER_TTL_SECONDS}s).`,
    };
  }
  if (waiver.issued_at) {
    const issuedMs = Date.parse(waiver.issued_at);
    if (
      !Number.isFinite(issuedMs) ||
      issuedMs > nowMs + 60_000 ||
      expMs <= issuedMs ||
      (expMs - issuedMs) / 1000 > MAX_WAIVER_TTL_SECONDS
    ) {
      return {
        valid: false,
        code: "ttl_exceeded",
        reason: `Waiver "${waiver.waiver_id}" has invalid issued_at or exceeds maximum allowed TTL (${MAX_WAIVER_TTL_SECONDS}s).`,
      };
    }
  }

  // 4. Enforce two-person control (edge-05)
  if (
    ctx.allowSelfApproval !== true &&
    waiver.approver.trim().toLowerCase() === waiver.actor.trim().toLowerCase()
  ) {
    return {
      valid: false,
      code: "self_approval_blocked",
      reason: `Self-approval is disabled for "${ctx.invariantId}" (approver === actor).`,
    };
  }

  // 5. Enforce exact (org_id, repo, invariant_id, actor) scope match (edge-08)
  if (
    waiver.org_id !== ctx.orgId ||
    waiver.repo !== ctx.repo ||
    waiver.invariant_id !== ctx.invariantId ||
    waiver.actor.trim().toLowerCase() !== ctx.actor.trim().toLowerCase()
  ) {
    return {
      valid: false,
      code: "scope_mismatch",
      reason: `Waiver "${waiver.waiver_id}" scope does not match (${ctx.orgId}, ${ctx.repo}, ${ctx.invariantId}, ${ctx.actor}).`,
    };
  }

  // 6. Single-use waiver checks (edge-03)
  if (waiver.scope === "once") {
    if (ctx.consumedOnceIds?.has(waiver.waiver_id)) {
      return {
        valid: false,
        code: "already_consumed",
        reason: `Single-use waiver "${waiver.waiver_id}" was already consumed.`,
      };
    }
    const actualHash = hashToolPayload(ctx.payload);
    if (!waiver.payload_hash || waiver.payload_hash !== actualHash) {
      return {
        valid: false,
        code: "payload_mismatch",
        reason: `Single-use waiver "${waiver.waiver_id}" payload_hash does not match the current tool call.`,
      };
    }
  }

  return {
    valid: true,
    code: "ok",
    reason: `Approved via signed waiver ${waiver.waiver_id} (by ${waiver.approver}, expires ${waiver.expires_at}).`,
  };
}

export function listLocalWaivers(waiversDir = defaultWaiversDir()): SignedWaiverToken[] {
  if (!existsSync(waiversDir)) return [];
  const results: SignedWaiverToken[] = [];
  for (const file of readdirSync(waiversDir).sort()) {
    if (!file.endsWith(".json")) continue;
    try {
      const parsed = SignedWaiverTokenSchema.safeParse(
        JSON.parse(readFileSync(join(waiversDir, file), "utf8"))
      );
      if (parsed.success) results.push(parsed.data);
    } catch {
      // Ignore corrupt files
    }
  }
  return results;
}

function sanitizeWaiverFilename(waiverId: string): string {
  const cleaned = waiverId
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "_");
  return cleaned || "waiver";
}

export function saveLocalWaiver(
  waiver: SignedWaiverToken,
  waiversDir = defaultWaiversDir()
): string {
  mkdirSync(waiversDir, { recursive: true, mode: 0o700 });
  const safeId = sanitizeWaiverFilename(waiver.waiver_id);
  const target = join(waiversDir, `${safeId}.json`);
  writeFileSync(target, `${JSON.stringify(waiver, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return target;
}

export function revokeLocalWaiver(
  waiverId: string,
  waiversDir = defaultWaiversDir()
): boolean {
  const safeId = sanitizeWaiverFilename(waiverId);
  const target = join(waiversDir, `${safeId}.json`);
  const revokedListPath = join(waiversDir, ".revoked.json");
  mkdirSync(waiversDir, { recursive: true });
  let revoked: string[] = [];
  if (existsSync(revokedListPath)) {
    try {
      const parsed = JSON.parse(readFileSync(revokedListPath, "utf8"));
      if (Array.isArray(parsed)) revoked = parsed.filter((x) => typeof x === "string");
    } catch {
      revoked = [];
    }
  }
  if (!revoked.includes(waiverId)) {
    revoked.push(waiverId);
    writeFileSync(revokedListPath, `${JSON.stringify(revoked, null, 2)}\n`, "utf8");
  }
  if (existsSync(target)) {
    unlinkSync(target);
    return true;
  }
  return false;
}

export function loadRevokedWaiverIds(waiversDir = defaultWaiversDir()): Set<string> {
  const revokedListPath = join(waiversDir, ".revoked.json");
  if (!existsSync(revokedListPath)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(revokedListPath, "utf8"));
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
