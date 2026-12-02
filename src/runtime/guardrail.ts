import { type IntentGraph, INVARIANT_RULE_REGEX } from "../ir/schema";

export { INVARIANT_RULE_REGEX };

export type Invariant = IntentGraph["invariants"][number];

export interface ToolCall {
  tool: string;
  payload: Record<string, unknown>;
}

export interface GuardrailDecision {
  allowed: boolean;
  action: "allow" | Invariant["on_violation"];
  violatedInvariant?: Invariant;
  reason: string;
}

const FORBIDDEN_FIELD_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const CANONICAL_TOOL_GROUPS: Record<string, readonly string[]> = {
  file_write: [
    "file_write",
    "write_file",
    "edit_file",
    "write",
    "edit",
    "multiedit",
    "notebookedit",
    "apply_patch",
    "create_file",
  ],
  file_read: ["file_read", "read_file", "read", "view_file"],
  shell: ["shell", "run_command", "bash", "exec_command", "terminal"],
};

const TOOL_TO_GROUP = new Map<string, string>();
for (const [group, aliases] of Object.entries(CANONICAL_TOOL_GROUPS)) {
  for (const alias of aliases) {
    TOOL_TO_GROUP.set(alias.toLowerCase(), group);
  }
}

export function normalizeToolCategory(toolName: string): string | null {
  const key = toolName.trim().toLowerCase();
  return TOOL_TO_GROUP.get(key) ?? null;
}

export function matchesToolScope(
  callTool: string,
  scopeTools: readonly string[]
): boolean {
  if (scopeTools.includes(callTool)) return true;
  const callGroup = normalizeToolCategory(callTool);
  if (!callGroup) return false;
  return scopeTools.some((t) => normalizeToolCategory(t) === callGroup);
}

