import { type IntentGraph } from "../ir/schema";
import {
  type EditScope,
  type VerificationContext,
} from "../ir/contract";
import {
  normalizeRepoPath,
  parseUnifiedDiff,
} from "../runtime/diff-gate";

export interface ExtractContextInput {
  graph: IntentGraph;
  /** Delta files changed since iter-(N-1) */
  filesChanged: string[];
  /** Unified diff for the current iteration delta (optional) */
  deltaDiffText?: string;
}

const CONFIG_FILE_REGEX =
  /(?:^|\/)(?:package\.json|package-lock\.json|tsconfig(?:\.[^/]+)?\.json|vite\.config\.[^/]+|vitest\.config\.[^/]+|pyproject\.toml|pytest\.ini|setup\.cfg|\.eslintrc[^/]*|eslint\.config\.[^/]+|intent\.ya?ml|[^/]+\.ya?ml|[^/]+\.toml|[^/]+\.json|[^/]+\.md)$/i;

const INTERFACE_CHANGE_REGEX =
  /^\s*export\s+(?:interface|type|enum|class|abstract\s+class|declare|async\s+function|function)\b|^\s*(?:class|def)\s+[a-zA-Z_][a-zA-Z0-9_]*\s*\(/;

function extractLeafTokens(text: string): string[] {
  const tokens = text.match(/[a-zA-Z_][a-zA-Z0-9_]{2,}/g) ?? [];
  return Array.from(new Set(tokens.map((t) => t.toLowerCase())));
}

function classifyEditScope(
  filesChanged: string[],
  deltaDiffText?: string
): EditScope {
  if (filesChanged.length === 0) return "implementation";

  if (filesChanged.every((f) => CONFIG_FILE_REGEX.test(f))) {
    return "config";
  }

  if (deltaDiffText && deltaDiffText.trim()) {
    const parsed = parseUnifiedDiff(deltaDiffText);
    if (
      parsed.length > 0 &&
      parsed.every((f) => f.status === "added")
    ) {
      return "scaffolding";
    }
    const touchedInterface = parsed.some((f) =>
      [...f.addedLines, ...f.removedLines].some((l) =>
        INTERFACE_CHANGE_REGEX.test(l.text)
      )
    );
    if (touchedInterface) {
      return "interface_refactor";
    }
  }

  return "implementation";
}

/**
 * Extracts observational VerificationContext (`touched_bindings`, `coupled_assertion_count`,
 * `edit_scope`) for offline Feature-Gate replay. Uses exact `schema_ref` / `binding_id`
 * links when present and falls back to token overlap when omitted.
 */
export function extractVerificationContext(
  input: ExtractContextInput
): VerificationContext {
  const normalizedFiles = input.filesChanged.map(normalizeRepoPath);
  const fileSet = new Set(normalizedFiles);
  const diffTokens = new Set(
    input.deltaDiffText ? extractLeafTokens(input.deltaDiffText) : []
  );

  const touchedBindings: string[] = [];
  const touchedBindingTokens = new Set<string>();

  for (const b of input.graph.bindings) {
    let matched = false;
    if (b.schema_ref) {
      const hashIdx = b.schema_ref.indexOf("#");
      const filePart =
        hashIdx > 0
          ? normalizeRepoPath(b.schema_ref.slice(0, hashIdx))
          : normalizeRepoPath(b.schema_ref);
      const symbolPart =
        hashIdx > 0 ? b.schema_ref.slice(hashIdx + 1).trim() : b.schema_ref;

      if (filePart && fileSet.has(filePart)) {
        matched = true;
      } else if (diffTokens.size > 0 && symbolPart) {
        const leaf = symbolPart.split(".").pop()?.toLowerCase();
        if (leaf && leaf.length >= 3 && diffTokens.has(leaf)) {
          matched = true;
        }
      }
    } else if (diffTokens.size > 0) {
      // Best-effort fallback when schema_ref is omitted
      const phraseTokens = extractLeafTokens(b.phrase);
      if (phraseTokens.some((tok) => diffTokens.has(tok))) {
        matched = true;
      }
    }

    if (matched) {
      touchedBindings.push(b.id);
      if (b.schema_ref) {
        for (const tok of extractLeafTokens(b.schema_ref)) {
          touchedBindingTokens.add(tok);
        }
      }
      for (const tok of extractLeafTokens(b.phrase)) {
        touchedBindingTokens.add(tok);
      }
    }
  }

  const touchedSet = new Set(touchedBindings);
  let coupledCount = 0;

  for (const a of input.graph.assertions) {
    if (a.binding_id && touchedSet.has(a.binding_id)) {
      coupledCount += 1;
      continue;
    }
    // Best-effort fallback when assertion.binding_id is omitted
    if (!a.binding_id && touchedBindingTokens.size > 0) {
      const keys = [
        ...Object.keys(a.input ?? {}),
        ...Object.keys(a.expected ?? {}),
      ].map((k) => k.toLowerCase());
      if (keys.some((k) => touchedBindingTokens.has(k))) {
        coupledCount += 1;
      }
    }
  }

  return {
    touched_bindings: touchedBindings,
    coupled_assertion_count: coupledCount,
    edit_scope: classifyEditScope(normalizedFiles, input.deltaDiffText),
  };
}
