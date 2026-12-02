import yaml from "js-yaml";
import { type IntentGraph, IntentGraphSchema } from "./schema";

export const MAX_YAML_BYTES = 256 * 1024;

export function serializeIntentYaml(graph: IntentGraph): string {
  return yaml.dump(graph, { lineWidth: 100, noRefs: true });
}

export function parseIntentYaml(yamlText: string): IntentGraph {
  const byteLength = new TextEncoder().encode(yamlText).length;
  if (byteLength > MAX_YAML_BYTES) {
    throw new Error(
      `intent.yaml exceeds maximum allowed size (${MAX_YAML_BYTES} bytes)`
    );
  }

  let rawDoc: unknown;
  try {
    rawDoc = yaml.load(yamlText, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    throw new Error(
      `Invalid YAML syntax: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const result = IntentGraphSchema.safeParse(rawDoc);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid intent.yaml schema: ${details}`);
  }

  return result.data;
}
