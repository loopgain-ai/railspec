import yaml from "js-yaml";
import { type Lockfile, LockfileSchema } from "./schema";
import { MAX_YAML_BYTES } from "./yaml";

export function parseLockfileYaml(yamlText: string): Lockfile {
  const byteLength = new TextEncoder().encode(yamlText).length;
  if (byteLength > MAX_YAML_BYTES) {
    throw new Error(
      `intent.lock.yaml exceeds maximum allowed size (${MAX_YAML_BYTES} bytes)`
    );
  }

  let rawDoc: unknown;
  try {
    rawDoc = yaml.load(yamlText, { schema: yaml.JSON_SCHEMA });
  } catch (err) {
    throw new Error(
      `Invalid intent.lock.yaml syntax: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const result = LockfileSchema.safeParse(rawDoc);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid intent.lock.yaml schema: ${details}`);
  }

  return result.data;
}

export function serializeLockfileYaml(lockfile: Lockfile): string {
  return yaml.dump(lockfile, { lineWidth: 100, noRefs: true, sortKeys: true });
}
