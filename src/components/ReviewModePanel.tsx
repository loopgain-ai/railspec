import { useState } from "react";
import { type IntentGraph } from "../ir/schema";
import { type GuardrailChange } from "../engine/drift";

interface ReviewModePanelProps {
  graph: IntentGraph;
  yamlPreview: string;
  guardrailChanges?: GuardrailChange[];
  onSwitchToBuilder: () => void;
}

export function ReviewModePanel({
  graph,
  yamlPreview,
  guardrailChanges = [],
  onSwitchToBuilder,
}: ReviewModePanelProps) {
  const [showRawDrawer, setShowRawDrawer] = useState(false);
  const [ackWeakenedGuardrails, setAckWeakenedGuardrails] = useState(false);

  const hasWeakened = guardrailChanges.some(
    (c) => c.kind === "removed" || c.kind === "weakened"
  );

  const changeById = new Map(guardrailChanges.map((c) => [c.id, c]));

  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      {/* Header banner */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-indigo-500/15 border border-indigo-500/30 px-2.5 py-0.5 text-[11px] font-medium text-indigo-300">
              Plain-English Review Mode
            </span>
            <span className="text-xs font-mono text-zinc-500">{graph.id}</span>
          </div>
          <p className="text-base text-zinc-100 leading-relaxed pt-1">
            {graph.intent?.raw || graph.description || "Shared RailSpec pack"}
          </p>
        </div>

        <button
          type="button"
          onClick={onSwitchToBuilder}
          className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-500 transition-colors"
        >
          Switch to Builder Mode
        </button>
      </div>

      {/* 1. Definitions (Bindings) */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          1. Definitions ({graph.bindings.length})
        </h3>
        {graph.bindings.length === 0 ? (
          <p className="text-xs text-zinc-500">No terms defined yet.</p>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {graph.bindings.map((b) => (
              <div
                key={b.id}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-emerald-300">
                    “{b.phrase}”
                  </span>
                  <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">
                    {b.type}
                  </span>
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  {b.definition}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Edge-Case Decisions (Assertions) */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          2. Edge-Case Decisions ({graph.assertions.length})
        </h3>
        {graph.assertions.length === 0 ? (
          <p className="text-xs text-zinc-500">No edge cases locked yet.</p>
        ) : (
          <div className="space-y-2.5">
            {graph.assertions.map((a) => (
              <div
                key={a.id}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-zinc-100">
                    {a.scenario}
                  </span>
                  <span className="text-[11px] font-mono text-emerald-400">
                    ✓ Locked
                  </span>
                </div>
                <div className="text-xs text-zinc-400">
                  <span className="text-zinc-500">Expected outcome: </span>
                  <code className="font-mono text-zinc-200">
                    {JSON.stringify(a.expected)}
                  </code>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Safety Guardrails (Invariants) */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          3. Safety Guardrails ({graph.invariants.length})
        </h3>
        {graph.invariants.length === 0 ? (
          <p className="text-xs text-zinc-500">No runtime guardrails configured.</p>
        ) : (
          <div className="space-y-2">
            {graph.invariants.map((inv) => {
              const change = changeById.get(inv.id);
              const badgeColor =
                inv.on_violation === "block_call"
                  ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  : inv.on_violation === "halt_and_alert"
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border-sky-500/40 bg-sky-500/10 text-sky-300";
              return (
                <div
                  key={inv.id}
                  className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <code className="text-xs font-mono text-zinc-100">
                      {inv.when ? `when ${inv.when}: ` : ""}
                      {inv.rule}
                    </code>
                    {change && (
                      <p className="text-[11px] text-amber-300">{change.detail}</p>
                    )}
                  </div>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-mono ${badgeColor}`}
                  >
                    {inv.on_violation}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {hasWeakened && (
          <label className="mt-3 flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 cursor-pointer">
            <input
              type="checkbox"
              checked={ackWeakenedGuardrails}
              onChange={(e) => setAckWeakenedGuardrails(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I explicitly acknowledge the weakened or removed safety guardrail(s) in
              this PR (never auto-acknowledged by edge-case edits).
            </span>
          </label>
        )}
      </section>

      {/* Collapsed Raw YAML Drawer */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <button
          type="button"
          onClick={() => setShowRawDrawer((v) => !v)}
          className="text-xs font-medium text-zinc-400 hover:text-zinc-200"
        >
          {showRawDrawer ? "▾ Hide raw intent.yaml" : "▸ View raw intent.yaml"}
        </button>
        {showRawDrawer && (
          <pre className="mt-3 max-h-72 overflow-auto rounded-lg bg-zinc-950 p-3 text-[11px] font-mono text-zinc-300">
            {yamlPreview}
          </pre>
        )}
      </div>
    </div>
  );
}
