import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { type IntentGraph } from "../src/ir/schema";
import { type IntegrityVerdict } from "../src/ir/contract";
import { parseIntentYaml } from "../src/ir/yaml";
import {
  evaluateDiffGate,
  normalizeRepoPath,
  parseUnifiedDiff,
} from "../src/runtime/diff-gate";

const MAX_UNTRACKED_FILE_BYTES = 512 * 1024;

export interface WorkspaceDiffGateOptions {
  specPath: string;
  graph: IntentGraph;
  baseRef?: string | null;
  lockedTestPaths?: string[];
  repoRoot?: string;
}

export interface WorkspaceDiffGateResult {
  verdict: IntegrityVerdict;
  baseRef: string | null;
  repoRoot: string;
  filesChecked: string[];
}

function runGit(
  args: string[],
  cwd: string
): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    ok: res.status === 0,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function makeConfinedFileReader(rootDir: string) {
  const canonicalRoot = existsSync(rootDir)
    ? realpathSync(resolve(rootDir))
    : resolve(rootDir);
  const rootPrefix = canonicalRoot.endsWith(sep)
    ? canonicalRoot
    : `${canonicalRoot}${sep}`;
  return (relPath: string): string | null => {
    try {
      const candidate = resolve(canonicalRoot, relPath);
      if (!existsSync(candidate)) return null;
      const realCandidate = realpathSync(candidate);
      if (
        realCandidate !== canonicalRoot &&
        !realCandidate.startsWith(rootPrefix)
      ) {
        return null;
      }
      const st = statSync(realCandidate);
      if (!st.isFile() || st.size > MAX_UNTRACKED_FILE_BYTES) return null;
      return readFileSync(realCandidate, "utf8");
    } catch {
      return null;
    }
  };
}

/**
 * Runs the Anti-Reward-Hacking Diff Gate against a git workspace (cumulative diff
 * from `baseRef`—defaulting to `HEAD`—plus untracked non-ignored files).
 */
export function runWorkspaceDiffGate(
  options: WorkspaceDiffGateOptions
): WorkspaceDiffGateResult {
  const resolvedSpecPath = resolve(options.specPath);
  const specDir = dirname(resolvedSpecPath);
  const rootProbe = options.repoRoot
    ? resolve(options.repoRoot)
    : specDir;

  const gitRootRes = runGit(["rev-parse", "--show-toplevel"], rootProbe);
  const isGitRepo = gitRootRes.ok && gitRootRes.stdout.trim().length > 0;
  const repoRoot = isGitRepo ? gitRootRes.stdout.trim() : rootProbe;

  const specRelativePath = normalizeRepoPath(
    relative(repoRoot, resolvedSpecPath)
  );
  const lockedTestPaths = (options.lockedTestPaths ?? []).map((p) => {
    const abs = resolve(p);
    return abs.startsWith(`${repoRoot}${sep}`)
      ? normalizeRepoPath(relative(repoRoot, abs))
      : normalizeRepoPath(p);
  });

  const readCurrentFile = makeConfinedFileReader(repoRoot);

  let effectiveBaseRef: string | null = null;
  let diffText = "";
  const untrackedFiles: Array<{ path: string; content: string }> = [];
  let baseGraph: IntentGraph | null = null;
  let readBaseFile: ((relPath: string) => string | null) | undefined;

  if (isGitRepo) {
    const requestedBase =
      options.baseRef && options.baseRef.trim().length > 0
        ? options.baseRef.trim()
        : "HEAD";

    if (requestedBase.startsWith("-") || requestedBase.includes("\0")) {
      throw new Error(`Invalid git base ref: "${requestedBase}"`);
    }

    const hasBaseRef = runGit(
      ["rev-parse", "--verify", "--quiet", `${requestedBase}^{commit}`],
      repoRoot
    ).ok;

    if (hasBaseRef) {
      effectiveBaseRef = requestedBase;
      const diffRes = runGit(
        ["diff", "--unified=0", "--no-color", requestedBase, "--"],
        repoRoot
      );
      if (diffRes.ok) {
        diffText = diffRes.stdout;
      }

      const baseFileCache = new Map<string, string | null>();
      readBaseFile = (relPath: string): string | null => {
        const norm = normalizeRepoPath(relPath);
        if (baseFileCache.has(norm)) {
          return baseFileCache.get(norm) ?? null;
        }
        const showRes = runGit(["show", `${requestedBase}:${norm}`], repoRoot);
        const content = showRes.ok ? showRes.stdout : null;
        baseFileCache.set(norm, content);
        return content;
      };

      const baseSpecYaml = readBaseFile(specRelativePath);
      if (baseSpecYaml) {
        try {
          baseGraph = parseIntentYaml(baseSpecYaml);
        } catch {
          baseGraph = null;
        }
      }
    } else {
      // Unborn branch: diff staged + unstaged working tree
      const diffRes = runGit(["diff", "--unified=0", "--no-color"], repoRoot);
      if (diffRes.ok) {
        diffText = diffRes.stdout;
      }
    }

    const untrackedRes = runGit(
      ["ls-files", "--others", "--exclude-standard"],
      repoRoot
    );
    if (untrackedRes.ok && untrackedRes.stdout.trim()) {
      for (const rel of untrackedRes.stdout.split(/\r?\n/)) {
        const norm = normalizeRepoPath(rel);
        if (!norm) continue;
        const content = readCurrentFile(norm);
        if (content !== null) {
          untrackedFiles.push({ path: norm, content });
        }
      }
    }
  }

  const verdict = evaluateDiffGate({
    diffText,
    graph: options.graph,
    specRelativePath,
    baseGraph,
    lockedTestPaths,
    untrackedFiles,
    readCurrentFile,
    readBaseFile,
  });

  const filesChecked = Array.from(
    new Set([
      ...parseUnifiedDiff(diffText).map((f) => f.path),
      ...untrackedFiles.map((f) => f.path),
      ...lockedTestPaths,
    ])
  );

  return {
    verdict,
    baseRef: effectiveBaseRef,
    repoRoot,
    filesChecked,
  };
}
