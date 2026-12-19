import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type StudioPhase } from "../mcp/useMcpAppBridge";

export const WALKTHROUGH_STORAGE_KEY =
  "railspec:v0.1:studio-walkthrough-dismissed";

export const AGENT_SETUP_PROMPT =
  "Read https://railspec.dev/llms.txt and set up RailSpec for this repository.";

export function isWalkthroughDismissed(): boolean {
  try {
    return localStorage.getItem(WALKTHROUGH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markWalkthroughDismissed(): void {
  try {
    localStorage.setItem(WALKTHROUGH_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export interface WalkthroughState {
  phase: StudioPhase;
  editMode: "edit" | "bind";
  issueCount: number;
  hasActiveIssue: boolean;
  bindingCount: number;
  assertionCount: number;
  invariantCount: number;
  isDemoTemplate: boolean;
  proxyConfigured: boolean;
}

interface StudioWalkthroughProps {
  active: boolean;
  state: WalkthroughState;
  onDismiss: () => void;
  onGoToPhase: (phase: StudioPhase) => void;
  onTriggerLint: () => void;
  onEnsureDemoLoaded: () => void;
  onStartBlankSpec: () => void;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface StepView {
  id: string;
  stepNumber: number;
  totalSteps: number;
  badge: string;
  title: string;
  description: string;
  why?: string;
  selector: string | null;
  tapHint?: string;
  completedHint?: string;
  preferSide?: "bottom" | "top" | "left" | "right";
  nextLabel?: string;
}

const TOTAL_GUIDED_STEPS = 7;

export function StudioWalkthrough({
  active,
  state,
  onDismiss,
  onGoToPhase,
  onTriggerLint,
  onEnsureDemoLoaded,
  onStartBlankSpec,
}: StudioWalkthroughProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<Rect | null>(null);
  const [domTick, setDomTick] = useState(0);
  const [promptCopied, setPromptCopied] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const prevIssueCountRef = useRef(state.issueCount);
  const [popoverSize, setPopoverSize] = useState({ width: 360, height: 220 });

  function handleCopyAgentPrompt() {
    navigator.clipboard?.writeText(AGENT_SETUP_PROMPT).then(() => {
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2200);
    }).catch(() => {});
  }

  // Reset to welcome step whenever walkthrough is re-opened
  useEffect(() => {
    if (active) {
      setStepIndex(0);
    }
  }, [active]);

  // Escape key dismisses walkthrough
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, onDismiss]);

  // Auto-advance Step 1 -> Step 2 as soon as the user taps "Lint Ambiguity"
  useEffect(() => {
    const prev = prevIssueCountRef.current;
    prevIssueCountRef.current = state.issueCount;
    if (!active) return;
    if (stepIndex === 1 && prev === 0 && state.issueCount > 0) {
      setStepIndex(2);
    }
  }, [active, stepIndex, state.issueCount]);

  // Observe DOM changes in Phase 2 / 3 so dynamic targets (e.g. generated edge-case cards) update immediately
  useEffect(() => {
    if (!active || stepIndex === 0) return;
    const observer = new MutationObserver(() => {
      setDomTick((t) => t + 1);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [active, stepIndex]);

  const hasElement = useCallback(
    (selector: string) => {
      void domTick;
      return Boolean(document.querySelector(selector));
    },
    [domTick]
  );

  const step: StepView | null = (() => {
    if (!active || stepIndex === 0) return null;

    if (stepIndex === 1) {
      return {
        id: "lint",
        stepNumber: 1,
        totalSteps: TOTAL_GUIDED_STEPS,
        badge: "Phase 1 · Typed NL",
        title: "Scan Plain English for Ambiguity",
        description:
          'Tap "Lint Ambiguity" to scan the plain-English requirement against the database schema below and highlight vague phrases.',
        why: 'Words like "active users" or "almost over" force engineers and AI coding agents to guess. RailSpec catches them up front.',
        selector: '[data-tour="lint-btn"]',
        tapHint: 'Tap "Lint Ambiguity"',
        preferSide: "bottom",
        nextLabel: "Lint & Continue →",
      };
    }

    if (stepIndex === 2) {
      if (state.bindingCount > 0) {
        return {
          id: "bind-done",
          stepNumber: 2,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 1 · Typed NL",
          title: "Typed Binding Locked!",
          description:
            "You turned a vague phrase into an exact, schema-backed rule. In real use, you'd do the same for the remaining amber phrases so nothing is left ambiguous — let's continue to see the live compiled outputs.",
          selector: '[data-tour="intent-editor"]',
          completedHint: `${state.bindingCount} binding${state.bindingCount === 1 ? "" : "s"} locked in intent.yaml`,
          preferSide: "bottom",
          nextLabel: "Next: Live Outputs →",
        };
      }
      if (state.hasActiveIssue) {
        return {
          id: "bind-pick",
          stepNumber: 2,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 1 · Typed NL",
          title: "Pick a Concrete Definition",
          description:
            "Tap one of the suggested schema-backed rules below (or type a custom rule) to lock it into bindings[].",
          why: "Locked bindings become the single source of truth for both humans and coding agents.",
          selector: '[data-tour="resolve-issue-card"]',
          tapHint: "Pick a suggestion",
          preferSide: "bottom",
          nextLabel: "Next: Live Outputs →",
        };
      }
      return {
        id: "bind-select",
        stepNumber: 2,
        totalSteps: TOTAL_GUIDED_STEPS,
        badge: "Phase 1 · Typed NL",
        title: "Tap an Amber Underlined Phrase",
        description:
          'Tap any wavy-underlined phrase like "active users" or "almost over" to choose an exact definition tied to your schema.',
        why: "Replacing fuzzy prose with typed bindings eliminates silent assumptions before any code is written.",
        selector: '[data-tour="intent-editor"]',
        tapHint: "Tap an amber phrase",
        preferSide: "bottom",
        nextLabel: "Next: Live Outputs →",
      };
    }

    if (stepIndex === 3) {
      return {
        id: "output",
        stepNumber: 3,
        totalSteps: TOTAL_GUIDED_STEPS,
        badge: "Shared IR · Compilers",
        title: "Live intent.yaml, Docs & Tests",
        description:
          "Try switching tabs to preview how your decisions compile live into intent.yaml, Agent Markdown (.md), Vitest (.ts), and Pytest (.py). You can copy or download here if you want, but you don't have to — when connected to your coding agent, RailSpec creates and syncs these files in your repo automatically.",
        why: "One shared intent.yaml drives agent specs, unit tests, and CI drift checks without manual copy-pasting.",
        selector: '[data-tour="output-pane"]',
        tapHint: "Switch output tabs",
        preferSide: "left",
        nextLabel: "Next: Edge Cases →",
      };
    }

    if (stepIndex === 4) {
      if (state.phase !== "p2") {
        return {
          id: "edge-tab",
          stepNumber: 4,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 2 · Edge Cases",
          title: "Switch to Edge Cases",
          description:
            'Tap "2. Edge Cases" to probe boundary conditions that usually only show up in production.',
          why: "Even clear rules have hidden edge cases (timezones, duplicate alerts, null values).",
          selector: '[data-tour="phase-p2"]',
          tapHint: 'Tap "2. Edge Cases"',
          preferSide: "bottom",
          nextLabel: "Open Edge Cases →",
        };
      }
      if (state.assertionCount > 0) {
        return {
          id: "edge-done",
          stepNumber: 4,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 2 · Edge Cases",
          title: "Edge Case Locked as a Test!",
          description:
            "That decision is now stored in assertions[] and compiled into runnable Vitest and Pytest tests on the right.",
          selector: '[data-tour="edge-case-panel"]',
          completedHint: `${state.assertionCount} assertion${state.assertionCount === 1 ? "" : "s"} locked`,
          preferSide: "bottom",
          nextLabel: "Next: Guardrails →",
        };
      }
      const hasCards = hasElement('[data-tour="edge-case-card"]');
      if (hasCards) {
        return {
          id: "edge-pick",
          stepNumber: 4,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 2 · Edge Cases",
          title: "Lock an Expected Outcome",
          description:
            'Tap one of the behavior buttons on a scenario card (or "Accept All Recommended") to lock it into assertions[].',
          why: "Locked edge cases turn tribal knowledge into deterministic pass/fail tests.",
          selector: '[data-tour="edge-case-card"]',
          tapHint: "Pick an outcome",
          preferSide: "bottom",
          nextLabel: "Next: Guardrails →",
        };
      }
      return {
        id: "edge-generate",
        stepNumber: 4,
        totalSteps: TOTAL_GUIDED_STEPS,
        badge: "Phase 2 · Edge Cases",
        title: "Generate Tricky Scenarios",
        description:
          'Tap "Generate Edge Cases" to surface boundary conditions for your spec and decide how the system should behave.',
        why: "Catching edge cases before coding saves hours of debugging later.",
        selector: '[data-tour="generate-edge-cases-btn"]',
        tapHint: 'Tap "Generate Edge Cases"',
        preferSide: "bottom",
        nextLabel: "Next: Guardrails →",
      };
    }

    if (stepIndex === 5) {
      if (state.phase !== "p3") {
        return {
          id: "guardrail-tab",
          stepNumber: 5,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 3 · Guardrails",
          title: "Switch to Runtime Guardrails",
          description:
            'Tap "3. Guardrails" to define hard safety rules that block risky agent tool calls before they execute.',
          why: "Unlike prompt instructions, RailSpec guardrails are evaluated deterministically with zero LLM in the loop.",
          selector: '[data-tour="phase-p3"]',
          tapHint: 'Tap "3. Guardrails"',
          preferSide: "bottom",
          nextLabel: "Open Guardrails →",
        };
      }
      if (state.invariantCount === 0) {
        return {
          id: "guardrail-add",
          stepNumber: 5,
          totalSteps: TOTAL_GUIDED_STEPS,
          badge: "Phase 3 · Guardrails",
          title: "Add Deterministic Guardrails",
          description:
            'Tap "Accept All Recommended" or "+ Add Guardrail" to enforce rules like blocking rm -rf or git push --force.',
          why: "These rules run inside MCP or PreToolUse hooks so coding agents cannot accidentally run destructive commands.",
          selector: hasElement('[data-tour="guardrail-accept-btn"]')
            ? '[data-tour="guardrail-accept-btn"]'
            : '[data-tour="guardrail-builder"]',
          tapHint: "Add a guardrail",
          preferSide: "bottom",
          nextLabel: "Next: Canvas & Drift →",
        };
      }
      return {
        id: "guardrail-sim",
        stepNumber: 5,
        totalSteps: TOTAL_GUIDED_STEPS,
        badge: "Phase 3 · Guardrails",
        title: "Test in the Live Simulator",
        description:
          'Tap "Intercept & Evaluate" to simulate an agent attempting rm -rf and watch RailSpec deterministically block it.',
        selector: '[data-tour="guardrail-simulator"]',
        tapHint: 'Tap "Intercept & Evaluate"',
        completedHint: `${state.invariantCount} guardrail${state.invariantCount === 1 ? "" : "s"} active`,
        preferSide: "top",
        nextLabel: "Next: Canvas & Drift →",
      };
    }

    if (stepIndex === 6) {
      return {
        id: "canvas-drift",
        stepNumber: 6,
        totalSteps: TOTAL_GUIDED_STEPS,
        badge: "Phases 4 & 5",
        title: "Spatial Canvas & Drift Verification",
        description:
          "4. Spatial Canvas gives you a visual graph of your entire spec. 5. Drift & Verify catches when requirements, schemas, or code fall out of sync with intent.yaml.",
        why: "Specs stay alive over time instead of rotting in a stale wiki.",
        selector: '[data-tour="phase-p4-p5"]',
        tapHint: "Try tabs 4 & 5",
        preferSide: "bottom",
        nextLabel: "Next: Your Own Work →",
      };
    }

    return {
      id: "your-work",
      stepNumber: 7,
      totalSteps: TOTAL_GUIDED_STEPS,
      badge: "Demos vs. Your Own Work",
      title: "Ready for Your Own Project?",
      description:
        "The two Demo Examples are offline playgrounds right here in the browser. For real projects, the main workflow is connecting RailSpec directly to your coding agent (Antigravity, Claude Code, Codex, Cursor) via npx railspec setup — it reads your repo schemas and creates/syncs intent.yaml and tests for you (no API key needed). You can also use + New Spec, Load, or Download here anytime to draft or inspect a spec manually.",
      selector: '[data-tour="toolbar-work-modes"]',
      preferSide: "bottom",
      nextLabel: "Finish Tour",
    };
  })();

  // Measure target element & keep spotlight synced on resize/scroll
  const measureTarget = useCallback(() => {
    if (!step?.selector) {
      setTargetRect(null);
      return;
    }
    const el = document.querySelector<HTMLElement>(step.selector);
    if (!el) {
      setTargetRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setTargetRect({
      top: r.top,
      left: r.left,
      width: r.width,
      height: r.height,
    });
  }, [step?.selector]);

  useLayoutEffect(() => {
    if (!active || !step?.selector) {
      setTargetRect(null);
      return;
    }
    const el = document.querySelector<HTMLElement>(step.selector);
    if (el) {
      const r = el.getBoundingClientRect();
      const outOfView =
        r.top < 16 ||
        r.bottom > window.innerHeight - 16 ||
        r.left < 0 ||
        r.right > window.innerWidth;
      if (outOfView) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
    measureTarget();
    const raf = window.requestAnimationFrame(measureTarget);
    return () => window.cancelAnimationFrame(raf);
  }, [active, step?.id, step?.selector, measureTarget, domTick]);

  useEffect(() => {
    if (!active || !step?.selector) return;
    const onUpdate = () => measureTarget();
    window.addEventListener("resize", onUpdate);
    window.addEventListener("scroll", onUpdate, true);
    const el = document.querySelector<HTMLElement>(step.selector);
    const ro =
      typeof ResizeObserver !== "undefined" && el
        ? new ResizeObserver(onUpdate)
        : null;
    if (ro && el) ro.observe(el);
    return () => {
      window.removeEventListener("resize", onUpdate);
      window.removeEventListener("scroll", onUpdate, true);
      ro?.disconnect();
    };
  }, [active, step?.selector, measureTarget]);

  // Measure popover card dimensions so viewport clamping is exact
  useLayoutEffect(() => {
    if (!popoverRef.current) return;
    const r = popoverRef.current.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      setPopoverSize({ width: r.width, height: r.height });
    }
  }, [step?.id, step?.description, active]);

  if (!active) return null;

  // Step 0: Centered Welcome Dialog clearly separating Demo Examples vs Your Own Work
  if (stepIndex === 0) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/80 backdrop-blur-[2px] p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rs-tour-welcome-title"
      >
        <div className="w-full max-w-xl rounded-2xl border border-indigo-500/40 bg-zinc-900 shadow-2xl shadow-black/60 p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/35 text-indigo-300">
                Interactive Studio Tour · ~1 min
              </span>
              <h2
                id="rs-tour-welcome-title"
                className="text-lg font-semibold text-zinc-100 pt-1"
              >
                Welcome to RailSpec Studio
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Turn vague plain-English requirements into an executable{" "}
                <code className="text-indigo-300 font-mono">intent.yaml</code>{" "}
                contract — with typed rules, edge-case tests, and deterministic
                guardrails that AI coding agents can&apos;t skip.
              </p>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Skip walkthrough"
              className="text-zinc-500 hover:text-zinc-200 text-sm px-2 py-1 rounded-md hover:bg-zinc-800 transition"
            >
              ✕
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-indigo-500/35 bg-indigo-950/20 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-indigo-200">
                  1. Try a Built-In Demo
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                  Offline Ready
                </span>
              </div>
              <p className="text-[11px] text-zinc-300 leading-relaxed">
                Explore{" "}
                <strong className="text-zinc-100">Trial Expiry Notifier</strong>{" "}
                or <strong className="text-zinc-100">Refund Policy</strong>{" "}
                right in your browser. Pre-built linting, edge cases, and
                guardrail simulation work with zero setup.
              </p>
            </div>

            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-200">
                  2. Use for Your Own Work
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                  Your Repo
                </span>
              </div>
              <p className="text-[11px] text-zinc-300 leading-relaxed">
                For real repos, paste a 1-line setup prompt into your AI coding
                agent (or run{" "}
                <code className="font-mono text-zinc-200">
                  npx railspec setup
                </code>
                ) — your agent creates and syncs{" "}
                <code className="font-mono text-emerald-300">intent.yaml</code>{" "}
                and tests automatically (no API key needed).
              </p>
              <button
                type="button"
                onClick={handleCopyAgentPrompt}
                title={`Copies: "${AGENT_SETUP_PROMPT}"`}
                className="mt-1 inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 font-medium transition cursor-pointer"
              >
                {promptCopied
                  ? "✓ Prompt copied — paste in agent chat"
                  : "Copy Agent Setup Prompt"}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-zinc-800">
            <button
              type="button"
              onClick={onDismiss}
              className="text-xs px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 transition"
            >
              Skip for now
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onStartBlankSpec();
                  onDismiss();
                }}
                className="text-xs px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-950 hover:border-emerald-400 text-zinc-200 font-medium transition"
              >
                Start My Own Blank Spec
              </button>
              <button
                type="button"
                onClick={() => {
                  onEnsureDemoLoaded();
                  onGoToPhase("p1");
                  setStepIndex(1);
                }}
                className="text-xs px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shadow-md shadow-indigo-950/60 transition"
              >
                Start Guided Tour →
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!step) return null;

  function handleNext() {
    if (stepIndex === 1) {
      if (state.issueCount === 0 && state.bindingCount === 0) {
        onTriggerLint();
      }
      setStepIndex(2);
      return;
    }
    if (stepIndex === 3) {
      onGoToPhase("p2");
      setStepIndex(4);
      return;
    }
    if (stepIndex === 4 && state.phase !== "p2") {
      onGoToPhase("p2");
      return;
    }
    if (stepIndex === 4) {
      onGoToPhase("p3");
      setStepIndex(5);
      return;
    }
    if (stepIndex === 5 && state.phase !== "p3") {
      onGoToPhase("p3");
      return;
    }
    if (stepIndex >= TOTAL_GUIDED_STEPS) {
      onDismiss();
      return;
    }
    setStepIndex((i) => i + 1);
  }

  function handleBack() {
    if (stepIndex <= 1) {
      setStepIndex(0);
      return;
    }
    const prev = stepIndex - 1;
    if (prev <= 3) onGoToPhase("p1");
    else if (prev === 4) onGoToPhase("p2");
    else if (prev === 5) onGoToPhase("p3");
    setStepIndex(prev);
  }

  // Compute spotlight cutout with 6px breathing room
  const pad = 6;
  const spot = targetRect
    ? {
        top: Math.max(0, targetRect.top - pad),
        left: Math.max(0, targetRect.left - pad),
        width: targetRect.width + pad * 2,
        height: targetRect.height + pad * 2,
      }
    : null;

  // Compute popover card position clamped to viewport
  const margin = 14;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const cardW = Math.min(368, vw - margin * 2);
  const cardH = popoverSize.height;

  let cardTop = vh - cardH - margin;
  let cardLeft = vw - cardW - margin;

  if (spot) {
    const gap = 14;
    const spaceBelow = vh - (spot.top + spot.height);
    const spaceAbove = spot.top;
    const spaceLeft = spot.left;
    const spaceRight = vw - (spot.left + spot.width);

    if (step.preferSide === "left" && spaceLeft >= cardW + gap + margin) {
      cardLeft = spot.left - cardW - gap;
      cardTop = spot.top + 12;
    } else if (
      step.preferSide === "top" &&
      spaceAbove >= cardH + gap + margin
    ) {
      cardTop = spot.top - cardH - gap;
      cardLeft = spot.left;
    } else if (spaceBelow >= cardH + gap + margin) {
      cardTop = spot.top + spot.height + gap;
      cardLeft = spot.left;
    } else if (spaceAbove >= cardH + gap + margin) {
      cardTop = spot.top - cardH - gap;
      cardLeft = spot.left;
    } else if (spaceRight >= cardW + gap + margin) {
      cardLeft = spot.left + spot.width + gap;
      cardTop = spot.top;
    } else if (spaceLeft >= cardW + gap + margin) {
      cardLeft = spot.left - cardW - gap;
      cardTop = spot.top;
    } else {
      // Fallback: anchor neatly to bottom-right
      cardTop = vh - cardH - margin;
      cardLeft = vw - cardW - margin;
    }

    cardLeft = Math.max(margin, Math.min(cardLeft, vw - cardW - margin));
    cardTop = Math.max(margin, Math.min(cardTop, vh - cardH - margin));
  }

  return (
    <>
      {/* Non-blocking dimmed spotlight panels around the target so the user can tap right through */}
      {spot && (
        <div className="fixed inset-0 z-40 pointer-events-none" aria-hidden="true">
          {/* Top */}
          <div
            className="fixed bg-zinc-950/60 transition-all duration-200"
            style={{ top: 0, left: 0, right: 0, height: spot.top }}
          />
          {/* Bottom */}
          <div
            className="fixed bg-zinc-950/60 transition-all duration-200"
            style={{
              top: spot.top + spot.height,
              left: 0,
              right: 0,
              bottom: 0,
            }}
          />
          {/* Left */}
          <div
            className="fixed bg-zinc-950/60 transition-all duration-200"
            style={{
              top: spot.top,
              left: 0,
              width: spot.left,
              height: spot.height,
            }}
          />
          {/* Right */}
          <div
            className="fixed bg-zinc-950/60 transition-all duration-200"
            style={{
              top: spot.top,
              left: spot.left + spot.width,
              right: 0,
              height: spot.height,
            }}
          />

          {/* Glowing ring + optional pulsing tap-hint badge on the target */}
          <div
            className="fixed rounded-xl border-2 border-indigo-400 shadow-[0_0_0_4px_rgba(99,102,241,0.22),0_0_24px_rgba(99,102,241,0.35)] transition-all duration-200 rs-tour-ring"
            style={{
              top: spot.top,
              left: spot.left,
              width: spot.width,
              height: spot.height,
            }}
          >
            {step.tapHint && (
              <div className="absolute -top-3.5 right-2 inline-flex items-center gap-1.5 rounded-full bg-indigo-500 text-white text-[10px] font-semibold px-2.5 py-0.5 shadow-lg shadow-indigo-950/70 whitespace-nowrap rs-tour-hint-pill">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-300 rs-live-dot" />
                <span>{step.tapHint}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Anchored Walkthrough Popover */}
      <div
        ref={popoverRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby="rs-tour-step-title"
        style={{
          top: cardTop,
          left: cardLeft,
          width: cardW,
        }}
        className="fixed z-50 rounded-xl border border-indigo-500/50 bg-zinc-900/98 backdrop-blur-md shadow-2xl shadow-black/75 p-4 space-y-3 transition-all duration-200"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-indigo-300">
              {step.badge}
            </span>
            <span className="text-[10px] font-mono text-zinc-500">
              {step.stepNumber} / {step.totalSteps}
            </span>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="text-[11px] text-zinc-400 hover:text-zinc-100 px-1.5 py-0.5 rounded hover:bg-zinc-800 transition"
            title="Dismiss walkthrough (Esc)"
          >
            Skip ✕
          </button>
        </div>

        <div className="space-y-1.5">
          <h3
            id="rs-tour-step-title"
            className="text-sm font-semibold text-zinc-100"
          >
            {step.title}
          </h3>
          <p className="text-xs text-zinc-300 leading-relaxed">
            {step.description}
          </p>
          {step.why && (
            <p className="text-[11px] text-zinc-400 leading-relaxed border-l-2 border-indigo-500/50 pl-2.5">
              <strong className="text-zinc-300">Why:</strong> {step.why}
            </p>
          )}
          {step.completedHint && (
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300">
              <span>✓</span>
              <span>{step.completedHint}</span>
            </div>
          )}
        </div>

        {/* Progress dots */}
        <div className="flex items-center gap-1 pt-0.5" aria-hidden="true">
          {Array.from({ length: TOTAL_GUIDED_STEPS }).map((_, idx) => {
            const dotStep = idx + 1;
            const isCurrent = dotStep === step.stepNumber;
            const isPast = dotStep < step.stepNumber;
            return (
              <span
                key={dotStep}
                className={`h-1 rounded-full transition-all ${
                  isCurrent
                    ? "w-5 bg-indigo-400"
                    : isPast
                      ? "w-2 bg-emerald-400/80"
                      : "w-2 bg-zinc-700"
                }`}
              />
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-800">
          <button
            type="button"
            onClick={handleBack}
            className="text-xs px-2.5 py-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition"
          >
            ← Back
          </button>

          <div className="flex items-center gap-2">
            {stepIndex === TOTAL_GUIDED_STEPS && (
              <button
                type="button"
                onClick={handleCopyAgentPrompt}
                title={`Copies: "${AGENT_SETUP_PROMPT}"`}
                className="text-xs px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/30 hover:border-emerald-400 text-emerald-200 font-medium transition cursor-pointer"
              >
                {promptCopied ? "✓ Prompt Copied" : "Copy Agent Prompt"}
              </button>
            )}
            <button
              type="button"
              onClick={handleNext}
              className="text-xs px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-semibold transition"
            >
              {step.nextLabel ?? "Next →"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
