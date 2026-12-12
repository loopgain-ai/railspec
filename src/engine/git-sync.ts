import { type IntentGraph, IntentGraphSchema } from "../ir/schema";
import { serializeIntentYaml } from "../ir/yaml";
import { reconcileStructuralDrift } from "./drift";

export type OrgRole = "admin" | "member" | "reviewer";

export type CloudAction =
  | "studio:review"
  | "studio:commit_pr"
  | "studio:approve_pr"
  | "studio:builder_create_repo"
  | "cli:login"
  | "registry:publish"
  | "billing:manage";

const ROLE_CAPABILITIES: Record<OrgRole, ReadonlySet<CloudAction>> = {
  admin: new Set<CloudAction>([
    "studio:review",
    "studio:commit_pr",
    "studio:approve_pr",
    "studio:builder_create_repo",
    "cli:login",
    "registry:publish",
    "billing:manage",
  ]),
  member: new Set<CloudAction>([
    "studio:review",
    "studio:commit_pr",
    "studio:approve_pr",
    "studio:builder_create_repo",
    "cli:login",
    "registry:publish",
  ]),
  reviewer: new Set<CloudAction>([
    "studio:review",
    "studio:commit_pr",
    "studio:approve_pr",
  ]),
};

/**
 * Server-side role & private-repo access enforcement (edge-08, edge-09).
 */
export function checkRoleAccess(params: {
  authenticated: boolean;
  isOrgMember: boolean;
  role?: OrgRole;
  action: CloudAction;
  repoVisibility?: "public" | "private";
}): { allowed: boolean; status: 200 | 401 | 403; reason: string } {
  if (!params.authenticated) {
    if (params.repoVisibility === "private" || params.action !== "studio:review") {
      return {
        allowed: false,
        status: 401,
        reason:
          "Sign in with OAuth (GitHub, GitLab, or Google) to access this repository spec.",
      };
    }
  }
  if (!params.isOrgMember || !params.role) {
    return {
      allowed: false,
      status: 403,
      reason: "Organization membership (or free Reviewer invite) is required.",
    };
  }
  if (!ROLE_CAPABILITIES[params.role].has(params.action)) {
    return {
      allowed: false,
      status: 403,
      reason: `Role "${params.role}" is not permitted to perform "${params.action}". Upgrade to a Member seat for CLI/MCP/Registry access.`,
    };
  }
  return { allowed: true, status: 200, reason: "Authorized." };
}

export interface StudioCommitInput {
  repo: string;
  branch: string;
  specPath: string;
  studioBaseSha: string;
  currentBranchHeadSha: string;
  prState?: "open" | "merged" | "closed";
  graph: IntentGraph;
  prHasWeakenedGuardrail?: boolean;
  explicitGuardrailAck?: boolean;
}

export type StudioCommitPlan =
  | {
      ok: true;
      mode: "commit_to_pr" | "open_new_pr";
      targetBranch: string;
      yaml: string;
      fixedCount: number;
      guardrailAcked: boolean;
    }
  | {
      ok: false;
      status: 400 | 409 | 422;
      code:
        | "pr_closed_or_merged"
        | "base_sha_conflict"
        | "invalid_schema";
      message: string;
      preserveEdits: boolean;
      suggestFollowupPr?: boolean;
    };

const DEFAULT_BRANCH_REGEX = /^(main|master)$/i;

/**
 * Pure, deterministic Two-Way Git Sync commit planner enforcing:
 * - edge-01: Never auto-ack weakened guardrails on Review Mode edge-case commits
 * - edge-02: Block commits to merged/closed PRs while preserving edits for follow-up PR
 * - edge-03: Never commit directly to main/master; open feature branch railspec/<id>
 * - edge-04: Optimistic concurrency via baseSha (409 conflict instead of clobbering)
 * - edge-05: Reconcile structural drift + Zod validate before generating commit YAML
 */
export function prepareStudioGitCommit(
  input: StudioCommitInput
): StudioCommitPlan {
  // edge-02: PR already merged or closed
  if (input.prState === "merged" || input.prState === "closed") {
    return {
      ok: false,
      status: 422,
      code: "pr_closed_or_merged",
      message: `PR is already ${input.prState}. Your unsaved edits are preserved—open a follow-up PR instead.`,
      preserveEdits: true,
      suggestFollowupPr: true,
    };
  }

  // edge-04: Concurrent commit landed on branch while Studio was open
  if (
    input.studioBaseSha &&
    input.currentBranchHeadSha &&
    input.studioBaseSha !== input.currentBranchHeadSha
  ) {
    return {
      ok: false,
      status: 409,
      code: "base_sha_conflict",
      message: `Branch head changed (${input.studioBaseSha.slice(0, 7)} -> ${input.currentBranchHeadSha.slice(0, 7)}). Reload latest intent.yaml and merge your edits before committing.`,
      preserveEdits: true,
    };
  }

  // edge-05: Reconcile structural drift & validate with Zod before ever touching Git
  const parsedBefore = IntentGraphSchema.safeParse(input.graph);
  if (!parsedBefore.success) {
    const details = parsedBefore.error.issues
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    return {
      ok: false,
      status: 400,
      code: "invalid_schema",
      message: `Cannot commit invalid intent.yaml: ${details}`,
      preserveEdits: true,
    };
  }

  const reconciled = reconcileStructuralDrift(parsedBefore.data);
  const parsedAfter = IntentGraphSchema.safeParse(reconciled.graph);
  if (!parsedAfter.success) {
    return {
      ok: false,
      status: 400,
      code: "invalid_schema",
      message: "Spec failed schema validation after drift reconciliation.",
      preserveEdits: true,
    };
  }

  const yaml = serializeIntentYaml(parsedAfter.data);

  // edge-01: Guardrail ack is strictly opt-in, never silently inferred from edge-case commits
  const guardrailAcked = Boolean(
    input.prHasWeakenedGuardrail && input.explicitGuardrailAck === true
  );

  // edge-03: Never push directly to default branch (main/master)
  if (DEFAULT_BRANCH_REGEX.test(input.branch.trim())) {
    const slug = parsedAfter.data.id
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "spec";
    return {
      ok: true,
      mode: "open_new_pr",
      targetBranch: `railspec/${slug}`,
      yaml,
      fixedCount: reconciled.fixedCount,
      guardrailAcked,
    };
  }

  return {
    ok: true,
    mode: "commit_to_pr",
    targetBranch: input.branch,
    yaml,
    fixedCount: reconciled.fixedCount,
    guardrailAcked,
  };
}
