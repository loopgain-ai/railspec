import { type DriftFinding } from "./drift";
import { type RootSignature } from "../ir/contract";
import { sha256Hex } from "../ir/sha256";

export interface ParsedTypeScriptDiagnostics {
  raw_count: number;
  root_count: number;
  signatures: RootSignature[];
}

export interface AssertionFailureInput {
  assertionId: string;
  message: string;
  errorName?: string;
  topFrame?: string;
}

export interface ClusteredAssertionFailures {
  raw_count: number;
  root_count: number;
  failed_ids: string[];
  signatures: RootSignature[];
}

function shortHash(input: string): string {
  return sha256Hex(input).slice(0, 6);
}

/**
 * Strips line/column numbers, quoted values, and volatile file positions so
 * identical root causes cluster cleanly into one signature_id.
 */
function normalizeDiagnosticMessage(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/:\d+:\d+/g, ":<line>:<col>")
    .replace(/\(\d+,\d+\)/g, "(<line>,<col>)")
    .replace(/\b0x[a-f0-9]+\b/gi, "<hex>")
    .trim();
}

const TSC_PAREN_LINE_REGEX =
  /^(.+?)\(\d+,\d+\):\s*error\s+(TS\d+):\s*(.+)$/;
const TSC_COLON_LINE_REGEX =
  /^(.+?):\d+:\d+\s*-\s*error\s+(TS\d+):\s*(.+)$/;

/**
 * Parses `tsc --noEmit --pretty false` (or standard TS compiler) output into
 * raw error counts and deduplicated root_signatures.
 */
export function parseTypeScriptErrors(output: string): ParsedTypeScriptDiagnostics {
  if (!output || !output.trim()) {
    return { raw_count: 0, root_count: 0, signatures: [] };
  }

  let rawCount = 0;
  const groups = new Map<
    string,
    { summary: string; count: number }
  >();

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match =
      line.match(TSC_PAREN_LINE_REGEX) ?? line.match(TSC_COLON_LINE_REGEX);
    if (!match) continue;

    rawCount += 1;
    const code = match[2];
    const msg = match[3].trim();
    const normalizedKey = `${code}:${normalizeDiagnosticMessage(msg)}`;
    const sigId = `ts_err_${shortHash(normalizedKey)}`;

    const existing = groups.get(sigId);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(sigId, {
        summary: `${code}: ${msg.slice(0, 180)}`,
        count: 1,
      });
    }
  }

  const signatures: RootSignature[] = Array.from(groups.entries()).map(
    ([signature_id, info]) => ({
      signature_id,
      tier: "build_type",
      summary: info.summary,
      fanout_count: info.count,
      affected_assertions: [],
    })
  );

  return {
    raw_count: rawCount,
    root_count: signatures.length,
    signatures,
  };
}

function extractErrorTypeAndSummary(failure: AssertionFailureInput): {
  key: string;
  summary: string;
} {
  const cleanedMsg = normalizeDiagnosticMessage(failure.message || "Assertion failed");
  const errorName = failure.errorName?.trim() || "";
  const topFrame = failure.topFrame
    ? normalizeDiagnosticMessage(failure.topFrame)
    : "";

  // Runtime exceptions (TypeError, ReferenceError, RangeError, etc.):
  // cluster by error name + message + top non-test stack frame.
  if (
    errorName &&
    errorName !== "AssertionError" &&
    !errorName.toLowerCase().includes("assert")
  ) {
    const key = `${errorName}|${cleanedMsg}|${topFrame}`;
    return {
      key,
      summary: `${errorName}: ${cleanedMsg}`.slice(0, 200),
    };
  }

  // Assertion mismatch: strip concrete numbers/quoted actuals when a common
  // structural mismatch occurs, while preserving expected keys/message shape.
  const firstLine = (failure.message || "Assertion failed")
    .split(/\r?\n/, 1)[0]
    .trim();
  const normalizedAssertKey = normalizeDiagnosticMessage(firstLine)
    .replace(/\bgot\s+[^,)]+/gi, "got <val>")
    .replace(/\breceived\s+[^,)]+/gi, "received <val>");

  const key = `assert|${normalizedAssertKey}|${topFrame}`;
  return {
    key,
    summary: firstLine.slice(0, 200) || "Assertion failed",
  };
}

/**
 * Clusters individual failing assertions into normalized root_signatures with
 * fanout_count and affected_assertions[].
 */
export function clusterAssertionFailures(
  failures: AssertionFailureInput[]
): ClusteredAssertionFailures {
  if (failures.length === 0) {
    return { raw_count: 0, root_count: 0, failed_ids: [], signatures: [] };
  }

  const failedIds: string[] = [];
  const groups = new Map<
    string,
    { summary: string; count: number; assertions: Set<string> }
  >();

  for (const f of failures) {
    if (!failedIds.includes(f.assertionId)) {
      failedIds.push(f.assertionId);
    }
    const { key, summary } = extractErrorTypeAndSummary(f);
    const sigId = `assert_err_${shortHash(key)}`;
    const existing = groups.get(sigId);
    if (existing) {
      existing.count += 1;
      existing.assertions.add(f.assertionId);
    } else {
      groups.set(sigId, {
        summary,
        count: 1,
        assertions: new Set([f.assertionId]),
      });
    }
  }

  const signatures: RootSignature[] = Array.from(groups.entries()).map(
    ([signature_id, info]) => ({
      signature_id,
      tier: "assertions",
      summary: info.summary,
      fanout_count: info.count,
      affected_assertions: Array.from(info.assertions),
    })
  );

  return {
    raw_count: failures.length,
    root_count: signatures.length,
    failed_ids: failedIds,
    signatures,
  };
}

/**
 * Converts error-severity DriftFindings into drift tier counts and root_signatures.
 * Per railspec.loopgain.v0.1, warnings are excluded from drift.raw_count so
 * non-blocking warnings never block TARGET_MET.
 */
export function buildDriftTierSignal(findings: DriftFinding[]): {
  raw_count: number;
  failed_checks: string[];
  signatures: RootSignature[];
} {
  const errors = findings.filter((f) => f.severity === "error");
  if (errors.length === 0) {
    return { raw_count: 0, failed_checks: [], signatures: [] };
  }

  const failed_checks = errors.map((f) => f.id);
  const signatures: RootSignature[] = errors.map((f) => ({
    signature_id: `drift_err_${shortHash(`${f.category}:${f.id}`)}`,
    tier: "drift",
    summary: f.message.slice(0, 200),
    fanout_count: 1,
    affected_assertions:
      f.category === "tests" || f.category === "assertion"
        ? f.nodeId
          ? [f.nodeId]
          : []
        : [],
  }));

  return {
    raw_count: errors.length,
    failed_checks,
    signatures,
  };
}