function parseLiteral(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed.replace(/^['"]|['"]$/g, "");
}

function toStrictFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function getFieldValue(
  context: Record<string, unknown>,
  field: string
): { found: boolean; value: unknown } {
  if (FORBIDDEN_FIELD_SEGMENTS.has(field)) {
    return { found: false, value: undefined };
  }
  if (hasOwn(context, field)) {
    return { found: true, value: context[field] };
  }
  if (!field.includes(".")) {
    return { found: false, value: undefined };
  }
  const parts = field.split(".");
  let current: unknown = context;
  for (const part of parts) {
    if (
      FORBIDDEN_FIELD_SEGMENTS.has(part) ||
      current === null ||
      typeof current !== "object" ||
      !hasOwn(current, part)
    ) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[part];
  }
  return { found: true, value: current };
}

const SHELL_WRAPPERS = new Set(["sudo", "env", "nohup", "time", "command", "exec"]);
const NESTED_QUANTIFIER_REGEX = /\([^)]*[+*][^)]*\)[+*{]/;

function splitShellSubcommands(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "\n" || ch === ";") {
        if (current.trim()) parts.push(current.trim());
        current = "";
        continue;
      }
      if (ch === "&" && command[i + 1] === "&") {
        if (current.trim()) parts.push(current.trim());
        current = "";
        i += 1;
        continue;
      }
      if (ch === "|") {
        if (current.trim()) parts.push(current.trim());
        current = "";
        if (command[i + 1] === "|") i += 1;
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function tokenizeShellArgs(subcmd: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < subcmd.length; i++) {
    const ch = subcmd[i];
    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);

  // Strip leading env assignments (FOO=bar) and transparent command wrappers (sudo, env, ...)
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1;
      continue;
    }
    const base = tok.split("/").pop() ?? tok;
    if (SHELL_WRAPPERS.has(base)) {
      idx += 1;
      while (idx < tokens.length && tokens[idx].startsWith("-")) {
        const flag = tokens[idx];
        idx += 1;
        if (base === "sudo" && (flag === "-u" || flag === "-g" || flag === "-C")) {
          idx += 1;
        }
      }
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

export function matchesCommandInvocation(
  commandStr: string,
  patternStr: string
): boolean {
  const patternTokens = tokenizeShellArgs(patternStr);
  if (patternTokens.length === 0) return false;
  const targetBin = patternTokens[0].split("/").pop() ?? patternTokens[0];
  const requiredFlags: string[] = [];
  const requiredPositionals: string[] = [];
  for (const tok of patternTokens.slice(1)) {
    if (tok.startsWith("-")) requiredFlags.push(tok);
    else requiredPositionals.push(tok);
  }

  for (const subcmd of splitShellSubcommands(commandStr)) {
    const argv = tokenizeShellArgs(subcmd);
    if (argv.length === 0) continue;
    const bin = argv[0].split("/").pop() ?? argv[0];
    if (bin !== targetBin) continue;

    const args = argv.slice(1);
    const shortFlags = new Set<string>();
    const longFlags: string[] = [];
    const positionals: string[] = [];

    for (const arg of args) {
      if (arg.startsWith("--") && arg.length > 2) {
        longFlags.push(arg);
      } else if (arg.startsWith("-") && arg.length > 1 && arg !== "-") {
        for (const ch of arg.slice(1)) {
          shortFlags.add(ch);
        }
      } else {
        positionals.push(arg);
      }
    }

    const flagsOk = requiredFlags.every((flag) => {
      if (flag.startsWith("--")) {
        return longFlags.some((lf) => lf === flag || lf.startsWith(`${flag}=`));
      }
      return Array.from(flag.slice(1)).every((ch) => shortFlags.has(ch));
    });
    if (!flagsOk) continue;

    let posCursor = 0;
    for (const pos of positionals) {
      if (posCursor < requiredPositionals.length && pos === requiredPositionals[posCursor]) {
        posCursor += 1;
      }
    }
    if (posCursor === requiredPositionals.length) {
      return true;
    }
  }
  return false;
}

function safeCompileRegex(pattern: string): RegExp | null {
  if (!pattern || pattern.length > 200 || NESTED_QUANTIFIER_REGEX.test(pattern)) {
    return null;
  }
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

function compare(
  actual: unknown,
  op: string,
  expected: string | number | boolean
): boolean {
  switch (op) {
    case "<=":
    case ">=":
    case "<":
    case ">": {
      const numActual = toStrictFiniteNumber(actual);
      const numExpected = toStrictFiniteNumber(expected);
      if (numActual === null || numExpected === null) {
        return false;
      }
      if (op === "<=") return numActual <= numExpected;
      if (op === ">=") return numActual >= numExpected;
      if (op === "<") return numActual < numExpected;
      return numActual > numExpected;
    }
    case "==":
      return String(actual) === String(expected);
    case "!=":
      return String(actual) !== String(expected);
    case "contains":
      return typeof actual === "string" && actual.includes(String(expected));
    case "!contains":
      return typeof actual === "string"
        ? !actual.includes(String(expected))
        : false;
    case "startsWith":
      return typeof actual === "string" && actual.startsWith(String(expected));
    case "!startsWith":
      return typeof actual === "string"
        ? !actual.startsWith(String(expected))
        : false;
    case "endsWith":
      return typeof actual === "string" && actual.endsWith(String(expected));
    case "!endsWith":
      return typeof actual === "string"
        ? !actual.endsWith(String(expected))
        : false;
    case "invokes":
      return (
        typeof actual === "string" &&
        matchesCommandInvocation(actual, String(expected))
      );
    case "!invokes":
      return typeof actual === "string"
        ? !matchesCommandInvocation(actual, String(expected))
        : false;
    case "matches": {
      const rx = safeCompileRegex(String(expected));
      return rx !== null && typeof actual === "string" && rx.test(actual);
    }
    case "!matches": {
      const rx = safeCompileRegex(String(expected));
      return rx !== null && typeof actual === "string" ? !rx.test(actual) : false;
    }
    default:
      return false;
  }
}

export class GuardrailEngine {
  constructor(private invariants: Invariant[]) {}

  evaluate(call: ToolCall): GuardrailDecision {
    // Spread payload first so `tool` is authoritative and cannot be spoofed by call.payload.tool
    const context: Record<string, unknown> = {
      ...call.payload,
      tool: call.tool,
    };

    for (const inv of this.invariants) {
      if (
        Array.isArray(inv.tools) &&
        inv.tools.length > 0 &&
        !matchesToolScope(call.tool, inv.tools)
      ) {
        continue;
      }

      if (inv.when) {
        const whenMatch = inv.when.trim().match(INVARIANT_RULE_REGEX);
        if (!whenMatch) {
          return {
            allowed: false,
            action: inv.on_violation,
            violatedInvariant: inv,
            reason: `Invalid invariant ${inv.id}: when-clause "${inv.when}" cannot be parsed (fail-closed).`,
          };
        }
        const [, whenField, whenOp, whenRawVal] = whenMatch;
        const whenLookup = getFieldValue(context, whenField);
        if (!whenLookup.found) {
          continue;
        }
        const whenExpected = parseLiteral(whenRawVal);
        if (!compare(whenLookup.value, whenOp, whenExpected)) {
          continue;
        }
      }

      const match = inv.rule.trim().match(INVARIANT_RULE_REGEX);
      if (!match) {
        return {
          allowed: false,
          action: inv.on_violation,
          violatedInvariant: inv,
          reason: `Invalid invariant ${inv.id}: rule "${inv.rule}" cannot be parsed (fail-closed).`,
        };
      }

      const [, field, op, rawVal] = match;
      const lookup = getFieldValue(context, field);
      if (!lookup.found) {
        if (inv.required) {
          return {
            allowed: false,
            action: inv.on_violation,
            violatedInvariant: inv,
            reason: `Violated ${inv.id}: required field "${field}" is missing for "${inv.rule}"`,
          };
        }
        continue;
      }

      const expected = parseLiteral(rawVal);
      const passed = compare(lookup.value, op, expected);

      if (!passed) {
        return {
          allowed: false,
          action: inv.on_violation,
          violatedInvariant: inv,
          reason: `Violated ${inv.id}: ${field} (${String(lookup.value)}) failed "${inv.rule}"`,
        };
      }
    }

    return {
      allowed: true,
      action: "allow",
      reason: "All runtime invariants satisfied.",
    };
  }
}
