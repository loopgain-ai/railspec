import { type IntentGraph, IntentGraphSchema } from "./schema";
export {
  MAX_YAML_BYTES,
  parseIntentYaml,
  serializeIntentYaml,
} from "./yaml";

export const STORAGE_KEY = "railspec:v0.1:active-graph";
const LEGACY_STORAGE_KEY = "executable-intent-studio:v0.1:active-graph";

export interface StoredStudioState {
  graph: IntentGraph;
  savedAt: string;
}

export function saveGraphToStorage(graph: IntentGraph): string | null {
  try {
    const savedAt = new Date().toISOString();
    const payload: StoredStudioState = { graph, savedAt };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return savedAt;
  } catch {
    return null;
  }
}

export function loadGraphFromStorage(): StoredStudioState | null {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ??
      localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { graph?: unknown; savedAt?: unknown };
    const result = IntentGraphSchema.safeParse(parsed.graph);
    if (!result.success) return null;
    return {
      graph: result.data,
      savedAt:
        typeof parsed.savedAt === "string"
          ? parsed.savedAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function clearStoredGraph(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "text/plain;charset=utf-8"
): void {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, "_") || "download.txt";
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeFilename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
