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
            severity: "warning",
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
              severity: "warning",
              category: "binding",
              nodeId: b.id,
              message: `Binding "${b.phrase}" references symbol "${symbolPart}" in "${filePart}", which was not found in that file.`,
              suggestion: `Verify whether "${symbolPart}" was renamed or moved in ${filePart} and update schema_ref.`,
            });
          }
        }
      } else if (b.type !== "action" && schemaTokens) {
        const symbolTarget = hashIdx > 0 ? symbolPart : b.schema_ref;
        const parts = symbolTarget.split(".");
        const leaf = parts[parts.length - 1]?.toLowerCase();
        if (leaf && !schemaTokens.has(leaf)) {
          findings.push({
            id: `binding-schema-${b.id}`,
            severity: "warning",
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

  // 3. Phase 3 Invariant parseability & ID uniqueness drift
  const seenInvariants = new Set<string>();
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
