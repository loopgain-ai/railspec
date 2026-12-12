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
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().nonnegative().optional(),
  type: BindingTypeSchema,
  schema_ref: z.string().max(500).optional(),
  definition: z.string().min(1).max(2000),
  from: z.string().min(1).max(256).optional(),
});

// Phase 2: Counterexample Loops
export const AssertionSchema = z.object({
  id: z.string().min(1).max(64),
  scenario: z.string().min(1).max(500),
  binding_id: z.string().min(1).max(64).optional(),
  input: z.record(z.string(), z.unknown()),
  expected: z.record(z.string(), z.unknown()),
});

export const ApprovalConfigSchema = z.object({
  route: z.string().min(1).max(128),
  allow_self_approval: z.boolean().default(false),
  max_waiver_ttl: z.string().min(1).max(32).default("2h"),
  offline_fallback: z.enum(["fail_closed", "local_ask"]).default("fail_closed"),
});

export const SignedWaiverTokenSchema = z.object({
  waiver_id: z.string().min(1).max(128),
  org_id: z.string().min(1).max(128),
  repo: z.string().min(1).max(256),
  invariant_id: z.string().min(1).max(256),
  actor: z.string().min(1).max(256),
  approver: z.string().min(1).max(256),
  scope: z.enum(["once", "timeboxed"]),
  payload_hash: z.string().max(128).optional(),
  issued_at: z.string().min(1).max(64).optional(),
  expires_at: z.string().min(1).max(64),
  reason: z.string().max(1000).optional(),
  signature: z.string().min(1).max(512),
});

export type ApprovalConfig = z.infer<typeof ApprovalConfigSchema>;
export type SignedWaiverToken = z.infer<typeof SignedWaiverTokenSchema>;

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
  baseline: z.boolean().optional(),
  tools: z.array(z.string().min(1).max(128)).max(50).optional(),
  approval: ApprovalConfigSchema.optional(),
});

export const OverrideSchema = z.object({
  target: z
    .string()
    .min(1)
    .max(256)
    .refine((val) => val.includes("::"), {
      message: "Override target must be namespaced as `<pack-id>::<rule-id>`",
    }),
  action: z.enum(["replace", "disable"]),
  reason: z
    .string()
    .trim()
    .min(1, "Override reason must be non-empty")
    .max(1000),
});

export const PACK_ID_REGEX =
  /^(@[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}|[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})$/;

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

export const IntentGraphSchema = z
  .object({
    version: z.enum(["0.1", "0.2"]),
    kind: z.enum(["spec", "pack"]).optional(),
    id: z
      .string()
      .regex(
        PACK_ID_REGEX,
        "id must be a valid spec ID or scoped pack ID (e.g. 'my-spec' or '@org/prod-safety')"
      ),
    description: z.string().max(1000).optional(),
    extends: z.array(z.string().min(1).max(256)).max(20).optional(),
    intent: z
      .object({
        raw: z.string().max(8000),
        schema_context: z.string().max(32000).optional(),
        entrypoint: EntrypointSchema.optional(),
      })
      .optional(),
    bindings: z.array(BindingSchema).max(200).default([]),
    assertions: z.array(AssertionSchema).max(200).default([]),
    invariants: z.array(InvariantSchema).max(200).default([]),
    overrides: z.array(OverrideSchema).max(100).optional(),
    layout: z.object({ nodes: z.array(LayoutNodeSchema).max(500) }).optional(),
  })
  .superRefine((data, ctx) => {
    const isPack = data.kind === "pack";
    if (!isPack) {
      if (!SAFE_ID_REGEX.test(data.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["id"],
          message:
            "id must start with an alphanumeric character and contain only letters, numbers, hyphens, or underscores (max 64 chars)",
        });
      }
      if (!data.intent || typeof data.intent.raw !== "string") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["intent", "raw"],
          message: "intent.raw is required for kind: 'spec'",
        });
      }
      for (let i = 0; i < data.bindings.length; i++) {
        const b = data.bindings[i];
        if (typeof b.start !== "number" || typeof b.end !== "number") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["bindings", i],
            message:
              "Binding start and end character offsets are required for kind: 'spec'",
          });
        }
      }
    }
  });

export const LockfilePackageSchema = z.object({
  id: z.string().min(1).max(128),
  version: z.string().min(1).max(64),
  integrity: z
    .string()
    .regex(/^sha256-[a-f0-9]{64}$/i, "integrity must be a sha256 hex digest"),
  registry: z.string().max(500).optional(),
  dependencies: z.array(z.string().min(1).max(256)).max(20).default([]),
});

export const LockfileSchema = z.object({
  lockfileVersion: z.literal(1),
  resolvedAt: z.string().min(1).max(100),
  packages: z.record(z.string(), LockfilePackageSchema),
});

export type Binding = z.infer<typeof BindingSchema>;
export type Override = z.infer<typeof OverrideSchema>;
export type LockfilePackage = z.infer<typeof LockfilePackageSchema>;
export type Lockfile = z.infer<typeof LockfileSchema>;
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
