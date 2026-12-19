import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { type Checkpoint } from "../src/ir/contract";
import { normalizeRepoPath } from "../src/runtime/diff-gate";

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface ShadowCheckpointResult {
  checkpoint: Checkpoint;
  commitSha: string | null;
  deltaDiffText: string;
}

export interface RestoreCheckpointResult {
  restored: boolean;
  ref: string;
  error?: string;
}

const SHADOW_REF_PREFIX = "refs/railspec/snapshots/";

function runGit(
  args: string[],
  cwd: string,
  extraEnv?: Record<string, string>
): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function sanitizeRefSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^[.-]+|[.-]+$/g, "") || "default";
}

export function resolveGitHead(repoRoot: string): string | null {
  const res = runGit(["rev-parse", "--verify", "--quiet", "HEAD"], repoRoot);
  return res.ok && res.stdout.trim() ? res.stdout.trim() : null;
}

export function resolveGitRoot(startDir: string): string | null {
  const res = runGit(["rev-parse", "--show-toplevel"], startDir);
  return res.ok && res.stdout.trim() ? res.stdout.trim() : null;
}

/**
 * Captures a non-destructive git shadow ref (`refs/railspec/snapshots/<session>/iter-<N>`)
 * using an isolated temporary GIT_INDEX_FILE so the user's index, HEAD, working tree,
 * and stash are never touched.
 *
 * Computes `checkpoint.files_changed` and `deltaDiffText` as the delta since `previousRef`
 * (or HEAD on iteration 1).
 */
export function captureShadowCheckpoint(options: {
  repoRoot: string;
  sessionId: string;
  episodeId?: string;
  iteration: number;
  previousRef?: string | null;
  enabled?: boolean;
}): ShadowCheckpointResult {
  const {
    repoRoot,
    sessionId,
    episodeId,
    iteration,
    previousRef,
    enabled = true,
  } = options;

  const gitRoot = resolveGitRoot(repoRoot);
  if (!enabled || !gitRoot) {
    return {
      checkpoint: {
        kind: "none",
        ref: null,
        files_changed: [],
      },
      commitSha: null,
      deltaDiffText: "",
    };
  }

  const tempDir = mkdtempSync(join(tmpdir(), "railspec-shadow-"));
  const tempIndex = join(tempDir, "index");

  try {
    const indexPathRes = runGit(["rev-parse", "--git-path", "index"], gitRoot);
    if (indexPathRes.ok && indexPathRes.stdout.trim()) {
      const realIndex = resolve(gitRoot, indexPathRes.stdout.trim());
      if (existsSync(realIndex)) {
        copyFileSync(realIndex, tempIndex);
      }
    }

    const indexEnv = { GIT_INDEX_FILE: tempIndex };
    const addRes = runGit(["add", "-A"], gitRoot, indexEnv);
    if (!addRes.ok) {
      return {
        checkpoint: { kind: "none", ref: null, files_changed: [] },
        commitSha: null,
        deltaDiffText: "",
      };
    }

    const treeRes = runGit(["write-tree"], gitRoot, indexEnv);
    if (!treeRes.ok || !treeRes.stdout.trim()) {
      return {
        checkpoint: { kind: "none", ref: null, files_changed: [] },
        commitSha: null,
        deltaDiffText: "",
      };
    }
    const treeSha = treeRes.stdout.trim();

    const headSha = resolveGitHead(gitRoot);
    const commitArgs = ["commit-tree", treeSha];
    if (headSha) {
      commitArgs.push("-p", headSha);
    }
    commitArgs.push(
      "-m",
      `railspec snapshot ${sessionId} iter-${iteration}`
    );

    const commitRes = runGit(commitArgs, gitRoot, {
      GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || "RailSpec",
      GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || "snapshots@railspec.dev",
      GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || "RailSpec",
      GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || "snapshots@railspec.dev",
    });

    if (!commitRes.ok || !commitRes.stdout.trim()) {
      return {
        checkpoint: { kind: "none", ref: null, files_changed: [] },
        commitSha: null,
        deltaDiffText: "",
      };
    }
    const commitSha = commitRes.stdout.trim();

    const safeSession = sanitizeRefSegment(sessionId);
    const baseRefName = `refs/railspec/snapshots/${safeSession}/iter-${iteration}`;
    const refName =
      episodeId &&
      runGit(["rev-parse", "--verify", "--quiet", baseRefName], gitRoot).ok
        ? `refs/railspec/snapshots/${safeSession}/${sanitizeRefSegment(episodeId)}/iter-${iteration}`
        : baseRefName;
    const updateRes = runGit(["update-ref", refName, commitSha], gitRoot);
    if (!updateRes.ok) {
      return {
        checkpoint: { kind: "none", ref: null, files_changed: [] },
        commitSha: null,
        deltaDiffText: "",
      };
    }

    // Compute delta files_changed since iter-(N-1) (or HEAD on iteration 1)
    let compareBase: string = EMPTY_TREE_SHA;
    if (
      previousRef &&
      runGit(["rev-parse", "--verify", "--quiet", previousRef], gitRoot).ok
    ) {
      compareBase = previousRef;
    } else if (headSha) {
      compareBase = headSha;
    }

    const namesRes = runGit(
      ["diff", "--name-only", compareBase, commitSha],
      gitRoot
    );
    const filesChanged = namesRes.ok
      ? namesRes.stdout
          .split(/\r?\n/)
          .map(normalizeRepoPath)
          .filter(Boolean)
      : [];

    const deltaDiffRes = runGit(
      ["diff", "--unified=0", "--no-color", compareBase, commitSha],
      gitRoot
    );

    return {
      checkpoint: {
        kind: "git_shadow_ref",
        ref: refName,
        files_changed: filesChanged,
      },
      commitSha,
      deltaDiffText: deltaDiffRes.ok ? deltaDiffRes.stdout : "",
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Deterministically restores the working tree to a previously captured RailSpec
 * shadow ref (`refs/railspec/snapshots/<session>/iter-<N>`).
 * Refuses any ref outside `refs/railspec/snapshots/` and preserves gitignored
 * paths such as `.railspec/` and `node_modules/`.
 */
export function restoreShadowCheckpoint(
  repoRoot: string,
  ref: string
): RestoreCheckpointResult {
  const trimmedRef = ref.trim();
  if (!trimmedRef.startsWith(SHADOW_REF_PREFIX) || trimmedRef.includes("..")) {
    return {
      restored: false,
      ref: trimmedRef,
      error: `Refusing to restore non-RailSpec ref "${trimmedRef}". Expected prefix "${SHADOW_REF_PREFIX}".`,
    };
  }

  const gitRoot = resolveGitRoot(repoRoot);
  if (!gitRoot) {
    return {
      restored: false,
      ref: trimmedRef,
      error: `Not inside a git repository: ${repoRoot}`,
    };
  }

  const verifyRes = runGit(
    ["rev-parse", "--verify", "--quiet", trimmedRef],
    gitRoot
  );
  if (!verifyRes.ok) {
    return {
      restored: false,
      ref: trimmedRef,
      error: `Shadow ref not found: ${trimmedRef}`,
    };
  }

  const restoreRes = runGit(["read-tree", "--reset", "-u", trimmedRef], gitRoot);
  if (!restoreRes.ok) {
    return {
      restored: false,
      ref: trimmedRef,
      error: `git read-tree --reset -u failed: ${restoreRes.stderr.trim() || "unknown error"}`,
    };
  }

  return {
    restored: true,
    ref: trimmedRef,
  };
}
