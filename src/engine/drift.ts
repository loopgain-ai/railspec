import { type IntentGraph } from "../ir/schema";
import { type ResolvedIntentGraph } from "../ir/resolver";
import { INVARIANT_RULE_REGEX } from "../runtime/guardrail";

export type DriftSeverity = "error" | "warning";
export type DriftCategory =
  | "binding"
  | "assertion"
  | "invariant"
  | "layout"
  | "tests";

export interface DriftFinding {
  id: string;
  severity: DriftSeverity;
  category: DriftCategory;
  nodeId?: string;
  message: string;
  suggestion: string;
  fixable?: boolean;
}

export interface DriftReport {
  clean: boolean;
  errorCount: number;
  warningCount: number;
  findings: DriftFinding[];
  driftedNodeIds: string[];
}

export interface DriftCheckOptions {
  /** Optional compiled test file text (.ts, .py, _test.go, etc.) to verify assertions[] coverage */
  compiledTestText?: string;
  /** Optional additional schema text from workspace files (SQL/Prisma/TS/Python) */
  workspaceSchemaText?: string;
  /** Optional synchronous workspace file reader (provided by CLI & MCP server) to verify `path#Symbol` schema_refs directly on disk */
  readWorkspaceFile?: (relativePath: string) => string | null;
  /** Optional resolved extends/pack graph for glossary divergence, baseline override, and dangling override drift checks */
  resolved?: ResolvedIntentGraph;
}

const FILE_REF_EXT_REGEX =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|sql|prisma|go|rs|rb|java|kt|cs|php|graphql|gql|json|ya?ml)$/i;

function looksLikeWorkspaceFilePath(candidate: string): boolean {
  return candidate.includes("/") || FILE_REF_EXT_REGEX.test(candidate);
}

function extractSchemaTokens(schemaText: string): Set<string> {
  const tokens = new Set<string>();
  const matches = schemaText.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [];
  for (const m of matches) {
    tokens.add(m.toLowerCase());
  }
  return tokens;
}

