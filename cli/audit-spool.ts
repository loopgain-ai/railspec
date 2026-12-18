import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type GuardrailDecision } from "../src/runtime/guardrail";
import { redactPayloadForOutbound } from "../src/runtime/redact";
import { validateRegistryUrl } from "./registry-client";

export const MAX_SPOOL_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_SPOOL_EVENTS = 10_000;
export const MAX_FLUSH_BATCH_SIZE = 500;
export const MAX_TEAMS_RETENTION_DAYS = 90;

export type AuditCaptureMode = "governance_only" | "high_risk_tools";

export interface LocalAuditEvent {
  event_id: string;
  timestamp: string;
  source: "pre_tool_use" | "mcp_proxy" | "cli_guard" | "pr_bot" | "approval_service";
  agent: string;
  spec_id: string;
  tool: string;
  invariant_id?: string;
  rule?: string;
  decision: "allow" | "block_call" | "halt_and_alert" | "require_approval" | "allow_via_waiver";
  waiver_id?: string;
  redacted: true;
  evaluated_fields: Record<string, unknown>;
  latency_ms: number;
}

export function generateAuditEventId(): string {
  const ts = Date.now().toString(36).padStart(9, "0");
  const rand = randomBytes(6).toString("hex");
  return `evt_${ts}_${rand}`;
}

export function defaultAuditSpoolPath(): string {
  return process.env.RAILSPEC_AUDIT_SPOOL_PATH?.trim()
    ? resolve(process.env.RAILSPEC_AUDIT_SPOOL_PATH.trim())
    : join(homedir(), ".railspec", "audit-spool.jsonl");
}

export function defaultAllowCounterPath(spoolPath = defaultAuditSpoolPath()): string {
  return join(dirname(spoolPath), "audit-allow-counts.json");
}

