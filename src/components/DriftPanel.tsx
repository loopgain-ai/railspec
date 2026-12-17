import { useState } from "react";
import { type FinalAuditResult } from "../ir/schema";
import { type EpisodeStatusSnapshot } from "../ir/contract";
import { type DriftFinding, type DriftReport } from "../engine/drift";

interface Props {
  report: DriftReport;
  finalAudit?: FinalAuditResult | null;
  latestEpisode?: EpisodeStatusSnapshot | null;
  onAutoFix: () => void;
  onRunSemanticAudit?: () => Promise<void>;
  onResolveFinding?: (finding: DriftFinding, note?: string) => Promise<void>;
}

export function DriftPanel({
  report,
  finalAudit,
  latestEpisode,
  onAutoFix,
  onRunSemanticAudit,
  onResolveFinding,
}: Props) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const fixableCount = report.findings.filter((f) => f.fixable).length;

  const formattedAuditTime = finalAudit?.timestamp
    ? (() => {
        const d = new Date(finalAudit.timestamp);
        return Number.isNaN(d.getTime())
          ? finalAudit.timestamp
          : d.toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            });
      })()
    : null;

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Final Verification &amp; Drift Gate (Tier 1 Deterministic + Tier 2 Audit)
          </span>
          <p className="text-xs text-zinc-500 mt-0.5">
            {report.clean
              ? "Tier 1 structural & guardrail checks clean. Run Final Audit & Verify Tests to confirm code, docs, hooks, and tests enforce intent.yaml."
              : `${report.errorCount} error(s), ${report.warningCount} warning(s) detected in intent.yaml.`}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {fixableCount > 0 && (
            <button
              onClick={onAutoFix}
              className="text-xs px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
            >
              Auto-Fix ({fixableCount})
            </button>
          )}
          {onRunSemanticAudit && (
            <button
              onClick={onRunSemanticAudit}
              className="text-xs px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
            >
              {finalAudit
                ? "Re-run Final Audit & Verify Tests"
                : "Run Final Audit & Verify Tests"}
            </button>
          )}
        </div>
      </div>

      {/* Tier 1 Deterministic Results */}
      {report.clean ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3.5 text-xs text-emerald-300 space-y-1">
          <div className="font-semibold">
            ✓ Tier 1: All structural &amp; guardrail invariants clean
          </div>
          <p className="text-emerald-200/80">
            Binding offsets match <code>intent.raw</code>, schema references
            resolve, every runtime invariant parses cleanly in{" "}
            <code>GuardrailEngine</code>, and no Spatial Canvas nodes are
            orphaned.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {report.findings.map((f) => (
            <div
              key={f.id}
              className={`rounded-lg border p-3 text-xs space-y-1.5 ${
                f.severity === "error"
                  ? "bg-rose-950/30 border-rose-500/40 text-rose-100"
                  : "bg-amber-950/25 border-amber-500/40 text-amber-100"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                      f.severity === "error"
                        ? "bg-rose-500/25 text-rose-300"
                        : "bg-amber-500/25 text-amber-300"
                    }`}
                  >
                    {f.severity}
                  </span>
                  <span className="font-mono text-[10px] text-zinc-400 uppercase">
                    {f.category}
                  </span>
                  {f.nodeId && (
                    <span className="font-mono text-[10px] text-zinc-300">
                      #{f.nodeId}
                    </span>
                  )}
                </div>
                {f.fixable && (
                  <span className="text-[10px] font-mono text-emerald-300">
                    AUTO-FIXABLE
                  </span>
                )}
              </div>
              <p className="font-medium">{f.message}</p>
              <p className="text-zinc-400">{f.suggestion}</p>

              {onResolveFinding && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const note = notes[f.id] ?? "";
                    await onResolveFinding(f, note);
                    setNotes((prev) => ({ ...prev, [f.id]: "" }));
                  }}
                  className="flex gap-2 pt-2 border-t border-zinc-800/80"
                >
                  <input
                    value={notes[f.id] ?? ""}
                    onChange={(e) =>
                      setNotes((prev) => ({ ...prev, [f.id]: e.target.value }))
                    }
                    placeholder="Optional comment, question, or instructions for agent..."
                    className="flex-1 bg-zinc-950/90 border border-zinc-800 rounded-md px-2.5 py-1 text-xs text-zinc-200 placeholder:text-zinc-500"
                  />
                  <button
                    type="submit"
                    className="text-xs px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium whitespace-nowrap"
                  >
                    Ask Agent to Resolve
                  </button>
                </form>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Tier 2 Final Verification & Test Audit Card */}
      {finalAudit ? (
        <div
          className={`rounded-lg border p-3.5 text-xs space-y-3 ${
            finalAudit.status === "pass"
              ? "bg-emerald-950/20 border-emerald-500/40"
              : finalAudit.status === "warn"
                ? "bg-amber-950/20 border-amber-500/40"
                : "bg-rose-950/25 border-rose-500/40"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`text-[10px] font-mono font-semibold uppercase px-2 py-0.5 rounded-full ${
                  finalAudit.status === "pass"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : finalAudit.status === "warn"
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-rose-500/20 text-rose-300"
                }`}
              >
                {finalAudit.status === "pass"
                  ? "✓ Tier 2 Verified"
                  : finalAudit.status === "warn"
                    ? "⚠ Tier 2 Warnings"
                    : "✕ Tier 2 Failed"}
              </span>
              {typeof finalAudit.testsPassed === "number" && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-200">
                  {finalAudit.testsPassed}/
                  {finalAudit.testsPassed + (finalAudit.testsFailed ?? 0)} tests
                  passed
                </span>
              )}
            </div>
            {formattedAuditTime && (
              <span className="text-[10px] font-mono text-zinc-400">
                Audited {formattedAuditTime}
              </span>
            )}
          </div>

          <p className="text-zinc-200">{finalAudit.summary}</p>

          <div className="space-y-1.5">
            {finalAudit.gates.map((gate, idx) => (
              <div
                key={`${gate.name}-${idx}`}
                className="flex items-start justify-between gap-3 rounded-md bg-zinc-950/80 border border-zinc-800/90 px-2.5 py-2"
              >
                <div className="space-y-0.5">
                  <div className="font-medium text-zinc-200">{gate.name}</div>
                  <p className="text-[11px] text-zinc-400">{gate.summary}</p>
                </div>
                <span
                  className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded shrink-0 ${
                    gate.status === "pass"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : gate.status === "warn"
                        ? "bg-amber-500/20 text-amber-300"
                        : "bg-rose-500/20 text-rose-300"
                  }`}
                >
                  {gate.status === "pass" ? "✓ PASS" : gate.status}
                </span>
              </div>
            ))}
          </div>

          {finalAudit.reportPath && (
            <div className="text-[11px] font-mono text-zinc-500 break-all">
              Report: {finalAudit.reportPath}
            </div>
          )}
        </div>
      ) : onRunSemanticAudit ? (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-xs text-zinc-400 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-medium text-zinc-300">
              Tier 2 Final Audit &amp; Test Verification:
            </span>{" "}
            Not run yet — click{" "}
            <strong className="text-zinc-200">
              Run Final Audit &amp; Verify Tests
            </strong>{" "}
            above to verify live code, docs, hooks, and tests.
          </div>
          <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400">
            PENDING
          </span>
        </div>
      ) : (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400 space-y-1.5">
          <div className="font-medium text-zinc-300">
            Run Continuous Drift Checks in CI or Your Coding Agent
          </div>
          <code className="block font-mono text-[11px] text-indigo-300">
            npm run railspec -- drift --all
          </code>
          <p className="text-[11px] text-zinc-500">
            In Antigravity, Claude Code, Codex, or Grok Build/Cursor, call{" "}
            <code>intent_check_drift</code> to combine deterministic Tier 1
            checks with a fresh-eyes semantic code review (no external API key
            needed).
          </p>
        </div>
      )}

      {/* Live LoopGain Runtime Seam Monitor (Gate 2 Convergence / Rollback & Gate 3 Integrity) */}
      {latestEpisode && (
        <div
          className={`rounded-lg border p-3.5 text-xs space-y-2.5 ${
            !latestEpisode.packet.integrity.passed ||
            latestEpisode.decision?.action === "escalate_gate3"
              ? "bg-rose-950/25 border-rose-500/40"
              : latestEpisode.decision?.action === "rollback_and_escalate_gate2" ||
                  latestEpisode.decision?.action === "escalate_gate2"
                ? "bg-amber-950/20 border-amber-500/40"
                : latestEpisode.decision?.state === "TARGET_MET"
                  ? "bg-emerald-950/20 border-emerald-500/40"
                  : "bg-zinc-950/70 border-zinc-800"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-300 font-semibold">
                LoopGain Runtime Seam
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300">
                {latestEpisode.episode_id} · iter {latestEpisode.iteration}
              </span>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300">
                mode: {latestEpisode.loopgain_mode}
              </span>
              {latestEpisode.decision && (
                <span
                  className={`text-[10px] font-mono font-semibold uppercase px-2 py-0.5 rounded-full ${
                    latestEpisode.decision.state === "TARGET_MET"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : latestEpisode.decision.action === "escalate_gate3" ||
                          latestEpisode.decision.state === "REJECTED_INTEGRITY"
                        ? "bg-rose-500/20 text-rose-300"
                        : latestEpisode.decision.action ===
                              "rollback_and_escalate_gate2" ||
                            latestEpisode.decision.action === "escalate_gate2"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-zinc-800 text-zinc-200"
                  }`}
                >
                  {latestEpisode.decision.state}
                </span>
              )}
            </div>
            {typeof latestEpisode.packet.telemetry?.verifier_duration_ms ===
              "number" && (
              <span className="text-[10px] font-mono text-zinc-400">
                {latestEpisode.packet.telemetry.verifier_duration_ms}ms
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-3 text-[11px] font-mono text-zinc-300">
            <span>
              build_type:{" "}
              <strong>
                {latestEpisode.packet.error_signal.tiers.build_type.raw_count}
              </strong>{" "}
              (roots:{" "}
              {latestEpisode.packet.error_signal.tiers.build_type.root_count})
            </span>
            <span>
              assertions:{" "}
              <strong>
                {latestEpisode.packet.error_signal.tiers.assertions.raw_count}/
                {latestEpisode.packet.error_signal.tiers.assertions.total}
              </strong>
            </span>
            <span>
              drift:{" "}
              <strong>
                {latestEpisode.packet.error_signal.tiers.drift.raw_count}
              </strong>
            </span>
            <span>
              scope: {latestEpisode.packet.verification_scope}
            </span>
          </div>

          {/* Gate 3: Integrity / Anti-Reward-Hacking Violations */}
          {!latestEpisode.packet.integrity.passed && (
            <div className="rounded-md bg-rose-950/50 border border-rose-500/40 p-2.5 space-y-1.5">
              <div className="font-mono text-[11px] font-semibold text-rose-200">
                ✕ Gate 3 — Integrity Violation ({latestEpisode.packet.integrity.action})
              </div>
              {latestEpisode.packet.integrity.violations.map((v, idx) => (
                <div
                  key={`${v.rule_id}-${v.file}-${idx}`}
                  className="text-[11px] text-rose-100/90"
                >
                  <span className="font-mono text-rose-300">[{v.kind}]</span>{" "}
                  <code>
                    {v.file}
                    {v.line ? `:${v.line}` : ""}
                  </code>{" "}
                  — {v.detail}
                </div>
              ))}
            </div>
          )}

          {/* Gate 2: Convergence / Rollback Decision Card */}
          {latestEpisode.decision?.rollback_target && (
            <div className="rounded-md bg-amber-950/40 border border-amber-500/40 p-2.5 space-y-1.5">
              <div className="font-mono text-[11px] font-semibold text-amber-200">
                {latestEpisode.loopgain_mode === "enforce"
                  ? `⚠ Gate 2 — Auto-Rolled Back to Best Checkpoint (iter ${latestEpisode.decision.rollback_target.iteration}, best_error=${latestEpisode.decision.rollback_target.best_error})`
                  : `⚠ Gate 2 — Suggested Rollback Target (${latestEpisode.loopgain_mode} mode · iter ${latestEpisode.decision.rollback_target.iteration}, best_error=${latestEpisode.decision.rollback_target.best_error})`}
              </div>
              {latestEpisode.decision.rollback_target.checkpoint.ref && (
                <code className="block font-mono text-[11px] text-amber-100 break-all">
                  {latestEpisode.loopgain_mode === "enforce"
                    ? `Restored: ${latestEpisode.decision.rollback_target.checkpoint.ref}`
                    : `npx railspec rollback --ref ${latestEpisode.decision.rollback_target.checkpoint.ref}`}
                </code>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
