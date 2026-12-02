import { useState } from "react";
import { type SuggestedInvariant } from "../ir/schema";
import {
  type GuardrailDecision,
  GuardrailEngine,
  type Invariant,
} from "../runtime/guardrail";

interface Props {
  invariants: Invariant[];
  suggestedInvariants?: SuggestedInvariant[];
  isRealProjectMode?: boolean;
  onInvariantsChange: (next: Invariant[]) => void;
  onDelegateToHostAgent?: () => Promise<void>;
  onAskAgentAboutGuardrail?: (
    item: SuggestedInvariant,
    question?: string
  ) => Promise<void>;
}

function normalizeRuleKey(rule: string): string {
  return rule
    .trim()
    .replace(/\s+/g, " ")
    .replace(/"([^"]*)"/g, "'$1'");
}

const FALLBACK_PRESETS: Omit<Invariant, "id">[] = [
  { rule: "command !invokes 'rm -rf'", on_violation: "block_call" },
  { rule: "tool != 'db.drop_table'", on_violation: "block_call" },
  { rule: "batch_size <= 500", on_violation: "halt_and_alert" },
];

export function GuardrailPanel({
  invariants,
  suggestedInvariants = [],
  isRealProjectMode = false,
  onInvariantsChange,
  onDelegateToHostAgent,
  onAskAgentAboutGuardrail,
}: Props) {
  const [rule, setRule] = useState("");
  const [whenInput, setWhenInput] = useState("");
  const [toolsInput, setToolsInput] = useState("");
  const [onViolation, setOnViolation] =
    useState<Invariant["on_violation"]>("block_call");
  const [cardQuestions, setCardQuestions] = useState<Record<string, string>>(
    {}
  );

  // Live Simulator state
  const [simTool, setSimTool] = useState("run_command");
  const [simPayload, setSimPayload] = useState(
    '{\n  "command": "rm -rf dist"\n}'
  );
  const [decision, setDecision] = useState<GuardrailDecision | null>(null);

  function addInvariant(
    r: string,
    action: Invariant["on_violation"],
    required?: boolean,
    tools?: string[],
    when?: string
  ) {
    const trimmed = r.trim();
    if (!trimmed) return;
    const normalized = normalizeRuleKey(trimmed);
    if (invariants.some((inv) => normalizeRuleKey(inv.rule) === normalized)) return;
    const nextNum =
      invariants.reduce((max, inv) => {
        const m = inv.id.match(/^inv-(\d+)$/);
        return m ? Math.max(max, Number(m[1])) : max;
      }, 0) + 1;
    const cleanTools = tools?.map((t) => t.trim()).filter(Boolean);
    const cleanWhen = when?.trim();
    const next: Invariant = {
      id: `inv-${String(nextNum).padStart(2, "0")}`,
      ...(cleanWhen ? { when: cleanWhen } : {}),
      rule: trimmed,
      on_violation: action,
      ...(required ? { required: true } : {}),
      ...(cleanTools && cleanTools.length > 0 ? { tools: cleanTools } : {}),
    };
    onInvariantsChange([...invariants, next]);
    setRule("");
    setWhenInput("");
    setToolsInput("");
  }

  function removeInvariantByRule(r: string) {
    const normalized = normalizeRuleKey(r);
    onInvariantsChange(
      invariants.filter((inv) => normalizeRuleKey(inv.rule) !== normalized)
    );
  }

  // Deduplicate suggestions by normalized rule and keep pending ones above already-added ones
  const dedupedSuggestions = (() => {
    const seen = new Set<string>();
    const pending: SuggestedInvariant[] = [];
    const added: SuggestedInvariant[] = [];
    const activeRuleKeys = new Set(
      invariants.map((inv) => normalizeRuleKey(inv.rule))
    );
    for (const s of suggestedInvariants) {
      const key = normalizeRuleKey(s.rule);
      if (seen.has(key)) continue;
      seen.add(key);
      if (activeRuleKeys.has(key)) added.push(s);
      else pending.push(s);
    }
    return [...pending, ...added];
  })();

  function testSuggestedInSimulator(s: SuggestedInvariant) {
    const tool = s.test_tool || "run_command";
    const payload = s.test_payload ?? {};
    setSimTool(tool);
    setSimPayload(JSON.stringify(payload, null, 2));
    const list = invariants.some((i) => i.rule.trim() === s.rule.trim())
      ? invariants
      : [
          ...invariants,
          {
            id: "preview",
            rule: s.rule,
            on_violation: s.on_violation,
            ...(s.required ? { required: true } : {}),
            ...(s.tools && s.tools.length > 0 ? { tools: s.tools } : {}),
          },
        ];
    const engine = new GuardrailEngine(list);
    setDecision(engine.evaluate({ tool, payload }));
  }

  function runSimulation() {
    try {
      const payload = JSON.parse(simPayload);
      const engine = new GuardrailEngine(invariants);
      setDecision(engine.evaluate({ tool: simTool, payload }));
    } catch {
      alert("Invalid JSON in simulated payload.");
    }
  }

  return (
    <div className="space-y-4">
      {/* Invariant Builder */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Hard Runtime Invariants (Phase 3)
            </span>
            <p className="text-xs text-zinc-500 mt-0.5">
              Deterministic rules enforced on tool calls before execution (no
              eval, no LLM in the loop).
            </p>
          </div>
          {onDelegateToHostAgent && (
            <button
              onClick={onDelegateToHostAgent}
              className="text-xs px-3 py-1.5 rounded bg-rose-600 hover:bg-rose-500 font-medium text-white"
            >
              Ask Agent to Suggest Guardrails (No API Key)
            </button>
          )}
        </div>

        {/* Host-Agent Suggested Guardrails */}
        {dedupedSuggestions.length > 0 ? (
          <div className="space-y-2.5">
            {dedupedSuggestions.map((s, idx) => {
              const isAdded = invariants.some(
                (inv) => normalizeRuleKey(inv.rule) === normalizeRuleKey(s.rule)
              );
              const qKey = `${idx}:${s.rule}`;
              return (
                <div
                  key={qKey}
                  className={`rounded-lg border p-3 space-y-2 transition ${
                    isAdded
                      ? "bg-emerald-950/20 border-emerald-500/40"
                      : "bg-zinc-950 border-zinc-800"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-zinc-200">
                        {s.label}
                      </span>
                      {s.recommended && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                          Recommended
                        </span>
                      )}
                    </div>
                    <span
                      className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                        isAdded
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-zinc-800 text-zinc-400"
                      }`}
                    >
                      {isAdded ? "✓ ACTIVE" : s.on_violation}
                    </span>
                  </div>

                  {s.rationale && (
                    <p className="text-xs text-zinc-400">{s.rationale}</p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {s.when && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                          when: {s.when}
                        </span>
                      )}
                      <code className="text-xs font-mono text-rose-300 bg-zinc-900 border border-zinc-800 rounded px-2 py-1">
                        {s.rule}
                      </code>
                      {s.tools && s.tools.length > 0 && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
                          tools: {s.tools.join(", ")}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(s.test_tool || s.test_payload) && (
                        <button
                          type="button"
                          onClick={() => testSuggestedInSimulator(s)}
                          className="text-xs px-2.5 py-1 rounded-md border border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-indigo-400"
                        >
                          Test in Simulator
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          isAdded
                            ? removeInvariantByRule(s.rule)
                            : addInvariant(
                                s.rule,
                                s.on_violation,
                                s.required,
                                s.tools,
                                s.when
                              )
                        }
                        className={`text-xs px-2.5 py-1 rounded-md font-medium transition ${
                          isAdded
                            ? "bg-emerald-600/90 hover:bg-emerald-500 text-white"
                            : "bg-rose-600 hover:bg-rose-500 text-white"
                        }`}
                      >
                        {isAdded ? "✓ Added" : "+ Add Guardrail"}
                      </button>
                    </div>
                  </div>

                  {onAskAgentAboutGuardrail && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const q = cardQuestions[qKey] ?? "";
                        await onAskAgentAboutGuardrail(s, q);
                        setCardQuestions((prev) => ({ ...prev, [qKey]: "" }));
                      }}
                      className="flex gap-2 pt-2 border-t border-zinc-800/80"
                    >
                      <input
                        value={cardQuestions[qKey] ?? ""}
                        onChange={(e) =>
                          setCardQuestions((prev) => ({
                            ...prev,
                            [qKey]: e.target.value,
                          }))
                        }
                        placeholder={`Ask agent about "${s.label}" (or leave blank to explain)...`}
                        className="flex-1 bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1 text-xs text-zinc-200"
                      />
                      <button
                        type="submit"
                        className="text-xs px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium whitespace-nowrap"
                      >
                        Ask Agent
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        ) : !isRealProjectMode ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-zinc-500">Examples:</span>
            {FALLBACK_PRESETS.map((p, i) => (
              <button
                key={i}
                onClick={() => addInvariant(p.rule, p.on_violation)}
                className="text-xs px-2.5 py-1 rounded bg-zinc-950 border border-zinc-800 hover:border-rose-500/60 text-zinc-300 font-mono"
              >
                + {p.rule}
              </button>
            ))}
          </div>
        ) : null}

        {/* Custom Rule Input */}
        <div className="space-y-1.5 pt-1">
          <div className="flex flex-wrap gap-2">
            <input
              value={whenInput}
              onChange={(e) => setWhenInput(e.target.value)}
              placeholder="when (optional, e.g. env == 'prod')"
              className="w-52 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-amber-500"
            />
            <input
              value={rule}
              onChange={(e) => setRule(e.target.value)}
              placeholder="Custom rule, e.g. command !invokes 'rm -rf'"
              className="flex-1 min-w-[200px] bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 font-mono text-xs focus:outline-none focus:border-rose-500"
            />
            <input
              value={toolsInput}
              onChange={(e) => setToolsInput(e.target.value)}
              placeholder="tools scope (e.g. file_write, shell)"
              className="w-56 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-rose-500"
            />
            <select
              value={onViolation}
              onChange={(e) =>
                setOnViolation(e.target.value as Invariant["on_violation"])
              }
              className="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-300"
            >
              <option value="block_call">block_call</option>
              <option value="require_approval">require_approval</option>
              <option value="halt_and_alert">halt_and_alert</option>
            </select>
            <button
              onClick={() =>
                addInvariant(
                  rule,
                  onViolation,
                  undefined,
                  toolsInput
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                  whenInput
                )
              }
              className="text-xs px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 font-medium"
            >
              Add
            </button>
          </div>
          <p className="text-[11px] text-zinc-500">
            Syntax:{" "}
            <code className="text-zinc-400">&lt;field&gt; &lt;op&gt; &lt;value&gt;</code>{" "}
            · Ops:{" "}
            <code className="text-zinc-400">
              &lt;= &gt;= &lt; &gt; == != contains !contains startsWith !startsWith endsWith !endsWith invokes !invokes matches !matches
            </code>{" "}
            · Common fields:{" "}
            <code className="text-zinc-400">command</code>,{" "}
            <code className="text-zinc-400">tool</code>,{" "}
            <code className="text-zinc-400">path</code>, or any tool argument.
          </p>
        </div>

        {/* Active Invariants List */}
        {invariants.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-zinc-800/80">
            <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Active Guardrails ({invariants.length})
            </span>
            {invariants.map((inv) => (
              <div
                key={inv.id}
                className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-zinc-500">{inv.id}</span>
                  {inv.when && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                      when: {inv.when}
                    </span>
                  )}
                  <code className="text-rose-300">{inv.rule}</code>
                  {inv.tools && inv.tools.length > 0 && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
                      tools: {inv.tools.join(", ")}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-rose-500/15 text-rose-300">
                    {inv.on_violation}
                  </span>
                  <button
                    onClick={() =>
                      onInvariantsChange(
                        invariants.filter((i) => i.id !== inv.id)
                      )
                    }
                    className="text-zinc-500 hover:text-zinc-200"
                    title="Remove guardrail"
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Tool-Call Simulator */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Agent Tool-Call Simulator
          </span>
          <button
            onClick={runSimulation}
            className="text-xs px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 font-medium"
          >
            Intercept & Evaluate
          </button>
        </div>

        <input
          value={simTool}
          onChange={(e) => setSimTool(e.target.value)}
          className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 font-mono text-xs"
          placeholder="Tool name (e.g. run_command)"
        />
        <textarea
          value={simPayload}
          onChange={(e) => setSimPayload(e.target.value)}
          rows={4}
          className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-3 font-mono text-xs text-zinc-300"
        />

        {decision && (
          <div
            className={`p-3 rounded-lg border text-xs ${
              decision.allowed
                ? "bg-emerald-950/30 border-emerald-500/40 text-emerald-300"
                : "bg-rose-950/40 border-rose-500/50 text-rose-200"
            }`}
          >
            <div className="font-mono font-semibold uppercase">
              Decision: {decision.action}
            </div>
            <p className="mt-1 opacity-90">{decision.reason}</p>
          </div>
        )}
      </div>
    </div>
  );
}
