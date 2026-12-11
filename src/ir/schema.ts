import { z } from "zod";

export const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export const INVARIANT_RULE_REGEX =
  /^([a-zA-Z0-9_.]+)\s*(<=|>=|<|>|==|!=|!contains|contains|!endsWith|endsWith|!startsWith|startsWith|!invokes|invokes|!matches|matches)\s*(.+)$/;

export const BindingTypeSchema = z.enum([
  "query_filter",
  "threshold",
  "action",
  "entity",
  "custom",
]);

export const BindingSchema = z.object({
  id: z.string().min(1).max(64),
  phrase: z.string().min(1).max(500),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  type: BindingTypeSchema,
  schema_ref: z.string().max(500).optional(),
  definition: z.string().min(1).max(2000),
});

// Phase 2: Counterexample Loops
export const AssertionSchema = z.object({
  id: z.string().min(1).max(64),
  scenario: z.string().min(1).max(500),
  binding_id: z.string().min(1).max(64).optional(),
  input: z.record(z.string(), z.unknown()),
  expected: z.record(z.string(), z.unknown()),
});

// Phase 3: Runtime Guardrails
export const InvariantSchema = z.object({
  id: z.string().min(1).max(64),
  when: z
    .string()
    .min(1)
    .max(500)
    .refine((val) => INVARIANT_RULE_REGEX.test(val.trim()), {
      message:
        "Condition `when` must match `<field> <op> <value>` using a supported guardrail operator",
    })
    .optional(),
  rule: z
    .string()
    .min(1)
    .max(500)
    .refine((val) => INVARIANT_RULE_REGEX.test(val.trim()), {
      message:
        "Rule must match `<field> <op> <value>` where <op> is <=, >=, <, >, ==, !=, contains, !contains, startsWith, !startsWith, endsWith, !endsWith, invokes, !invokes, matches, or !matches",
    }),
  on_violation: z.enum(["halt_and_alert", "block_call", "require_approval"]),
  required: z.boolean().optional(),
  tools: z.array(z.string().min(1).max(128)).max(50).optional(),
});

// Phase 4: Spatial Canvas
export const LayoutNodeSchema = z.object({
  id: z.string().min(1).max(64),
  x: z.number().finite(),
  y: z.number().finite(),
});

export const EntrypointSchema = z.object({
  module: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (v) =>
        /^[a-zA-Z0-9_./@-]+$/.test(v) &&
        !v.includes("..") &&
        !v.startsWith("/"),
      {
        message:
          "entrypoint.module must be a safe relative path or package specifier (no '..' or leading '/')",
      }
    ),
  function: z
    .string()
    .regex(
      /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/,
      "entrypoint.function must be a valid identifier"
    ),
});

export const IntentGraphSchema = z.object({
  version: z.literal("0.1"),
  id: z
    .string()
    .regex(
      SAFE_ID_REGEX,
      "id must start with an alphanumeric character and contain only letters, numbers, hyphens, or underscores (max 64 chars)"
    ),
  intent: z.object({
    raw: z.string().max(8000),
    schema_context: z.string().max(32000).optional(),
    entrypoint: EntrypointSchema.optional(),
  }),
  bindings: z.array(BindingSchema).max(200),
  assertions: z.array(AssertionSchema).max(200).default([]),
  invariants: z.array(InvariantSchema).max(200).default([]),
  layout: z.object({ nodes: z.array(LayoutNodeSchema).max(500) }).optional(),
});

export type Binding = z.infer<typeof BindingSchema>;
export type IntentGraph = z.infer<typeof IntentGraphSchema>;

export const AmbiguitySuggestionSchema = z.object({
  label: z.string().max(200),
  type: BindingTypeSchema,
  schema_ref: z.string().max(500).optional(),
  definition: z.string().max(2000),
  recommended: z.boolean().optional(),
  rationale: z.string().max(500).optional(),
});

export const AmbiguityIssueSchema = z.object({
  phrase: z.string().max(500),
  reason: z.string().max(1000),
  suggestions: z.array(AmbiguitySuggestionSchema).min(1).max(10),
});

export const LintResponseSchema = z.object({
  issues: z.array(AmbiguityIssueSchema).max(50),
});

export type AmbiguityIssue = z.infer<typeof AmbiguityIssueSchema> & {
  start: number;
  end: number;
};

export const SuggestedInvariantSchema = z.object({
  label: z.string().min(1).max(200),
  when: z
    .string()
    .min(1)
    .max(500)
    .refine((val) => INVARIANT_RULE_REGEX.test(val.trim()), {
      message:
        "Condition `when` must match `<field> <op> <value>` using a supported guardrail operator",
    })
    .optional(),
  rule: z
    .string()
    .min(1)
    .max(500)
    .refine((val) => INVARIANT_RULE_REGEX.test(val.trim()), {
      message:
        "Rule must match `<field> <op> <value>` where <op> is <=, >=, <, >, ==, !=, contains, !contains, startsWith, !startsWith, endsWith, !endsWith, invokes, !invokes, matches, or !matches",
    }),
  on_violation: z.enum(["halt_and_alert", "block_call", "require_approval"]),
  required: z.boolean().optional(),
  tools: z.array(z.string().min(1).max(128)).max(50).optional(),
  rationale: z.string().max(1000).optional(),
  recommended: z.boolean().optional(),
  test_tool: z.string().max(200).optional(),
  test_payload: z.record(z.string(), z.unknown()).optional(),
});

export type SuggestedInvariant = z.infer<typeof SuggestedInvariantSchema>;

export const FinalAuditGateSchema = z.object({
  name: z.string().min(1).max(200),
  status: z.enum(["pass", "warn", "fail"]),
  summary: z.string().min(1).max(1000),
});

export const FinalAuditResultSchema = z.object({
  status: z.enum(["pass", "warn", "fail"]),
  timestamp: z.string().min(1).max(100),
  summary: z.string().min(1).max(1000),
  testsPassed: z.number().int().nonnegative().optional(),
  testsFailed: z.number().int().nonnegative().optional(),
  reportPath: z.string().max(500).optional(),
  gates: z.array(FinalAuditGateSchema).min(1).max(20),
});

export type FinalAuditResult = z.infer<typeof FinalAuditResultSchema>;

export const WorkspaceSpecEntrySchema = z.object({
  path: z.string(),
  relativePath: z.string(),
  id: z.string(),
  scope: z.enum(["repo", "feature"]),
  active: z.boolean(),
  workspace: z.string().optional(),
});

export type WorkspaceSpecEntry = z.infer<typeof WorkspaceSpecEntrySchema>;

export const RecentWorkspaceEntrySchema = z.object({
  workspaceRoot: z.string(),
  name: z.string(),
  specPath: z.string().nullable(),
  active: z.boolean(),
});

export type RecentWorkspaceEntry = z.infer<typeof RecentWorkspaceEntrySchema>;