export function detectGraphDrift(
  graph: IntentGraph,
  options: DriftCheckOptions = {}
): DriftReport {
  const findings: DriftFinding[] = [];
  const isPack = graph.kind === "pack";
  const raw = graph.intent?.raw ?? "";

  // 1. Phase 1 Binding offset, overlap & schema_ref drift
  const seenPhrases = new Set<string>();
  const sortedBindings = [...graph.bindings].sort(
    (a, b) => (a.start ?? 0) - (b.start ?? 0)
  );

  const combinedSchema = [
    graph.intent?.schema_context ?? "",
    options.workspaceSchemaText ?? "",
  ]
    .join("\n")
    .trim();
  const schemaTokens = combinedSchema
    ? extractSchemaTokens(combinedSchema)
    : null;

  const knownToolRefs = new Set<string>();
  for (const inv of graph.invariants) {
    for (const t of inv.tools ?? []) {
      knownToolRefs.add(t);
    }
  }
  for (const b of graph.bindings) {
    if (b.type === "action" && b.schema_ref) {
      knownToolRefs.add(b.schema_ref);
    }
  }

  for (let i = 0; i < sortedBindings.length; i++) {
    const b = sortedBindings[i];

    if (seenPhrases.has(b.phrase)) {
      findings.push({
        id: `binding-dup-${b.id}`,
        severity: "warning",
        category: "binding",
        nodeId: b.id,
        message: `Duplicate binding for phrase "${b.phrase}" (${b.id}).`,
        suggestion: "Remove the duplicate binding entry in intent.yaml.",
      });
    }
    seenPhrases.add(b.phrase);

    if (!isPack && typeof b.start === "number" && typeof b.end === "number") {
      const sliced = raw.slice(b.start, b.end);
      if (sliced !== b.phrase) {
        const actualIdx = raw.indexOf(b.phrase);
        if (actualIdx === -1) {
          findings.push({
            id: `binding-missing-${b.id}`,
            severity: "error",
            category: "binding",
            nodeId: b.id,
            message: `Bound phrase "${b.phrase}" (${b.id}) no longer exists in intent.raw.`,
            suggestion:
              "Re-bind or remove this stale binding so intent.raw and bindings[] stay aligned.",
          });
        } else {
          findings.push({
            id: `binding-offset-${b.id}`,
            severity: "warning",
            category: "binding",
            nodeId: b.id,
            message: `Binding "${b.phrase}" (${b.id}) offsets [${b.start}, ${b.end}] drifted from intent.raw (actual index ${actualIdx}).`,
            suggestion: "Run auto-fix to re-sync binding character offsets.",
            fixable: true,
          });
        }
      }

      if (i > 0) {
        const prev = sortedBindings[i - 1];
        if (typeof prev.end === "number" && b.start < prev.end) {
          findings.push({
            id: `binding-overlap-${b.id}`,
            severity: "error",
            category: "binding",
            nodeId: b.id,
            message: `Binding "${b.phrase}" (${b.id}) overlaps "${prev.phrase}" (${prev.id}).`,
            suggestion: "Adjust or remove one of the overlapping bindings.",
          });
        }
      }
    }

    // Verify file#symbol refs directly on disk when a workspace reader is provided,
    // falling back to schema_context / workspaceSchemaText token checks otherwise.
    if (b.schema_ref) {
      const hashIdx = b.schema_ref.indexOf("#");
      const filePart =
        hashIdx > 0 ? b.schema_ref.slice(0, hashIdx).trim() : b.schema_ref.trim();
      const symbolPart =
        hashIdx > 0 ? b.schema_ref.slice(hashIdx + 1).trim() : "";

      if (options.readWorkspaceFile && looksLikeWorkspaceFilePath(filePart)) {
        const fileText = options.readWorkspaceFile(filePart);
        if (fileText === null) {
          findings.push({
            id: `binding-file-${b.id}`,
            severity: "error",
            category: "binding",
            nodeId: b.id,
            message: `Binding "${b.phrase}" references "${filePart}" in schema_ref "${b.schema_ref}", but that file was not found in the workspace.`,
            suggestion:
              "Update schema_ref to point to an existing workspace file.",
          });
        } else if (symbolPart) {
          const fileTokens = extractSchemaTokens(fileText);
          const symbolSegments = symbolPart
            .split(".")
            .map((s) => s.trim())
            .filter(Boolean);
          const hasAllSegments =
            symbolSegments.length > 0 &&
            symbolSegments.every((seg) => fileTokens.has(seg.toLowerCase()));
          if (!hasAllSegments) {
            findings.push({
              id: `binding-symbol-${b.id}`,
              severity: "error",
              category: "binding",
              nodeId: b.id,
              message: `Binding "${b.phrase}" references symbol "${symbolPart}" in "${filePart}", which was not found in that file.`,
              suggestion: `Verify whether "${symbolPart}" was renamed or moved in ${filePart} and update schema_ref.`,
            });
          }
        }
      } else if (
        b.type !== "action" &&
        !knownToolRefs.has(b.schema_ref) &&
        schemaTokens
      ) {
        const symbolTarget = hashIdx > 0 ? symbolPart : b.schema_ref;
        const parts = symbolTarget.split(".");
        const leaf = parts[parts.length - 1]?.toLowerCase();
        if (leaf && !schemaTokens.has(leaf)) {
          findings.push({
            id: `binding-schema-${b.id}`,
            severity: "error",
            category: "binding",
            nodeId: b.id,
            message: `Binding "${b.phrase}" references "${b.schema_ref}", but "${leaf}" was not found in schema_context.`,
            suggestion:
              "Update schema_context or schema_ref to match the current schema field name.",
          });
        }
      }
    }
  }

  // 2. Phase 2 Assertion ID uniqueness & Vitest sync drift
  const seenAssertions = new Set<string>();
  for (const a of graph.assertions) {
    if (seenAssertions.has(a.id)) {
      findings.push({
        id: `assertion-dup-${a.id}`,
        severity: "error",
        category: "assertion",
        nodeId: a.id,
        message: `Duplicate assertion ID "${a.id}".`,
        suggestion: "Assign a unique ID to each assertion.",
      });
    }
    seenAssertions.add(a.id);

    if (
      options.compiledTestText !== undefined &&
      !options.compiledTestText.includes(a.id)
    ) {
      findings.push({
        id: `test-missing-${a.id}`,
        severity: "error",
        category: "tests",
        nodeId: a.id,
        message: `Locked assertion "${a.id}" (${a.scenario}) is missing from the test file.`,
        suggestion:
          "Re-run `railspec compile --format vitest` (or `--format pytest`) or add a test referencing this assertion ID.",
      });
    }
  }

  // 3. Phase 3 Invariant parseability, ID uniqueness & duplicate/conflicting rule drift
  const seenInvariants = new Set<string>();
  const seenRuleSignatures = new Map<
    string,
    { id: string; on_violation: string }
  >();
  for (const inv of graph.invariants) {
    if (seenInvariants.has(inv.id)) {
      findings.push({
        id: `invariant-dup-${inv.id}`,
        severity: "error",
        category: "invariant",
        nodeId: inv.id,
        message: `Duplicate invariant ID "${inv.id}".`,
        suggestion: "Assign a unique ID to each runtime invariant.",
      });
    }
    seenInvariants.add(inv.id);

    const normalizedRuleKey = [
      inv.rule.trim().replace(/\s+/g, " "),
      (inv.when ?? "").trim().replace(/\s+/g, " "),
      (inv.tools ?? [])
        .map((t) => t.trim().toLowerCase())
        .sort()
        .join(","),
    ].join("|");
    const priorRule = seenRuleSignatures.get(normalizedRuleKey);
    if (priorRule && priorRule.id !== inv.id) {
      if (priorRule.on_violation !== inv.on_violation) {
        findings.push({
          id: `invariant-conflict-${inv.id}`,
          severity: "warning",
          category: "invariant",
          nodeId: inv.id,
          message: `Invariant "${inv.id}" duplicates "${priorRule.id}" (${inv.rule}) with conflicting on_violation ("${priorRule.on_violation}" vs "${inv.on_violation}").`,
          suggestion: `Remove the duplicate invariant and keep a single rule with the intended on_violation action.`,
        });
      } else {
        findings.push({
          id: `invariant-dup-rule-${inv.id}`,
          severity: "warning",
          category: "invariant",
          nodeId: inv.id,
          message: `Invariant "${inv.id}" duplicates "${priorRule.id}" (${inv.rule}).`,
          suggestion: `Remove the redundant invariant "${inv.id}" from intent.yaml.`,
        });
      }
    } else {
      seenRuleSignatures.set(normalizedRuleKey, {
        id: inv.id,
        on_violation: inv.on_violation,
      });
    }

    if (inv.when && !INVARIANT_RULE_REGEX.test(inv.when.trim())) {
      findings.push({
        id: `invariant-when-syntax-${inv.id}`,
        severity: "error",
        category: "invariant",
        nodeId: inv.id,
        message: `Invariant ${inv.id} when-clause "${inv.when}" cannot be parsed by GuardrailEngine and will fail closed at runtime.`,
        suggestion:
          "Use syntax `<field> <op> <value>` for `when` (e.g. `env == 'prod'`).",
      });
    }

    const ruleMatch = inv.rule.trim().match(INVARIANT_RULE_REGEX);
    if (!ruleMatch) {
      findings.push({
        id: `invariant-syntax-${inv.id}`,
        severity: "error",
        category: "invariant",
        nodeId: inv.id,
        message: `Invariant ${inv.id} rule "${inv.rule}" cannot be parsed by GuardrailEngine and will fail closed at runtime.`,
        suggestion:
          "Use syntax `<field> <op> <value>` where `<op>` is one of <=, >=, <, >, ==, !=, contains, !contains.",
      });
    } else {
      const [, field, op] = ruleMatch;
      const hasToolScope = Array.isArray(inv.tools) && inv.tools.length > 0;
      if (field === "path" && !hasToolScope) {
        findings.push({
          id: `invariant-unscoped-path-${inv.id}`,
          severity: "warning",
          category: "invariant",
          nodeId: inv.id,
          message: `Invariant ${inv.id} ("${inv.rule}") has no tools scope, so it will also fire on read-only tools like read_file.`,
          suggestion:
            "Add tools: [file_write] (portable across Antigravity, Claude Code, Codex, and Cursor) to guard file modifications only.",
        });
      }
      if (
        field === "content" &&
        op === "!contains" &&
        inv.on_violation === "block_call"
      ) {
        findings.push({
          id: `invariant-broad-content-block-${inv.id}`,
          severity: "warning",
          category: "invariant",
          nodeId: inv.id,
          message: `Invariant ${inv.id} ("${inv.rule}") uses hard block_call on content, which can lock out editing docs, tests, or intent.yaml when they mention that substring.`,
          suggestion:
            "Use on_violation: require_approval (and optionally tools: [file_write]) so docs/tests remain editable.",
        });
      }
    }
  }

  // 4. Phase 4 Layout orphan drift
  if (graph.layout?.nodes) {
    const validNodeIds = new Set<string>([
      "intent-root",
      ...graph.bindings.map((b) => b.id),
      ...graph.assertions.map((a) => a.id),
      ...graph.invariants.map((inv) => inv.id),
    ]);

    for (const node of graph.layout.nodes) {
      if (!validNodeIds.has(node.id)) {
        findings.push({
          id: `layout-orphan-${node.id}`,
          severity: "warning",
          category: "layout",
          nodeId: node.id,
          message: `Spatial Canvas layout node "${node.id}" references a deleted or non-existent IR item.`,
          suggestion: "Run auto-fix to prune orphaned layout.nodes[] entries.",
          fixable: true,
        });
      }
    }
  }

  // 5. Inherited pack / registry drift checks (edge-01, edge-04, edge-08)
  if (options.resolved) {
    for (const div of options.resolved.glossaryDivergences) {
      findings.push({
        id: `glossary-divergence-${div.localBindingId}`,
        severity: "warning",
        category: "binding",
        nodeId: div.localBindingId,
        message: `Local definition of "${div.phrase}" (${div.localBindingId}) diverges from inherited glossary ${div.glossaryQualifiedId}.`,
        suggestion: `Reference \`from: "${div.glossaryQualifiedId}"\` to stay aligned with the org glossary, or document the intentional local exception.`,
      });
    }

    for (const app of options.resolved.appliedOverrides) {
      if (app.targetInvariant.baseline) {
        findings.push({
          id: `baseline-override-${app.override.target}`,
          severity: "warning",
          category: "invariant",
          nodeId: app.override.target,
          message: `Org baseline invariant "${app.override.target}" is overridden (${app.override.action}): "${app.override.reason}".`,
          suggestion:
            "Confirm this baseline override is still necessary and reviewed by a team lead.",
        });
      }
    }

    for (const dangling of options.resolved.danglingOverrides) {
      findings.push({
        id: `dangling-override-${dangling.target}`,
        severity: "warning",
        category: "invariant",
        nodeId: dangling.target,
        message: `Override target "${dangling.target}" no longer exists in any extended pack.`,
        suggestion:
          "Run auto-fix to prune this stale override or update it to match the renamed rule ID.",
        fixable: true,
      });
    }
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const driftedNodeIds = Array.from(
    new Set(
      findings
        .map((f) => f.nodeId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );

  return {
    clean: findings.length === 0,
    errorCount,
    warningCount,
    findings,
    driftedNodeIds,
  };
}

/**
 * Deterministically repairs fixable structural drift:
 * - Re-syncs binding start/end offsets when phrase still exists in intent.raw
 * - Prunes orphaned layout.nodes[] entries
 */
export function reconcileStructuralDrift(
  graph: IntentGraph,
  resolved?: ResolvedIntentGraph
): {
  graph: IntentGraph;
  fixedCount: number;
} {
  let fixedCount = 0;
  const isPack = graph.kind === "pack";
  const raw = graph.intent?.raw ?? "";

  const nextBindings = isPack
    ? graph.bindings
    : graph.bindings.map((b) => {
        if (
          typeof b.start === "number" &&
          typeof b.end === "number" &&
          raw.slice(b.start, b.end) !== b.phrase
        ) {
          const idx = raw.indexOf(b.phrase);
          if (idx !== -1) {
            fixedCount++;
            return { ...b, start: idx, end: idx + b.phrase.length };
          }
        }
        return b;
      });

  let nextOverrides = graph.overrides;
  if (resolved && graph.overrides?.length && resolved.danglingOverrides.length > 0) {
    const danglingTargets = new Set(resolved.danglingOverrides.map((d) => d.target));
    const keptOverrides = graph.overrides.filter((ov) => !danglingTargets.has(ov.target));
    const prunedOverrides = graph.overrides.length - keptOverrides.length;
    if (prunedOverrides > 0) {
      fixedCount += prunedOverrides;
      nextOverrides = keptOverrides.length > 0 ? keptOverrides : undefined;
    }
  }

  const validNodeIds = new Set<string>([
    "intent-root",
    ...nextBindings.map((b) => b.id),
    ...graph.assertions.map((a) => a.id),
    ...graph.invariants.map((inv) => inv.id),
  ]);

  let nextLayout = graph.layout;
  if (graph.layout?.nodes) {
    const kept = graph.layout.nodes.filter((n) => validNodeIds.has(n.id));
    const pruned = graph.layout.nodes.length - kept.length;
    if (pruned > 0) {
      fixedCount += pruned;
      nextLayout = kept.length > 0 ? { nodes: kept } : undefined;
    }
  }

  return {
    graph: {
      ...graph,
      bindings: nextBindings,
      ...(nextOverrides !== undefined ? { overrides: nextOverrides } : { overrides: undefined }),
      layout: nextLayout,
    },
    fixedCount,
  };
}

export const DRIFT_REPORTS_DIR = ".railspec/reports";

export function defaultDriftReportRelativePath(
  specId: string,
  date: Date = new Date()
): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const safeId =
    specId
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "intent";
  return `${DRIFT_REPORTS_DIR}/${yyyy}-${mm}-${dd}_${safeId}_drift_report.md`;
}

export function formatDriftReportMarkdown(
  graph: IntentGraph,
  report: DriftReport,
  options: {
    specPath?: string | null;
    fixedCount?: number;
    generatedAt?: Date;
  } = {}
): string {
  const timestamp = (options.generatedAt ?? new Date()).toISOString();
  const status = report.clean
    ? "CLEAN (0 errors, 0 warnings)"
    : `DRIFT DETECTED (${report.errorCount} error(s), ${report.warningCount} warning(s))`;

  const lines: string[] = [
    `# RailSpec Drift Report — \`${graph.id}\``,
    "",
    `- **Generated:** ${timestamp}`,
    `- **Status:** ${status}`,
  ];

  if (options.specPath) {
    lines.push(`- **Spec:** \`${options.specPath}\``);
  }
  if (typeof options.fixedCount === "number" && options.fixedCount > 0) {
    lines.push(`- **Auto-fixed:** ${options.fixedCount} structural issue(s)`);
  }

  lines.push("", "## Tier 1 Structural Findings", "");

  if (report.findings.length === 0) {
    lines.push("No structural drift detected.");
  } else {
    for (const f of report.findings) {
      const nodeSuffix = f.nodeId ? ` · node \`${f.nodeId}\`` : "";
      lines.push(
        `- **[${f.severity.toUpperCase()}]** (\`${f.category}\`${nodeSuffix}) ${f.message}`,
        `  - *Suggestion:* ${f.suggestion}`
      );
    }
  }

  lines.push(
    "",
    "## Tier 2 Semantic Review Checklist",
    "",
    "- [ ] Verify every binding in `bindings[]` matches live schema/type names and business logic.",
    "- [ ] Verify every locked edge case in `assertions[]` has passing runtime behavior and tests.",
    "- [ ] Verify every runtime rule in `invariants[]` references real tool names and payload keys.",
    ""
  );

  return lines.join("\n");
}

// ============================================================================
// M2: Contract Diff Engine (base vs. head) & PR Sticky Comment Formatter
// ============================================================================

export type GuardrailChangeKind =
  | "removed"
  | "weakened"
  | "modified"
  | "tightened"
  | "added"
  | "baseline_override_added";

export interface GuardrailChange {
  id: string;
  kind: GuardrailChangeKind;
  baseRule?: string;
  headRule?: string;
  detail: string;
}

export interface ContractDiffOptions {
  /** In strict mode, dropped edge-case assertions become errors instead of warnings */
  strict?: boolean;
}

export interface ContractDiffResult {
  guardrailChanges: GuardrailChange[];
  droppedAssertionIds: string[];
  addedAssertionIds: string[];
  report: DriftReport;
}

const ON_VIOLATION_RANK: Record<
  IntentGraph["invariants"][number]["on_violation"],
  number
> = {
  block_call: 3,
  halt_and_alert: 2,
  require_approval: 1,
};

function parseNumericBound(
  rule: string
): { field: string; op: "<=" | "<" | ">=" | ">"; value: number } | null {
  const m = rule.trim().match(INVARIANT_RULE_REGEX);
  if (!m) return null;
  const [, field, op, rawVal] = m;
  if (op !== "<=" && op !== "<" && op !== ">=" && op !== ">") return null;
  const trimmed = rawVal.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return { field, op, value: num };
}

function compareRuleStrictness(
  baseRule: string,
  headRule: string
): "same" | "tightened" | "weakened" | "modified" {
  if (baseRule.trim() === headRule.trim()) return "same";

  const bNum = parseNumericBound(baseRule);
  const hNum = parseNumericBound(headRule);
  if (bNum && hNum && bNum.field === hNum.field) {
    const bUpper = bNum.op === "<=" || bNum.op === "<";
    const hUpper = hNum.op === "<=" || hNum.op === "<";
    const bLower = bNum.op === ">=" || bNum.op === ">";
    const hLower = hNum.op === ">=" || hNum.op === ">";

    if (bUpper && hUpper) {
      if (hNum.value > bNum.value) return "weakened";
      if (hNum.value < bNum.value) return "tightened";
      // Same numeric value: < is strictly tighter than <=
      if (bNum.op === "<" && hNum.op === "<=") return "weakened";
      if (bNum.op === "<=" && hNum.op === "<") return "tightened";
      return "same";
    }
    if (bLower && hLower) {
      if (hNum.value < bNum.value) return "weakened";
      if (hNum.value > bNum.value) return "tightened";
      // Same numeric value: > is strictly tighter than >=
      if (bNum.op === ">" && hNum.op === ">=") return "weakened";
      if (bNum.op === ">=" && hNum.op === ">") return "tightened";
      return "same";
    }
  }

  return "modified";
}

function isToolsScopeNarrowed(
  baseTools?: readonly string[],
  headTools?: readonly string[]
): boolean {
  const bHas = Array.isArray(baseTools) && baseTools.length > 0;
  const hHas = Array.isArray(headTools) && headTools.length > 0;
  if (!bHas && hHas) return true; // Unscoped (global) -> restricted to specific tools
  if (!bHas && !hHas) return false;
  if (bHas && !hHas) return false; // Broadened to all tools
  const headSet = new Set(headTools!.map((t) => t.trim().toLowerCase()));
  return baseTools!.some((t) => !headSet.has(t.trim().toLowerCase()));
}

/**
 * Deterministic contract regression diff between base (e.g. main) and head (PR) IntentGraphs.
 * Catches removed/weakened guardrails, narrowed scopes, non-numeric rule rewrites,
 * dropped locked assertions, and newly added baseline overrides.
 */
export function diffIntentGraphs(
  base: IntentGraph,
  head: IntentGraph,
  options: ContractDiffOptions = {}
): ContractDiffResult {
  const findings: DriftFinding[] = [];
  const guardrailChanges: GuardrailChange[] = [];

  const baseInvById = new Map(base.invariants.map((inv) => [inv.id, inv]));
  const headInvById = new Map(head.invariants.map((inv) => [inv.id, inv]));

  // 1. Removed or modified invariants
  for (const [id, bInv] of baseInvById.entries()) {
    const hInv = headInvById.get(id);
    if (!hInv) {
      guardrailChanges.push({
        id,
        kind: "removed",
        baseRule: bInv.rule,
        detail: `Invariant "${id}" (${bInv.rule}) was removed.`,
      });
      findings.push({
        id: `guardrail-removed-${id}`,
        severity: "error",
        category: "invariant",
        nodeId: id,
        message: `Guardrail "${id}" (\`${bInv.rule}\`) was removed compared to base.`,
        suggestion:
          "Restore the guardrail or obtain explicit reviewer sign-off (/railspec ack) if removal is intentional.",
      });
      continue;
    }

    const ruleCmp = compareRuleStrictness(bInv.rule, hInv.rule);
    const baseRank = ON_VIOLATION_RANK[bInv.on_violation];
    const headRank = ON_VIOLATION_RANK[hInv.on_violation];
    const actionWeakened = headRank < baseRank;
    const actionTightened = headRank > baseRank;
    const whenAdded = !bInv.when && Boolean(hInv.when);
    const whenRemoved = Boolean(bInv.when) && !hInv.when;
    const whenChanged =
      Boolean(bInv.when) &&
      Boolean(hInv.when) &&
      bInv.when!.trim() !== hInv.when!.trim();
    const toolsNarrowed = isToolsScopeNarrowed(bInv.tools, hInv.tools);

    const reasons: string[] = [];
    if (ruleCmp === "weakened") {
      reasons.push(`bound loosened (\`${bInv.rule}\` -> \`${hInv.rule}\`)`);
    }
    if (actionWeakened) {
      reasons.push(
        `on_violation downgraded (\`${bInv.on_violation}\` -> \`${hInv.on_violation}\`)`
      );
    }
    if (whenAdded) {
      reasons.push(`added \`when: ${hInv.when}\` narrowing unconditional rule`);
    }
    if (toolsNarrowed) {
      reasons.push("narrowed `tools[]` scope");
    }

    if (reasons.length > 0) {
      const detail = `Guardrail "${id}" weakened: ${reasons.join("; ")}.`;
      guardrailChanges.push({
        id,
        kind: "weakened",
        baseRule: bInv.rule,
        headRule: hInv.rule,
        detail,
      });
      findings.push({
        id: `guardrail-weakened-${id}`,
        severity: "error",
        category: "invariant",
        nodeId: id,
        message: detail,
        suggestion:
          "Confirm this weakening is intentional and obtain reviewer sign-off (/railspec ack).",
      });
    } else if (ruleCmp === "modified" || whenChanged) {
      const detail = `Guardrail "${id}" rule or condition was rewritten (\`${bInv.rule}\` -> \`${hInv.rule}\`); review required.`;
      guardrailChanges.push({
        id,
        kind: "modified",
        baseRule: bInv.rule,
        headRule: hInv.rule,
        detail,
      });
      findings.push({
        id: `guardrail-modified-${id}`,
        severity: "warning",
        category: "invariant",
        nodeId: id,
        message: detail,
        suggestion:
          "Verify the rewritten rule/regex does not introduce bypasses compared to the base invariant.",
      });
    } else if (ruleCmp === "tightened" || actionTightened || whenRemoved) {
      guardrailChanges.push({
        id,
        kind: "tightened",
        baseRule: bInv.rule,
        headRule: hInv.rule,
        detail: `Guardrail "${id}" tightened (\`${bInv.rule}\` -> \`${hInv.rule}\`).`,
      });
    }
  }

  // 2. Newly added invariants (positive)
  for (const [id, hInv] of headInvById.entries()) {
    if (!baseInvById.has(id)) {
      guardrailChanges.push({
        id,
        kind: "added",
        headRule: hInv.rule,
        detail: `Added new guardrail "${id}" (\`${hInv.rule}\`).`,
      });
    }
  }

  // 3. Newly added overrides[] targeting inherited pack rules
  const baseOverrideTargets = new Set(
    (base.overrides ?? []).map((o) => `${o.target}:${o.action}`)
  );
  for (const ov of head.overrides ?? []) {
    if (!baseOverrideTargets.has(`${ov.target}:${ov.action}`)) {
      const detail = `Added override (${ov.action}) for "${ov.target}" — "${ov.reason}".`;
      guardrailChanges.push({
        id: ov.target,
        kind: "baseline_override_added",
        detail,
      });
      findings.push({
        id: `override-added-${ov.target}`,
        severity: "warning",
        category: "invariant",
        nodeId: ov.target,
        message: detail,
        suggestion:
          "Review the override reason and confirm with a team lead or security reviewer.",
      });
    }
  }

  // 4. Dropped or added locked assertions (edge-08)
  const baseAssertions = new Map(base.assertions.map((a) => [a.id, a]));
  const headAssertions = new Map(head.assertions.map((a) => [a.id, a]));
  const droppedAssertionIds: string[] = [];
  const addedAssertionIds: string[] = [];

  for (const [id, bAssert] of baseAssertions.entries()) {
    if (!headAssertions.has(id)) {
      droppedAssertionIds.push(id);
      findings.push({
        id: `assertion-dropped-${id}`,
        severity: options.strict ? "error" : "warning",
        category: "assertion",
        nodeId: id,
        message: `Locked edge-case assertion "${id}" (${bAssert.scenario}) was removed.`,
        suggestion:
          "Ensure this edge case was intentionally retired rather than deleted to silence a failing test.",
      });
    }
  }
  for (const id of headAssertions.keys()) {
    if (!baseAssertions.has(id)) {
      addedAssertionIds.push(id);
    }
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const driftedNodeIds = Array.from(
    new Set(
      findings
        .map((f) => f.nodeId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );

  return {
    guardrailChanges,
    droppedAssertionIds,
    addedAssertionIds,
    report: {
      clean: findings.length === 0,
      errorCount,
      warningCount,
      findings,
      driftedNodeIds,
    },
  };
}

export const PR_STICKY_COMMENT_MARKER = "<!-- railspec-drift-bot -->";

/**
 * Formats a clean, plain-English sticky PR comment for Feature 2 (PR Drift Bot).
 * Returns null when the PR is clean and no prior sticky comment exists (zero PR spam).
 */
export function formatPrDriftComment(
  specPath: string,
  diff: ContractDiffResult,
  options: {
    existingStickyComment?: boolean;
    studioUrl?: string;
    crossRepoImpacts?: Array<{ repo: string; symbol: string; redacted?: boolean }>;
  } = {}
): string | null {
  const impacts = options.crossRepoImpacts ?? [];
  const hasIssues = !diff.report.clean || impacts.length > 0;

  if (!hasIssues) {
    if (!options.existingStickyComment) {
      return null;
    }
    return [
      PR_STICKY_COMMENT_MARKER,
      "### ✅ RailSpec Contract Check — All Issues Resolved",
      "",
      `No guardrail regressions, dropped edge cases, or contract drift remain in \`${specPath}\`.`,
    ].join("\n");
  }

  const regressions = diff.guardrailChanges.filter(
    (c) =>
      c.kind === "removed" ||
      c.kind === "weakened" ||
      c.kind === "modified" ||
      c.kind === "baseline_override_added"
  );

  const summaryParts: string[] = [];
  if (regressions.length > 0) {
    summaryParts.push(`${regressions.length} guardrail change(s)`);
  }
  if (diff.droppedAssertionIds.length > 0) {
    summaryParts.push(`${diff.droppedAssertionIds.length} dropped edge case(s)`);
  }
  if (impacts.length > 0) {
    summaryParts.push(`${impacts.length} cross-repo impact(s)`);
  }

  const lines: string[] = [
    PR_STICKY_COMMENT_MARKER,
    "### 🛡️ RailSpec Contract Check — Action Needed",
    "",
    `**${summaryParts.join(" · ") || `${diff.report.errorCount} error(s), ${diff.report.warningCount} warning(s)`}**`,
  ];

  if (regressions.length > 0) {
    lines.push(
      "",
      "#### 1. Guardrail Changes (Review Required)",
      "| Spec | Rule | Change |",
      "| :--- | :--- | :--- |"
    );
    for (const c of regressions) {
      const badge =
        c.kind === "removed"
          ? "🔴 **Removed**"
          : c.kind === "weakened"
            ? "🔴 **Weakened**"
            : c.kind === "baseline_override_added"
              ? "🟡 **Override Added**"
              : "🟡 **Modified (Review)**";
      const ruleCol =
        c.baseRule && c.headRule
          ? `\`${c.baseRule}\` → \`${c.headRule}\``
          : `\`${c.baseRule ?? c.headRule ?? c.id}\``;
      lines.push(`| \`${specPath}\` | ${ruleCol} | ${badge} — ${c.detail} |`);
    }
  }

  if (diff.droppedAssertionIds.length > 0) {
    lines.push("", "#### 2. Dropped Edge Cases");
    for (const id of diff.droppedAssertionIds) {
      lines.push(`* \`${specPath}\`: Locked assertion \`${id}\` was removed.`);
    }
  }

  if (impacts.length > 0) {
    lines.push("", "#### 3. Cross-Repo Impact");
    for (const imp of impacts) {
      lines.push(
        imp.redacted
          ? `* Modifying \`${imp.symbol}\` affects another private org repository.`
          : `* Modifying \`${imp.symbol}\` also affects **\`${imp.repo}\`**.`
      );
    }
  }

  lines.push(
    "",
    "---",
    "**Quick actions:**",
    "* Comment `/railspec fix` (or run `npx railspec drift --fix`) for mechanical drift.",
    "* Reviewers: comment `/railspec ack` to approve intentional guardrail changes."
  );

  if (options.studioUrl) {
    lines.push(`* [Review visually in RailSpec Studio ↗](${options.studioUrl})`);
  }

  return lines.join("\n");
}
