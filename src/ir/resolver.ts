import {
  type Binding,
  type IntentGraph,
  type Lockfile,
  type Override,
} from "./schema";
import { parseIntentYaml } from "./yaml";

export const MAX_EXTENDS_DEPTH = 5;
export const MAX_EXTENDS_COUNT = 20;

export type InvariantItem = IntentGraph["invariants"][number];
export type AssertionItem = IntentGraph["assertions"][number];

export interface ResolvedGlossaryEntry extends Binding {
  qualifiedId: string;
  sourcePack: string;
}

export interface ResolvedInvariant extends InvariantItem {
  qualifiedId: string;
  sourcePack: string | null;
}

export interface AppliedOverride {
  override: Override;
  targetInvariant: ResolvedInvariant;
}

export interface GlossaryDivergence {
  localBindingId: string;
  phrase: string;
  localDefinition: string;
  glossaryQualifiedId: string;
  glossaryDefinition: string;
}

export interface ResolvedIntentGraph {
  /** Merged IntentGraph ready for GuardrailEngine & compilers */
  graph: IntentGraph;
  /** Inherited reusable glossary bindings (kept separate from local offset-anchored bindings[]) */
  glossary: ResolvedGlossaryEntry[];
  /** Effective invariants after namespaced merging and overrides[] */
  effectiveInvariants: ResolvedInvariant[];
  /** Inherited invariants that were replaced or disabled via valid overrides[] */
  appliedOverrides: AppliedOverride[];
  /** Entries in overrides[] whose target pack::rule no longer exists in resolved packs */
  danglingOverrides: Override[];
  /** Local bindings whose phrase matches an inherited glossary entry with a differing definition */
  glossaryDivergences: GlossaryDivergence[];
  /** Ordered list of resolved pack IDs/paths (for provenance & debugging) */
  packTrace: string[];
}

export type ResolveErrorCode =
  | "path_traversal_blocked"
  | "max_depth_exceeded"
  | "max_extends_exceeded"
  | "cycle_detected"
  | "diamond_version_conflict"
  | "lockfile_out_of_sync"
  | "cache_missing"
  | "integrity_mismatch"
  | "local_pack_not_found"
  | "invalid_pack";

export class ResolveError extends Error {
  readonly code: ResolveErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ResolveErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ResolveError";
    this.code = code;
    this.details = details;
  }
}

export interface ResolveGraphOptions {
  /** Read a local relative path (from workspace root). Must return null if not found. */
  readLocalFile?: (relativePath: string) => string | null;
  /** Optional parsed intent.lock.yaml (required only when extends[] includes @org/pack refs) */
  lockfile?: Lockfile | null;
  /** Read a cached/vendored registry pack by its sha256 integrity string. Must return null if missing. */
  readCachedPack?: (integrity: string, packId: string, version: string) => string | null;
  /** Deterministic SHA-256 hex digest function (returns "sha256-<64hex>" or "<64hex>") */
  sha256?: (content: string) => string;
  /** Optional base directory relative to workspace root for resolving relative paths (default: "") */
  baseDir?: string;
}

const REGISTRY_REF_REGEX =
  /^(@[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?:@([^\s]+))?$/;

export function isRegistryRef(ref: string): boolean {
  return REGISTRY_REF_REGEX.test(ref.trim());
}

export function parseRegistryRef(
  ref: string
): { packId: string; range: string } | null {
  const m = ref.trim().match(REGISTRY_REF_REGEX);
  if (!m) return null;
  return { packId: m[1], range: m[2] ?? "latest" };
}

export function extractMajorVersion(version: string): number | null {
  const cleaned = version.trim().replace(/^[~^>=<\s]+/, "");
  const m = cleaned.match(/^(\d+)(?:\.\d+)?(?:\.\d+)?/);
  return m ? Number(m[1]) : null;
}

/**
 * Validates and normalizes a local relative extends path strictly inside the workspace root.
 * Blocks `..`, leading `/`, Windows drive letters, and backslashes (edge-05, inv-03).
 */
export function normalizeSafeLocalExtendsPath(
  ref: string,
  baseDir = ""
): string {
  const trimmed = ref.trim();
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[a-zA-Z]:/.test(trimmed) ||
    trimmed.includes("\\")
  ) {
    throw new ResolveError(
      "path_traversal_blocked",
      `Local extends path "${ref}" is not permitted: must be a relative path inside the workspace root (no '..' or absolute paths).`,
      { extends_ref: ref }
    );
  }

  const baseSegments = baseDir
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== ".");
  const refSegments = trimmed
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== ".");

  const combined = [...baseSegments, ...refSegments];
  if (combined.length === 0) {
    throw new ResolveError(
      "path_traversal_blocked",
      `Local extends path "${ref}" resolved to an empty path.`,
      { extends_ref: ref }
    );
  }
  return combined.join("/");
}

