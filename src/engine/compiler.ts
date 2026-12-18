import yaml from "js-yaml";
import { type IntentGraph, SAFE_ID_REGEX } from "../ir/schema";
import { sha256Hex } from "../ir/sha256";

export const RAILSPEC_GENERATED_MARKER = "@railspec-generated";

export interface GeneratedTestHeader {
  id: string;
  assertionsSha256: string;
  format: "vitest" | "pytest";
}

/**
 * Computes a deterministic 64-char SHA-256 digest over the spec's locked assertions
 * and entrypoint so the Anti-Reward-Hacking Diff Gate can verify that compiled test
 * files match intent.yaml and have not been tampered with.
 */
export function computeAssertionsHash(graph: IntentGraph): string {
  const payload = JSON.stringify({
    id: graph.id,
    entrypoint: graph.intent?.entrypoint ?? null,
    assertions: graph.assertions.map((a) => ({
      id: a.id,
      scenario: a.scenario,
      binding_id: a.binding_id ?? null,
      input: a.input,
      expected: a.expected,
    })),
  });
  return sha256Hex(payload);
}

const GENERATED_HEADER_REGEX =
  /^(?:\/\/|#)\s*@railspec-generated\s+id=([^\s]+)\s+format=(vitest|pytest)\s+assertions_sha256=([a-f0-9]{64})\b/;

export function parseGeneratedTestHeader(
  content: string
): GeneratedTestHeader | null {
  const firstLine = content.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const match = firstLine.match(GENERATED_HEADER_REGEX);
  if (!match) return null;
  return {
    id: match[1],
    format: match[2] as "vitest" | "pytest",
    assertionsSha256: match[3],
  };
}

export function isRailspecGeneratedTest(content: string): boolean {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.includes(RAILSPEC_GENERATED_MARKER);
}

export function compileToYaml(graph: IntentGraph): string {
  return yaml.dump(graph, { lineWidth: 100, noRefs: true });
}

export function compileToAgentMarkdown(graph: IntentGraph): string {
  const rawIntent = graph.intent?.raw ?? "";
  const lines: string[] = [
    `# Compiled Intent Spec: \`${graph.id}\``,
    "",
    ...(rawIntent ? ["## Raw Intent", `> ${rawIntent}`, ""] : []),
    "## Resolved Bindings (Phase 1)",
  ];

  if (graph.bindings.length === 0) {
    lines.push("_No bindings resolved yet._");
  } else {
    for (const b of graph.bindings) {
      const ref = b.schema_ref ? ` (\`${b.schema_ref}\`)` : "";
      lines.push(`- **"${b.phrase}"** [${b.type}]${ref}: \`${b.definition}\``);
    }
  }

  if (graph.assertions.length > 0) {
    lines.push("", "## Verified Edge-Case Assertions (Phase 2)");
    for (const a of graph.assertions) {
      lines.push(
        `- **${a.id} (${a.scenario})**: Given \`${JSON.stringify(a.input)}\` -> Expect \`${JSON.stringify(a.expected)}\``
      );
    }
  }

  if (graph.intent?.entrypoint) {
    lines.push(
      "",
      `**Entrypoint:** \`${graph.intent.entrypoint.module}#${graph.intent.entrypoint.function}\``
    );
  }

  if (graph.invariants.length > 0) {
    lines.push("", "## Hard Runtime Invariants (Phase 3)");
    for (const inv of graph.invariants) {
      const whenPrefix = inv.when ? `when \`${inv.when}\`: ` : "";
      const scope = inv.tools?.length ? `, tools: [${inv.tools.join(", ")}]` : "";
      lines.push(
        `- **${inv.id}**: ${whenPrefix}\`${inv.rule}\` (on violation: \`${inv.on_violation}\`${scope})`
      );
    }
  }

  if (graph.intent?.schema_context?.trim()) {
    lines.push(
      "",
      "## Schema Context",
      "```",
      graph.intent.schema_context.trim(),
      "```"
    );
  }

  return lines.join("\n");
}

export function compileToVitest(graph: IntentGraph): string {
  if (graph.assertions.length === 0) {
    return "// Lock edge cases in Phase 2 to generate runnable Vitest assertions.";
  }

  const safeModuleId = SAFE_ID_REGEX.test(graph.id)
    ? graph.id
    : graph.id
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .replace(/^[^a-zA-Z0-9]/, "spec_") || "intent";

  const importModule = graph.intent?.entrypoint?.module ?? `./${safeModuleId}`;
  const fnName = graph.intent?.entrypoint?.function ?? "executeIntent";

  const tests = graph.assertions
    .map(
      (a) => `  it(${JSON.stringify(`${a.id}: ${a.scenario}`)}, () => {
    const input = ${JSON.stringify(a.input)};
    const result = ${fnName}(input);
    expect(result).toMatchObject(${JSON.stringify(a.expected)});
  });`
    )
    .join("\n\n");

  const header = `// ${RAILSPEC_GENERATED_MARKER} id=${graph.id} format=vitest assertions_sha256=${computeAssertionsHash(graph)} — DO NOT EDIT (managed by RailSpec)`;
  const entrypointHeader = graph.intent?.entrypoint
    ? ""
    : `// TODO: Export \`${fnName}\` from "${importModule}" (or set \`intent.entrypoint: { module, function }\` in intent.yaml)\n// and adapt the assertion input shapes below to match your implementation.\n`;

  return `${header}
${entrypointHeader}import { describe, it, expect } from "vitest";
import { ${fnName} } from ${JSON.stringify(importModule)};

describe(${JSON.stringify(graph.id)}, () => {
${tests}
});`;
}

function escapePyTripleDouble(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r/g, "")
    .replace(/"""/g, '\\"\\"\\"')
    .replace(/"$/, '\\"');
}

export function compileToPytest(graph: IntentGraph): string {
  if (graph.assertions.length === 0) {
    return "# Lock edge cases in Phase 2 to generate runnable pytest assertions.\n";
  }

  const defaultPyModule = graph.id
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .replace(/^[^a-zA-Z_]/, "spec_")
    .toLowerCase();

  const pyModule = graph.intent?.entrypoint?.module
    ? graph.intent.entrypoint.module
        .replace(/^\.\//, "")
        .replace(/\.py$/i, "")
        .replace(/\//g, ".")
        .replace(/[^a-zA-Z0-9_.]/g, "_")
    : defaultPyModule;
  const pyFn = graph.intent?.entrypoint?.function ?? "execute_intent";

  const tests = graph.assertions
    .map((a, idx) => {
      const fnSlug = a.id
        .replace(/[^a-zA-Z0-9_]/g, "_")
        .replace(/^[^a-zA-Z_]/, `case_${idx + 1}_`)
        .toLowerCase();
      const safeDoc = escapePyTripleDouble(`${a.id}: ${a.scenario}`);
      return `def test_${fnSlug}():
    """${safeDoc}"""
    payload = json.loads(${JSON.stringify(JSON.stringify(a.input))})
    expected = json.loads(${JSON.stringify(JSON.stringify(a.expected))})
    result = ${pyFn}(payload)
    for key, expected_val in expected.items():
        assert result.get(key) == expected_val, (
            ${JSON.stringify(a.id)} + f" mismatch on {key!r}: got {result.get(key)!r}, expected {expected_val!r}"
        )`;
    })
    .join("\n\n\n");

  const header = `# ${RAILSPEC_GENERATED_MARKER} id=${graph.id} format=pytest assertions_sha256=${computeAssertionsHash(graph)} — DO NOT EDIT (managed by RailSpec)`;
  const pyEntrypointHeader = graph.intent?.entrypoint
    ? ""
    : `# TODO: Define \`${pyFn}\` in "${pyModule}" (or set \`intent.entrypoint: { module, function }\` in intent.yaml)\n# and adapt the assertion input shapes below to match your implementation.\n`;

  return `${header}
"""Compiled RailSpec assertions for ${escapePyTripleDouble(graph.id)}."""

${pyEntrypointHeader}import json

from ${pyModule} import ${pyFn}


${tests}
`;
}