function incrementAllowCounter(
  tool: string,
  specId: string,
  spoolPath: string
): void {
  try {
    const counterPath = defaultAllowCounterPath(spoolPath);
    mkdirSync(dirname(counterPath), { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const key = `${day}:${specId}`;
    let data: Record<string, number> = {};
    if (existsSync(counterPath)) {
      try {
        const parsed = JSON.parse(readFileSync(counterPath, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          data = parsed as Record<string, number>;
        }
      } catch {
        data = {};
      }
    }
    data[key] = (typeof data[key] === "number" ? data[key] : 0) + 1;
    // Keep only recent 90 day keys
    const keys = Object.keys(data).sort();
    if (keys.length > 180) {
      for (const oldKey of keys.slice(0, keys.length - 180)) {
        delete data[oldKey];
      }
    }
    writeFileSync(counterPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    void tool;
  } catch {
    // Never fail hooks on counter I/O errors
  }
}

export function buildRedactedAuditEvent(params: {
  source: LocalAuditEvent["source"];
  agent?: string;
  specId: string;
  tool: string;
  payload: Record<string, unknown>;
  decision: GuardrailDecision;
  waiverId?: string;
  latencyMs?: number;
}): LocalAuditEvent {
  return {
    event_id: generateAuditEventId(),
    timestamp: new Date().toISOString(),
    source: params.source,
    agent: params.agent ?? "cli",
    spec_id: params.specId,
    tool: params.tool,
    ...(params.decision.violatedInvariant?.id
      ? { invariant_id: params.decision.violatedInvariant.id }
      : {}),
    ...(params.decision.violatedInvariant?.rule
      ? { rule: params.decision.violatedInvariant.rule }
      : {}),
    decision: params.waiverId ? "allow_via_waiver" : params.decision.action,
    ...(params.waiverId ? { waiver_id: params.waiverId } : {}),
    redacted: true,
    evaluated_fields: redactPayloadForOutbound(params.payload),
    latency_ms: Math.round((params.latencyMs ?? 0) * 100) / 100,
  };
}

function enforceSpoolBounds(
  spoolPath: string,
  maxBytes = MAX_SPOOL_BYTES,
  maxEvents = MAX_SPOOL_EVENTS
): void {
  try {
    if (!existsSync(spoolPath)) return;
    const size = statSync(spoolPath).size;
    if (size <= maxBytes) return;
    const lines = readFileSync(spoolPath, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0);
    // FIFO rotation: drop oldest lines until within both byte and count limits
    let kept = lines.slice(-maxEvents);
    let joined = `${kept.join("\n")}\n`;
    while (
      kept.length > 1 &&
      Buffer.byteLength(joined, "utf8") > maxBytes
    ) {
      kept = kept.slice(Math.max(1, Math.floor(kept.length * 0.25)));
      joined = `${kept.join("\n")}\n`;
    }
    writeFileSync(spoolPath, joined, "utf8");
  } catch {
    // Never fail hooks on rotation errors
  }
}

/**
 * Non-blocking (<1ms) local audit recorder.
 * Under default `governance_only` mode, benign allowed calls increment a lightweight daily counter
 * instead of recording individual events (edge-01).
 */
export function recordLocalAuditEvent(
  params: {
    source: LocalAuditEvent["source"];
    agent?: string;
    specId: string;
    tool: string;
    payload: Record<string, unknown>;
    decision: GuardrailDecision;
    waiverId?: string;
    latencyMs?: number;
  },
  options: {
    spoolPath?: string;
    captureMode?: AuditCaptureMode;
    highRiskToolPrefixes?: readonly string[];
    maxBytes?: number;
    maxEvents?: number;
  } = {}
): { written: boolean; event?: LocalAuditEvent } {
  const spoolPath = options.spoolPath ?? defaultAuditSpoolPath();
  const mode = options.captureMode ?? "governance_only";

  const isBenignAllow = params.decision.allowed && !params.waiverId;
  if (isBenignAllow) {
    const matchesHighRisk =
      mode === "high_risk_tools" &&
      (options.highRiskToolPrefixes ?? []).some((prefix) =>
        params.tool.startsWith(prefix)
      );
    if (!matchesHighRisk) {
      incrementAllowCounter(params.tool, params.specId, spoolPath);
      return { written: false };
    }
  }

  const event = buildRedactedAuditEvent(params);
  try {
    mkdirSync(dirname(spoolPath), { recursive: true });
    appendFileSync(spoolPath, `${JSON.stringify(event)}\n`, "utf8");
    enforceSpoolBounds(
      spoolPath,
      options.maxBytes ?? MAX_SPOOL_BYTES,
      options.maxEvents ?? MAX_SPOOL_EVENTS
    );
    return { written: true, event };
  } catch {
    return { written: false, event };
  }
}

export function tailLocalAuditLog(
  limit = 20,
  spoolPath = defaultAuditSpoolPath()
): LocalAuditEvent[] {
  if (!existsSync(spoolPath)) return [];
  const lines = readFileSync(spoolPath, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0);
  const slice = lines.slice(-Math.max(1, limit));
  const out: LocalAuditEvent[] = [];
  for (const line of slice) {
    try {
      out.push(JSON.parse(line) as LocalAuditEvent);
    } catch {
      // Skip malformed line
    }
  }
  return out;
}

export async function flushAuditSpool(options: {
  endpointUrl: string;
  token?: string;
  spoolPath?: string;
  batchSize?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ flushed: number; remaining: number }> {
  const safeEndpoint = validateRegistryUrl(options.endpointUrl);
  const spoolPath = options.spoolPath ?? defaultAuditSpoolPath();
  if (!existsSync(spoolPath)) {
    return { flushed: 0, remaining: 0 };
  }
  const batchSize = Math.min(
    MAX_FLUSH_BATCH_SIZE,
    Math.max(1, options.batchSize ?? MAX_FLUSH_BATCH_SIZE)
  );
  const lines = readFileSync(spoolPath, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { flushed: 0, remaining: 0 };
  }

  const batchLines = lines.slice(0, batchSize);
  const events = batchLines
    .map((line) => {
      try {
        return JSON.parse(line) as LocalAuditEvent;
      } catch {
        return null;
      }
    })
    .filter((e): e is LocalAuditEvent => e !== null);

  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetchFn(`${safeEndpoint}/v1/audit/events`, {
    method: "POST",
    headers,
    body: JSON.stringify({ events }),
  });
  if (!res.ok) {
    throw new Error(`Audit flush failed (HTTP ${res.status}); spool retained.`);
  }

  // Re-read spool right before truncating so any events appended concurrently during fetch are preserved
  const latestLines = existsSync(spoolPath)
    ? readFileSync(spoolPath, "utf8")
        .split("\n")
        .filter((l) => l.trim().length > 0)
    : [];
  let dropCount = 0;
  while (
    dropCount < batchLines.length &&
    dropCount < latestLines.length &&
    latestLines[dropCount] === batchLines[dropCount]
  ) {
    dropCount += 1;
  }
  const nextRemaining = latestLines.slice(dropCount);
  writeFileSync(
    spoolPath,
    nextRemaining.length > 0 ? `${nextRemaining.join("\n")}\n` : "",
    { encoding: "utf8", mode: 0o600 }
  );
  return { flushed: events.length, remaining: nextRemaining.length };
}

/**
 * Pure runaway-agent alert evaluator (edge-07):
 * Fires immediately on halt_and_alert OR when >= 5 block_call events occur within 120s,
 * applying a 10-minute cooldown per (actor, agent, repo) key.
 */
export function evaluateRunawayAlert(params: {
  decision: LocalAuditEvent["decision"];
  recentBlockTimestampsMs: readonly number[];
  nowMs: number;
  lastAlertSentAtMs?: number | null;
  windowMs?: number;
  threshold?: number;
  cooldownMs?: number;
}): { shouldAlert: boolean; reason: string } {
  const windowMs = params.windowMs ?? 120_000;
  const threshold = params.threshold ?? 5;
  const cooldownMs = params.cooldownMs ?? 600_000;

  if (params.decision === "halt_and_alert") {
    return {
      shouldAlert: true,
      reason: "Immediate alert triggered by halt_and_alert invariant violation.",
    };
  }
  if (params.decision !== "block_call") {
    return { shouldAlert: false, reason: "Non-blocking event." };
  }

  const inWindow = params.recentBlockTimestampsMs.filter(
    (ts) => params.nowMs - ts <= windowMs && ts <= params.nowMs
  );
  if (inWindow.length < threshold) {
    return {
      shouldAlert: false,
      reason: `${inWindow.length}/${threshold} blocks in 2-minute window.`,
    };
  }
  if (
    typeof params.lastAlertSentAtMs === "number" &&
    params.nowMs - params.lastAlertSentAtMs < cooldownMs
  ) {
    return {
      shouldAlert: false,
      reason: "Within 10-minute runaway-agent alert cooldown.",
    };
  }
  return {
    shouldAlert: true,
    reason: `Runaway agent detected: ${inWindow.length} blocks within 2 minutes.`,
  };
}