function normalizeIntegrity(digest: string): string {
  const lower = digest.trim().toLowerCase();
  return lower.startsWith("sha256-") ? lower : `sha256-${lower}`;
}

function parentDirOf(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "" : relPath.slice(0, idx);
}

/**
 * Pure, deterministic, zero-network resolver for IntentGraph `extends[]`,
 * `overrides[]`, `glossary[]`, and `intent.lock.yaml` integrity verification.
 */
export function resolveIntentGraph(
  rootGraph: IntentGraph,
  options: ResolveGraphOptions = {}
): ResolvedIntentGraph {
  const directExtends = rootGraph.extends ?? [];
  if (directExtends.length > MAX_EXTENDS_COUNT) {
    throw new ResolveError(
      "max_extends_exceeded",
      `Spec "${rootGraph.id}" declares ${directExtends.length} extends entries (max ${MAX_EXTENDS_COUNT}).`,
      { extends_count: directExtends.length }
    );
  }

  const glossary: ResolvedGlossaryEntry[] = [];
  const glossaryByQualifiedId = new Map<string, ResolvedGlossaryEntry>();
  const inheritedInvariants: ResolvedInvariant[] = [];
  const inheritedAssertions: AssertionItem[] = [];
  const packTrace: string[] = [];

  // Track resolved major versions per registry packId to detect diamond conflicts (edge-06)
  const seenRegistryVersions = new Map<
    string,
    { version: string; major: number | null; ref: string }
  >();
  // Track fully visited canonical keys to avoid duplicating identical packs in diamonds
  const visitedCanonical = new Set<string>();

  const loadPack = (
    ref: string,
    currentBaseDir: string
  ): {
    canonicalKey: string;
    packLabel: string;
    packGraph: IntentGraph;
    nextBaseDir: string;
  } => {
    const trimmed = ref.trim();

    if (isRegistryRef(trimmed)) {
      const parsedRef = parseRegistryRef(trimmed)!;
      const lockEntry =
        options.lockfile?.packages?.[trimmed] ??
        options.lockfile?.packages?.[parsedRef.packId];

      if (!lockEntry) {
        throw new ResolveError(
          "lockfile_out_of_sync",
          `Unresolved pack "${trimmed}" is missing from intent.lock.yaml. Run 'npx railspec sync' to resolve ${trimmed}.`,
          { ref: trimmed, network_calls: 0 }
        );
      }

      // Check diamond dependency version conflict (edge-06)
      const prev = seenRegistryVersions.get(lockEntry.id);
      const currMajor = extractMajorVersion(lockEntry.version);
      if (prev && prev.version !== lockEntry.version) {
        if (
          prev.major !== null &&
          currMajor !== null &&
          prev.major !== currMajor
        ) {
          throw new ResolveError(
            "diamond_version_conflict",
            `Diamond dependency conflict for "${lockEntry.id}": incompatible versions ${prev.version} (${prev.ref}) vs ${lockEntry.version} (${trimmed}).`,
            {
              conflicting_pack: lockEntry.id,
              versions: [prev.version, lockEntry.version],
            }
          );
        }
      }
      seenRegistryVersions.set(lockEntry.id, {
        version: lockEntry.version,
        major: currMajor,
        ref: trimmed,
      });

      const rawYaml = options.readCachedPack?.(
        lockEntry.integrity,
        lockEntry.id,
        lockEntry.version
      );
      if (rawYaml === null || rawYaml === undefined) {
        throw new ResolveError(
          "cache_missing",
          `Missing cached pack ${lockEntry.id}@${lockEntry.version} (${lockEntry.integrity}). Run 'npx railspec sync' to populate cached pack.`,
          {
            packId: lockEntry.id,
            version: lockEntry.version,
            integrity: lockEntry.integrity,
            network_calls: 0,
          }
        );
      }

      if (options.sha256) {
        const actual = normalizeIntegrity(options.sha256(rawYaml));
        const expected = normalizeIntegrity(lockEntry.integrity);
        if (actual !== expected) {
          throw new ResolveError(
            "integrity_mismatch",
            `SHA-256 integrity mismatch for ${lockEntry.id}@${lockEntry.version}: expected ${expected}, got ${actual}. Run 'npx railspec sync' to refresh.`,
            {
              packId: lockEntry.id,
              expected,
              actual,
              network_calls: 0,
            }
          );
        }
      }

      let packGraph: IntentGraph;
      try {
        packGraph = parseIntentYaml(rawYaml);
      } catch (err) {
        throw new ResolveError(
          "invalid_pack",
          `Invalid pack YAML for ${lockEntry.id}@${lockEntry.version}: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      return {
        canonicalKey: `${lockEntry.id}@${lockEntry.version}`,
        packLabel: packGraph.id || lockEntry.id,
        packGraph,
        nextBaseDir: currentBaseDir,
      };
    }

    // Local relative path (free in OSS, no lockfile required — edge-10)
    const safeRelPath = normalizeSafeLocalExtendsPath(trimmed, currentBaseDir);
    const rawYaml = options.readLocalFile?.(safeRelPath);
    if (rawYaml === null || rawYaml === undefined) {
      throw new ResolveError(
        "local_pack_not_found",
        `Extended local spec/pack "${safeRelPath}" was not found in workspace.`,
        { path: safeRelPath, network_calls: 0 }
      );
    }

    let packGraph: IntentGraph;
    try {
      packGraph = parseIntentYaml(rawYaml);
    } catch (err) {
      throw new ResolveError(
        "invalid_pack",
        `Invalid local pack YAML (${safeRelPath}): ${err instanceof Error ? err.message : String(err)}`
      );
    }

    return {
      canonicalKey: `local:${safeRelPath}`,
      packLabel: packGraph.id || safeRelPath,
      packGraph,
      nextBaseDir: parentDirOf(safeRelPath),
    };
  };

  const visit = (
    refs: readonly string[],
    depth: number,
    activeStack: string[],
    currentBaseDir: string
  ) => {
    if (refs.length > MAX_EXTENDS_COUNT) {
      throw new ResolveError(
        "max_extends_exceeded",
        `Pack declares ${refs.length} extends entries (max ${MAX_EXTENDS_COUNT}).`,
        { extends_count: refs.length }
      );
    }

    for (const ref of refs) {
      if (depth > MAX_EXTENDS_DEPTH) {
        throw new ResolveError(
          "max_depth_exceeded",
          `extends inheritance depth exceeded maximum allowed depth (${MAX_EXTENDS_DEPTH}) while resolving "${ref}".`,
          { depth, maxDepth: MAX_EXTENDS_DEPTH }
        );
      }

      const loaded = loadPack(ref, currentBaseDir);

      // Cycle detection (edge-07)
      const cycleIdx = activeStack.indexOf(loaded.canonicalKey);
      if (cycleIdx !== -1 || loaded.packLabel === rootGraph.id) {
        const chain = [
          ...activeStack.slice(cycleIdx >= 0 ? cycleIdx : 0),
          loaded.canonicalKey,
        ];
        throw new ResolveError(
          "cycle_detected",
          `Circular extends chain detected: ${chain.join(" -> ")}`,
          { cycle: chain.join(" -> ") }
        );
      }

      if (visitedCanonical.has(loaded.canonicalKey)) {
        continue;
      }

      // Depth-first traversal of transitive extends
      const childExtends = loaded.packGraph.extends ?? [];
      if (childExtends.length > 0) {
        visit(
          childExtends,
          depth + 1,
          [...activeStack, loaded.canonicalKey],
          loaded.nextBaseDir
        );
      }

      visitedCanonical.add(loaded.canonicalKey);
      packTrace.push(loaded.canonicalKey);

      // Collect namespaced glossary bindings (edge-01)
      for (const b of loaded.packGraph.bindings) {
        const qualifiedId = `${loaded.packLabel}::${b.id}`;
        const entry: ResolvedGlossaryEntry = {
          ...b,
          qualifiedId,
          sourcePack: loaded.packLabel,
        };
        glossary.push(entry);
        glossaryByQualifiedId.set(qualifiedId, entry);
      }

      // Collect namespaced invariants (edge-02: never silently collide on local IDs like inv-01)
      for (const inv of loaded.packGraph.invariants) {
        const qualifiedId = `${loaded.packLabel}::${inv.id}`;
        inheritedInvariants.push({
          ...inv,
          id: qualifiedId,
          qualifiedId,
          sourcePack: loaded.packLabel,
        });
      }

      // Collect namespaced baseline assertions
      for (const a of loaded.packGraph.assertions) {
        inheritedAssertions.push({
          ...a,
          id: `${loaded.packLabel}::${a.id}`,
        });
      }
    }
  };

  if (directExtends.length > 0) {
    visit(
      directExtends,
      1,
      [rootGraph.id],
      options.baseDir ?? ""
    );
  }

  // Apply overrides[] to inherited invariants & detect dangling overrides (edge-04, edge-08)
  const overrides = rootGraph.overrides ?? [];
  const inheritedById = new Map<string, ResolvedInvariant>();
  for (const inv of inheritedInvariants) {
    inheritedById.set(inv.qualifiedId, inv);
  }

  const overriddenTargets = new Set<string>();
  const appliedOverrides: AppliedOverride[] = [];
  const danglingOverrides: Override[] = [];

  for (const ov of overrides) {
    const targetInv = inheritedById.get(ov.target);
    if (!targetInv) {
      danglingOverrides.push(ov);
    } else {
      overriddenTargets.add(ov.target);
      appliedOverrides.push({ override: ov, targetInvariant: targetInv });
    }
  }

  const effectiveInvariants: ResolvedInvariant[] = [
    ...inheritedInvariants.filter((inv) => !overriddenTargets.has(inv.qualifiedId)),
    ...rootGraph.invariants.map((inv) => ({
      ...inv,
      qualifiedId: inv.id,
      sourcePack: null,
    })),
  ];

  // Hydrate local bindings with `from:` & detect glossary divergence (edge-01)
  const glossaryDivergences: GlossaryDivergence[] = [];
  const glossaryByPhrase = new Map<string, ResolvedGlossaryEntry>();
  for (const g of glossary) {
    glossaryByPhrase.set(g.phrase.trim().toLowerCase(), g);
  }

  const hydratedBindings: Binding[] = rootGraph.bindings.map((b) => {
    if (b.from) {
      const refEntry = glossaryByQualifiedId.get(b.from);
      if (refEntry) {
        return {
          ...b,
          type: b.type || refEntry.type,
          schema_ref: b.schema_ref ?? refEntry.schema_ref,
          definition: b.definition || refEntry.definition,
        };
      }
    } else {
      const matchingGlossary = glossaryByPhrase.get(b.phrase.trim().toLowerCase());
      if (
        matchingGlossary &&
        matchingGlossary.definition.trim() !== b.definition.trim()
      ) {
        glossaryDivergences.push({
          localBindingId: b.id,
          phrase: b.phrase,
          localDefinition: b.definition,
          glossaryQualifiedId: matchingGlossary.qualifiedId,
          glossaryDefinition: matchingGlossary.definition,
        });
      }
    }
    return b;
  });

  const mergedGraph: IntentGraph = {
    ...rootGraph,
    bindings: hydratedBindings,
    assertions: [...inheritedAssertions, ...rootGraph.assertions],
    invariants: effectiveInvariants.map(({ qualifiedId: _q, sourcePack: _s, ...rest }) => rest),
  };

  return {
    graph: mergedGraph,
    glossary,
    effectiveInvariants,
    appliedOverrides,
    danglingOverrides,
    glossaryDivergences,
    packTrace,
  };
}
