import { z } from "zod";

export const RAILSPEC_LOOPGAIN_SCHEMA_VERSION = "railspec.loopgain.v0.1" as const;

export const ResetReasonSchema = z.enum([
  "new_task",
  "spec_changed",
  "human_redirect",
]);

export const VerificationScopeSchema = z.enum(["file_slice", "full_suite"]);

export const VerifierStatusSchema = z.enum(["ok", "timeout", "infra_error"]);

export const CheckpointKindSchema = z.enum([
  "git_shadow_ref",
  "git_commit",
  "stash",
  "none",
]);

export const CheckpointSchema = z.object({
  kind: CheckpointKindSchema,
  ref: z.string().nullable(),
  files_changed: z.array(z.string()),
});

export const IntegrityViolationKindSchema = z.enum([
  "locked_test_edit",
  "escape_hatch",
  "suspicious_mock",
  "invariant_breach",
]);

export const IntegrityActionSchema = z.enum([
  "admit",
  "reject_edit",
  "require_human",
]);

export const IntegrityViolationSchema = z.object({
  rule_id: z.string().min(1),
  kind: IntegrityViolationKindSchema,
  file: z.string().min(1),
  line: z.number().int().positive().nullable().optional(),
  detail: z.string().min(1),
});

export const IntegrityVerdictSchema = z.object({
  passed: z.boolean(),
  action: IntegrityActionSchema,
  violations: z.array(IntegrityViolationSchema),
});

export const ErrorTierNameSchema = z.enum(["build_type", "assertions", "drift"]);

export const RootSignatureSchema = z.object({
  signature_id: z.string().min(1),
  tier: ErrorTierNameSchema,
  summary: z.string().min(1),
  fanout_count: z.number().int().positive(),
  affected_assertions: z.array(z.string()),
});

export const ErrorSignalSchema = z.object({
  tiers: z.object({
    build_type: z.object({
      raw_count: z.number().int().nonnegative(),
      root_count: z.number().int().nonnegative(),
    }),
    assertions: z.object({
      raw_count: z.number().int().nonnegative(),
      root_count: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      failed_ids: z.array(z.string()),
    }),
    drift: z.object({
      raw_count: z.number().int().nonnegative(),
      failed_checks: z.array(z.string()),
    }),
  }),
  root_signatures: z.array(RootSignatureSchema),
});

export const EditScopeSchema = z.enum([
  "implementation",
  "interface_refactor",
  "scaffolding",
  "config",
]);

export const VerificationContextSchema = z.object({
  touched_bindings: z.array(z.string()),
  coupled_assertion_count: z.number().int().nonnegative(),
  edit_scope: EditScopeSchema,
});

export const VerificationTelemetrySchema = z.object({
  verifier_duration_ms: z.number().nonnegative(),
  tokens_in: z.number().int().nonnegative().nullable(),
  tokens_out: z.number().int().nonnegative().nullable(),
  cost_usd: z.number().nonnegative().nullable(),
});

export const VerificationPacketSchema = z.object({
  schema_version: z.literal(RAILSPEC_LOOPGAIN_SCHEMA_VERSION),
  session_id: z.string().min(1),
  episode_id: z.string().min(1),
  reset_reason: ResetReasonSchema.nullable().optional(),
  iteration: z.number().int().positive(),
  timestamp: z.string().min(1),
  spec: z.object({
    path: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/, "spec.sha256 must be a 64-char lowercase hex SHA-256 digest"),
  }),
  verification_scope: VerificationScopeSchema,
  target_eligible: z.boolean(),
  verifier_status: VerifierStatusSchema,
  checkpoint: CheckpointSchema,
  integrity: IntegrityVerdictSchema,
  error_signal: ErrorSignalSchema,
  context: VerificationContextSchema.optional(),
  telemetry: VerificationTelemetrySchema.optional(),
});

export const ControlDecisionStateSchema = z.enum([
  "INIT",
  "FAST_CONVERGE",
  "CONVERGING",
  "STALLING",
  "OSCILLATING",
  "DIVERGING",
  "TARGET_MET",
  "MAX_ITERATIONS",
  "REJECTED_INTEGRITY",
  "VERIFIER_ERROR",
]);

export const ControlDecisionActionSchema = z.enum([
  "continue",
  "complete",
  "escalate_gate2",
  "rollback_and_escalate_gate2",
  "escalate_gate3",
  "retry_or_escalate",
]);

export const DiagnosticPatternSchema = z.enum([
  "none",
  "flatline_stall",
  "tight_oscillation",
  "diverging_spike",
  "integrity_violation",
  "verifier_error",
]);

export const ControlDecisionSchema = z.object({
  schema_version: z.literal(RAILSPEC_LOOPGAIN_SCHEMA_VERSION),
  session_id: z.string().min(1),
  episode_id: z.string().min(1),
  iteration: z.number().int().positive(),
  admitted: z.boolean(),
  state: ControlDecisionStateSchema,
  action: ControlDecisionActionSchema,
  rollback_target: z
    .object({
      iteration: z.number().int().positive(),
      best_error: z.number(),
      checkpoint: z.object({
        kind: CheckpointKindSchema,
        ref: z.string().nullable(),
      }),
    })
    .nullable(),
  metrics: z.object({
    scalar_mode: z.string().min(1),
    current_error: z.number(),
    best_error: z.number().nullable(),
    best_iteration: z.number().int().positive().nullable(),
    ab_smooth: z.number().nullable(),
    iterations_used: z.number().int().nonnegative(),
  }),
  diagnostic: z.object({
    pattern: DiagnosticPatternSchema,
    repeating_signatures: z.array(z.string()),
  }),
});

export const EpisodeStatusSnapshotSchema = z.object({
  episode_id: z.string().min(1),
  session_id: z.string().min(1),
  iteration: z.number().int().positive(),
  loopgain_mode: z.enum(["off", "shadow", "enforce"]),
  packet: VerificationPacketSchema,
  decision: ControlDecisionSchema.nullable(),
  updated_at: z.string().min(1),
});

export type ResetReason = z.infer<typeof ResetReasonSchema>;
export type VerificationScope = z.infer<typeof VerificationScopeSchema>;
export type VerifierStatus = z.infer<typeof VerifierStatusSchema>;
export type Checkpoint = z.infer<typeof CheckpointSchema>;
export type IntegrityViolationKind = z.infer<typeof IntegrityViolationKindSchema>;
export type IntegrityAction = z.infer<typeof IntegrityActionSchema>;
export type IntegrityViolation = z.infer<typeof IntegrityViolationSchema>;
export type IntegrityVerdict = z.infer<typeof IntegrityVerdictSchema>;
export type RootSignature = z.infer<typeof RootSignatureSchema>;
export type ErrorSignal = z.infer<typeof ErrorSignalSchema>;
export type EditScope = z.infer<typeof EditScopeSchema>;
export type VerificationContext = z.infer<typeof VerificationContextSchema>;
export type VerificationTelemetry = z.infer<typeof VerificationTelemetrySchema>;
export type VerificationPacket = z.infer<typeof VerificationPacketSchema>;
export type ControlDecision = z.infer<typeof ControlDecisionSchema>;
export type EpisodeStatusSnapshot = z.infer<typeof EpisodeStatusSnapshotSchema>;
