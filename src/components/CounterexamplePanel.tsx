import { useEffect, useState } from "react";
import { type IntentGraph } from "../ir/schema";
import {
  type CounterexampleCase,
  generateCounterexamples,
} from "../engine/counterexamples";

type Assertion = IntentGraph["assertions"][number];

interface Props {
  graph: IntentGraph;
  assertions: Assertion[];
  pushedCases?: CounterexampleCase[];
  isRealProjectMode?: boolean;
  onAssertionsChange: (next: Assertion[]) => void;
  onDelegateToHostAgent?: () => Promise<void>;
  onAskAgentAboutCase?: (
    item: CounterexampleCase,
    question?: string
  ) => Promise<void>;
}

export function CounterexamplePanel({
  graph,
  assertions,
  pushedCases,
  isRealProjectMode = false,
  onAssertionsChange,
  onDelegateToHostAgent,
  onAskAgentAboutCase,
}: Props) {
  const [cases, setCases] = useState<CounterexampleCase[]>(pushedCases ?? []);
  const [loading, setLoading] = useState(false);
  const [caseQuestions, setCaseQuestions] = useState<Record<string, string>>(
    {}
  );
  const [mode, setMode] = useState<"llm" | "demo" | "agent" | null>(
    pushedCases?.length ? "agent" : null
  );

  useEffect(() => {
    if (pushedCases && pushedCases.length > 0) {
      setCases(pushedCases);
      setMode("agent");
    }
  }, [pushedCases]);

  async function handleGenerate() {
    setLoading(true);
    try {
      const res = await generateCounterexamples(graph);
      setCases(res.cases);
      setMode(res.mode);
    } catch (err) {
      alert(
        err instanceof Error ? err.message : "Failed to generate edge cases"
      );
    } finally {
      setLoading(false);
    }
  }

  function selectOption(
    c: CounterexampleCase,
    expected: Record<string, unknown>
  ) {
    const nextAssertion: Assertion = {
      id: c.id,
      scenario: c.scenario,
      ...(c.binding_id ? { binding_id: c.binding_id } : {}),
      input: c.input,
      expected,
    };
    const filtered = assertions.filter((a) => a.id !== c.id);
    onAssertionsChange([...filtered, nextAssertion]);
  }

  function removeAssertion(id: string) {
    onAssertionsChange(assertions.filter((a) => a.id !== id));
  }

  function acceptAllRecommended() {
    const existingIds = new Set(assertions.map((a) => a.id));
    const existingScenarios = new Set(
      assertions.map((a) => normalizeScenario(a.scenario))
    );
    const toAdd: Assertion[] = [];
    for (const c of orderedCases) {
      if (
        existingIds.has(c.id) ||
        existingScenarios.has(normalizeScenario(c.scenario))
      ) {
        continue;
      }
      const rec = c.options.find((o) => o.recommended);
      if (!rec) continue;
      existingIds.add(c.id);
      existingScenarios.add(normalizeScenario(c.scenario));
      toAdd.push({
        id: c.id,
        scenario: c.scenario,
        ...(c.binding_id ? { binding_id: c.binding_id } : {}),
        input: c.input,
        expected: rec.expected,
      });
    }
    if (toAdd.length > 0) {
      onAssertionsChange([...assertions, ...toAdd]);
    }
  }

  const normalizeScenario = (s: string) => s.trim().toLowerCase();
  const findLockedAssertion = (c: CounterexampleCase) =>
    assertions.find(
      (a) =>
        a.id === c.id ||
        normalizeScenario(a.scenario) === normalizeScenario(c.scenario)
    );

  // Deduplicate probe cards and sort unresolved items before already-locked ones
  const orderedCases = (() => {
    const seen = new Set<string>();
    const open: CounterexampleCase[] = [];
    const locked: CounterexampleCase[] = [];
    for (const c of cases) {
      const key = `${c.id}::${normalizeScenario(c.scenario)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (findLockedAssertion(c)) locked.push(c);
      else open.push(c);
    }
    return [...open, ...locked];
  })();

  const caseIds = new Set(orderedCases.map((c) => c.id));
  const caseScenarios = new Set(
    orderedCases.map((c) => normalizeScenario(c.scenario))
  );
  const standaloneLockedAssertions = assertions.filter(
    (a) => !caseIds.has(a.id) && !caseScenarios.has(normalizeScenario(a.scenario))
  );
  const openCount = orderedCases.filter((c) => !findLockedAssertion(c)).length;
  const totalTrackedCount = assertions.length + openCount;
  const openRecommendedCount = orderedCases.filter(
    (c) => !findLockedAssertion(c) && c.options.some((o) => o.recommended)
  ).length;
  const bindingLabels = new Map(graph.bindings.map((b) => [b.id, b.phrase]));

  return (
    <div
      data-tour="edge-case-panel"
      className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Edge-Case Counterexamples (Phase 2)
          </span>
          {mode && cases.length > 0 ? (
            <p className="text-xs text-zinc-500 mt-0.5">
              {assertions.length}/{totalTrackedCount} edge cases locked into
              assertions[] (
              {mode === "agent"
                ? "Host Agent"
                : mode === "llm"
                  ? "Live LLM"
                  : "Offline Demo"}
              )
            </p>
          ) : assertions.length > 0 ? (
            <p className="text-xs text-zinc-500 mt-0.5">
              {assertions.length} edge case
              {assertions.length === 1 ? "" : "s"} locked in intent.yaml
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {openRecommendedCount > 0 && (
            <button
              type="button"
              onClick={acceptAllRecommended}
              className="text-xs px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 font-medium text-white transition"
              title="Lock the AI-recommended option for all unresolved edge cases"
            >
              ✓ Accept All Recommended ({openRecommendedCount})
            </button>
          )}
          {onDelegateToHostAgent && (
            <button
              onClick={onDelegateToHostAgent}
              className="text-xs px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 font-medium text-white"
            >
              {assertions.length > 0
                ? "Probe More Edge Cases"
                : "Ask Agent to Probe"}
            </button>
          )}
          {!isRealProjectMode && (
            <button
              data-tour="generate-edge-cases-btn"
              onClick={handleGenerate}
              disabled={loading}
              className={`text-xs px-3 py-1.5 rounded font-medium disabled:opacity-50 ${
                onDelegateToHostAgent
                  ? "bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                  : "bg-violet-600 hover:bg-violet-500 text-white"
              }`}
            >
              {loading
                ? "Probing..."
                : cases.length
                  ? "Re-probe Edge Cases"
                  : "Generate Edge Cases"}
            </button>
          )}
        </div>
      </div>

      {cases.length === 0 && assertions.length === 0 && (
        <p className="text-xs text-zinc-500">
          {onDelegateToHostAgent
            ? "Click 'Ask Agent to Probe' to generate tailored edge cases from your bindings and workspace schemas."
            : "Generate tricky scenarios to turn hidden assumptions into verifiable pass/fail assertions."}
        </p>
      )}

      {/* Active Probe Cards (interactive options) */}
      {orderedCases.length > 0 && (
        <div className="space-y-3">
          {orderedCases.map((c, cardIdx) => {
            const resolved = findLockedAssertion(c);
            const linkedPhrase = c.binding_id
              ? bindingLabels.get(c.binding_id)
              : undefined;
            return (
              <div
                key={c.id}
                data-tour={cardIdx === 0 ? "edge-case-card" : undefined}
                className={`rounded-lg border p-3 space-y-2.5 transition ${
                  resolved
                    ? "bg-emerald-950/20 border-emerald-500/40"
                    : "bg-zinc-950 border-zinc-800"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-zinc-200">
                      {c.id}: {c.scenario}
                    </span>
                    {linkedPhrase && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                        → {linkedPhrase}
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                      resolved
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    {resolved ? "✓ LOCKED" : "UNRESOLVED"}
                  </span>
                </div>

                <p className="text-xs text-zinc-400">{c.question}</p>

                <pre className="bg-zinc-900/80 border border-zinc-800 rounded p-2 font-mono text-[11px] text-zinc-300 overflow-x-auto">
                  input: {JSON.stringify(c.input)}
                </pre>

                <div className="flex flex-wrap gap-2 pt-1">
                  {c.options.map((opt, i) => {
                    const isSelected =
                      resolved &&
                      JSON.stringify(resolved.expected) ===
                        JSON.stringify(opt.expected);
                    return (
                      <button
                        key={i}
                        onClick={() => selectOption(c, opt.expected)}
                        title={opt.rationale}
                        className={`text-xs px-2.5 py-1.5 rounded-md border transition inline-flex items-center gap-1.5 ${
                          isSelected
                            ? "bg-emerald-600 border-emerald-500 text-white font-medium"
                            : opt.recommended
                              ? "bg-zinc-900 border-emerald-500/50 text-zinc-200 hover:border-emerald-400"
                              : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-violet-400"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {opt.recommended && (
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                              isSelected
                                ? "bg-emerald-700/80 text-emerald-100"
                                : "bg-emerald-500/15 text-emerald-400"
                            }`}
                          >
                            Recommended
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {onAskAgentAboutCase && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const q = caseQuestions[c.id] ?? "";
                      await onAskAgentAboutCase(c, q);
                      setCaseQuestions((prev) => ({ ...prev, [c.id]: "" }));
                    }}
                    className="flex gap-2 pt-2 border-t border-zinc-800/80"
                  >
                    <input
                      value={caseQuestions[c.id] ?? ""}
                      onChange={(e) =>
                        setCaseQuestions((prev) => ({
                          ...prev,
                          [c.id]: e.target.value,
                        }))
                      }
                      placeholder={`Ask agent about ${c.id} (or leave blank to explain)...`}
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
      )}

      {/* Persisted Locked Assertions (always visible across reloads / tab switches) */}
      {standaloneLockedAssertions.length > 0 && (
        <div className="space-y-2.5">
          {cases.length > 0 && (
            <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 block pt-1">
              Locked Assertions in intent.yaml (
              {standaloneLockedAssertions.length})
            </span>
          )}
          {standaloneLockedAssertions.map((a) => {
            const linkedPhrase = a.binding_id
              ? bindingLabels.get(a.binding_id)
              : undefined;
            return (
              <div
                key={a.id}
                className="rounded-lg border p-3 space-y-2 bg-emerald-950/20 border-emerald-500/40"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-zinc-200">
                      {a.id}: {a.scenario}
                    </span>
                    {linkedPhrase && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                        → {linkedPhrase}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                      ✓ LOCKED
                    </span>
                    <button
                      type="button"
                      onClick={() => removeAssertion(a.id)}
                      className="text-zinc-500 hover:text-zinc-200 text-xs"
                      title="Remove assertion"
                    >
                      ✕
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <pre className="bg-zinc-900/80 border border-zinc-800 rounded p-2 font-mono text-[11px] text-zinc-300 overflow-x-auto">
                    input: {JSON.stringify(a.input, null, 2)}
                  </pre>
                  <pre className="bg-zinc-900/80 border border-zinc-800 rounded p-2 font-mono text-[11px] text-emerald-300 overflow-x-auto">
                    expected: {JSON.stringify(a.expected, null, 2)}
                  </pre>
                </div>

                {onAskAgentAboutCase && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const q = caseQuestions[a.id] ?? "";
                      await onAskAgentAboutCase(
                        {
                          id: a.id,
                          scenario: a.scenario,
                          question: a.scenario,
                          binding_id: a.binding_id,
                          input: a.input,
                          options: [
                            { label: "Current locked expected", expected: a.expected },
                            { label: "Revise expected outcome", expected: {} },
                          ],
                        },
                        q ||
                          `Review locked assertion ${a.id} and explain whether it still matches the codebase.`
                      );
                      setCaseQuestions((prev) => ({ ...prev, [a.id]: "" }));
                    }}
                    className="flex gap-2 pt-2 border-t border-zinc-800/80"
                  >
                    <input
                      value={caseQuestions[a.id] ?? ""}
                      onChange={(e) =>
                        setCaseQuestions((prev) => ({
                          ...prev,
                          [a.id]: e.target.value,
                        }))
                      }
                      placeholder={`Ask agent about ${a.id}...`}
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
      )}
    </div>
  );
}
