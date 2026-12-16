import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { spawnSync } from "node:child_process";
import {
  type ControlDecision,
  ControlDecisionSchema,
  type VerificationPacket,
} from "../src/ir/contract";

export type LoopGainMode = "off" | "shadow" | "enforce";

export interface LoopGainInvokeOptions {
  /** Shell command to invoke the external LoopGain seam adapter (e.g. `loopgain railspec-decide`) */
  command: string;
  /** Path to the episode JSONL log (`.railspec/episodes/<episode_id>.jsonl`) */
  episodeLogPath: string;
  /** Latest VerificationPacket (passed on stdin as JSON) */
  packet: VerificationPacket;
  /** Working directory */
  cwd: string;
  /** Optional scalar mode hint forwarded via env (`RAILSPEC_SCALAR_MODE`) */
  scalarMode?: "raw_sum" | "deduped_root_sum" | "tiered_weighted";
  /** Timeout in milliseconds (default 10s) */
  timeoutMs?: number;
}

export interface LoopGainInvokeResult {
  available: boolean;
  decision?: ControlDecision;
  decisionLogPath?: string;
  error?: string;
}

const DEFAULT_CONTROLLER_TIMEOUT_MS = 10_000;
export const DEFAULT_LOOPGAIN_CMD = "loopgain railspec-decide";

export function decisionLogPathForEpisode(episodeLogPath: string): string {
  return episodeLogPath.endsWith(".jsonl")
    ? `${episodeLogPath.slice(0, -".jsonl".length)}.decisions.jsonl`
    : `${episodeLogPath}.decisions.jsonl`;
}

export function resolveLoopGainMode(raw?: string | null): LoopGainMode {
  const val = (raw ?? process.env.RAILSPEC_LOOPGAIN_MODE ?? "off")
    .trim()
    .toLowerCase();
  if (val === "enforce") return "enforce";
  if (val === "shadow") return "shadow";
  return "off";
}

export function resolveLoopGainCommand(
  explicit?: string | null,
  fallbackToDefault = false
): string | null {
  const cmd = (explicit ?? process.env.RAILSPEC_LOOPGAIN_CMD ?? "").trim();
  if (cmd.length > 0) return cmd;
  return fallbackToDefault ? DEFAULT_LOOPGAIN_CMD : null;
}

/**
 * Invokes an external LoopGain controller over the stateless `railspec.loopgain.v0.1`
 * JSON-over-stdio seam:
 *   - Passes `{ episode_log_path, packet, scalar_mode }` on stdin
 *   - Sets `RAILSPEC_EPISODE_LOG` and `RAILSPEC_SCALAR_MODE` env vars
 *   - Validates stdout against `ControlDecisionSchema`
 *   - Appends validated decisions to `<episode_id>.decisions.jsonl`
 */
export function invokeLoopGainController(
  options: LoopGainInvokeOptions
): LoopGainInvokeResult {
  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_CONTROLLER_TIMEOUT_MS;

  const scalarMode = options.scalarMode ?? "deduped_root_sum";
  const shellBin = process.platform === "win32" ? "cmd" : "sh";
  const shellArgs =
    process.platform === "win32"
      ? ["/c", options.command]
      : ["-c", options.command];

  const stdinPayload = JSON.stringify({
    episode_log_path: options.episodeLogPath,
    scalar_mode: scalarMode,
    packet: options.packet,
  });

  const res = spawnSync(shellBin, shellArgs, {
    cwd: options.cwd,
    input: `${stdinPayload}\n`,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      ...process.env,
      RAILSPEC_EPISODE_LOG: options.episodeLogPath,
      RAILSPEC_SCALAR_MODE: scalarMode,
    },
  });

  if (res.error) {
    return {
      available: false,
      error: `LoopGain controller failed to run: ${res.error.message}`,
    };
  }

  if (res.status !== 0) {
    return {
      available: false,
      error: `LoopGain controller exited with status ${res.status}: ${(res.stderr || res.stdout || "").trim().slice(0, 300)}`,
    };
  }

  const stdout = (res.stdout ?? "").trim();
  if (!stdout) {
    return {
      available: false,
      error: "LoopGain controller returned empty stdout.",
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stdout);
  } catch (err) {
    return {
      available: false,
      error: `LoopGain controller returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const validated = ControlDecisionSchema.safeParse(parsedJson);
  if (!validated.success) {
    const details = validated.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    return {
      available: false,
      error: `Invalid ControlDecision schema: ${details}`,
    };
  }

  const decisionLogPath = decisionLogPathForEpisode(options.episodeLogPath);
  try {
    mkdirSync(dirname(decisionLogPath), { recursive: true });
    appendFileSync(
      decisionLogPath,
      `${JSON.stringify(validated.data)}\n`,
      "utf8"
    );
  } catch {
    // Non-fatal: decision is still returned
  }

  return {
    available: true,
    decision: validated.data,
    decisionLogPath,
  };
}
