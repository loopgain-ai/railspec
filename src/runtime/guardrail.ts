import { type IntentGraph, INVARIANT_RULE_REGEX } from "../ir/schema";

export { INVARIANT_RULE_REGEX };

export type Invariant = IntentGraph["invariants"][number];

export interface ToolCall {
  tool: string;
  payload: Record<string, unknown>;
}

export interface GuardrailViolation {
  invariant: Invariant;
  reason: string;
}

export interface GuardrailDecision {
  allowed: boolean;
  action: "allow" | Invariant["on_violation"];
  violatedInvariant?: Invariant;
  violations?: GuardrailViolation[];
  reason: string;
}

const VIOLATION_SEVERITY: Record<Invariant["on_violation"], number> = {
  block_call: 1,
  require_approval: 2,
  halt_and_alert: 3,
};

const FORBIDDEN_FIELD_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const CANONICAL_TOOL_GROUPS: Record<string, readonly string[]> = {
  file_write: [
    "file_write",
    "write_file",
    "write_to_file",
    "edit_file",
    "replace_file_content",
    "multi_replace_file_content",
    "write",
    "edit",
    "multiedit",
    "notebookedit",
    "apply_patch",
    "create_file",
    "strreplace",
    "delete",
    "delete_file",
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

const SHELL_WRAPPERS = new Set([
  "sudo",
  "env",
  "nohup",
  "time",
  "command",
  "exec",
  "nice",
  "timeout",
  "builtin",
]);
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
      if (ch === "&") {
        // Preserve redirections like 2>&1, >&2, &>file
        const prev = command[i - 1];
        const next = command[i + 1];
        if (prev === ">" || next === ">") {
          current += ch;
          continue;
        }
        if (current.trim()) parts.push(current.trim());
        current = "";
        if (next === "&") i += 1;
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

/**
 * Extracts nested command substitutions `$(...)`, backtick `` `...` ``, and
 * subshell `( ... )` payloads outside single quotes so `!invokes` cannot be
 * bypassed by wrapping a forbidden command in a subshell or substitution.
 */
function extractInlineSubstitutions(command: string): string[] {
  const extracted: string[] = [];
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle) continue;

    // Backtick substitution: `...`
    if (ch === "`") {
      let inner = "";
      let j = i + 1;
      let innerEsc = false;
      while (j < command.length) {
        const c = command[j];
        if (innerEsc) {
          inner += c;
          innerEsc = false;
          j += 1;
          continue;
        }
        if (c === "\\") {
          innerEsc = true;
          j += 1;
          continue;
        }
        if (c === "`") break;
        inner += c;
        j += 1;
      }
      if (inner.trim()) extracted.push(inner.trim());
      i = j;
      continue;
    }

    // Command substitution $(...) or unquoted subshell (...)
    const isCmdSub = ch === "$" && command[i + 1] === "(";
    const isSubshell = !inDouble && ch === "(";
    if (isCmdSub || isSubshell) {
      const start = isCmdSub ? i + 2 : i + 1;
      let depth = 1;
      let j = start;
      let subSingle = false;
      let subDouble = false;
      let subEsc = false;
      while (j < command.length && depth > 0) {
        const c = command[j];
        if (subEsc) {
          subEsc = false;
          j += 1;
          continue;
        }
        if (c === "\\" && !subSingle) {
          subEsc = true;
          j += 1;
          continue;
        }
        if (c === "'" && !subDouble) {
          subSingle = !subSingle;
          j += 1;
          continue;
        }
        if (c === '"' && !subSingle) {
          subDouble = !subDouble;
          j += 1;
          continue;
        }
        if (!subSingle && !subDouble) {
          if (c === "(") depth += 1;
          else if (c === ")") depth -= 1;
        }
        if (depth > 0) j += 1;
      }
      const inner = command.slice(start, j).trim();
      if (inner) extracted.push(inner);
      i = j;
    }
  }
  return extracted;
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
        } else if (base === "env" && (flag === "-u" || flag === "-C" || flag === "-S")) {
          idx += 1;
        } else if (base === "nice" && flag === "-n") {
          idx += 1;
        } else if (base === "timeout" && (flag === "-k" || flag === "-s")) {
          idx += 1;
        }
      }
      if (base === "timeout" && idx < tokens.length && /^\d+(\.\d+)?[smhd]?$/i.test(tokens[idx])) {
        idx += 1;
      }
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

const INLINE_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);

const CANONICAL_FLAG_ALIASES: Record<string, Record<string, readonly string[]>> = {
  git: {
    "--force": ["-f", "--force-with-lease", "--force-if-includes"],
    "--no-verify": ["-n"],
  },
};

function matchesFlag(
  requiredFlag: string,
  shortFlags: Set<string>,
  longFlags: string[],
  targetBin: string
): boolean {
  const checkSingle = (flag: string): boolean => {
    if (flag.startsWith("--")) {
      return longFlags.some((lf) => lf === flag || lf.startsWith(`${flag}=`));
    }
    return Array.from(flag.slice(1)).every((ch) => shortFlags.has(ch));
  };
  if (checkSingle(requiredFlag)) return true;
  const aliases = CANONICAL_FLAG_ALIASES[targetBin]?.[requiredFlag];
  if (aliases) {
    return aliases.some((alias) => checkSingle(alias));
  }
  return false;
}

function extractNestedShellCommands(argv: string[]): string[] {
  if (argv.length < 3) return [];
  const bin = argv[0].split("/").pop() ?? argv[0];
  if (!INLINE_SHELLS.has(bin)) return [];
  for (let i = 1; i < argv.length - 1; i++) {
    const arg = argv[i];
    if (
      arg === "-c" ||
      (arg.startsWith("-") && !arg.startsWith("--") && arg.slice(1).includes("c"))
    ) {
      return [argv[i + 1]];
    }
  }
  return [];
}

function matchesCommandInvocationDepth(
  commandStr: string,
  targetBin: string,
  requiredFlags: string[],
  requiredPositionals: string[],
  depth: number
): boolean {
  if (depth > 3) return false;
  // Inspect any nested command substitutions $(...), `...`, or subshells (...)
  for (const nestedSub of extractInlineSubstitutions(commandStr)) {
    if (
      matchesCommandInvocationDepth(
        nestedSub,
        targetBin,
        requiredFlags,
        requiredPositionals,
        depth + 1
      )
    ) {
      return true;
    }
  }
  for (const subcmd of splitShellSubcommands(commandStr)) {
    const argv = tokenizeShellArgs(subcmd);
    if (argv.length === 0) continue;

    // Recursively inspect `sh -c "..."`, `bash -lc "..."`, `zsh -c "..."` payloads
    for (const nested of extractNestedShellCommands(argv)) {
      if (
        matchesCommandInvocationDepth(
          nested,
          targetBin,
          requiredFlags,
          requiredPositionals,
          depth + 1
        )
      ) {
        return true;
      }
    }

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

    let posCursor = 0;
    let pushPosIndex = -1;
    for (let pi = 0; pi < positionals.length; pi++) {
      const pos = positionals[pi];
      if (
        posCursor < requiredPositionals.length &&
        pos === requiredPositionals[posCursor]
      ) {
        if (pos === "push" && pushPosIndex === -1) {
          pushPosIndex = pi;
        }
        posCursor += 1;
      }
    }
    if (posCursor !== requiredPositionals.length) continue;

    // For `git push --force`, also catch `+refspec` force pushes (e.g. `git -C . push origin +main`)
    const hasGitForceRefspec =
      targetBin === "git" &&
      pushPosIndex >= 0 &&
      positionals.slice(pushPosIndex + 1).some((arg) => arg.startsWith("+") && arg.length > 1);

    const flagsOk = requiredFlags.every((flag) => {
      if (matchesFlag(flag, shortFlags, longFlags, targetBin)) return true;
      if (
        hasGitForceRefspec &&
        (flag === "--force" || flag === "-f")
      ) {
        return true;
      }
      return false;
    });
    if (!flagsOk) continue;

    return true;
  }
  return false;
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
  return matchesCommandInvocationDepth(
    commandStr,
    targetBin,
    requiredFlags,
    requiredPositionals,
    0
  );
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

    const violations: GuardrailViolation[] = [];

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
          violations.push({
            invariant: inv,
            reason: `Invalid invariant ${inv.id}: when-clause "${inv.when}" cannot be parsed (fail-closed).`,
          });
          continue;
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
        violations.push({
          invariant: inv,
          reason: `Invalid invariant ${inv.id}: rule "${inv.rule}" cannot be parsed (fail-closed).`,
        });
        continue;
      }

      const [, field, op, rawVal] = match;
      const lookup = getFieldValue(context, field);
      if (!lookup.found) {
        if (inv.required) {
          violations.push({
            invariant: inv,
            reason: `Violated ${inv.id}: required field "${field}" is missing for "${inv.rule}"`,
          });
        }
        continue;
      }

      const expected = parseLiteral(rawVal);
      const passed = compare(lookup.value, op, expected);

      if (!passed) {
        violations.push({
          invariant: inv,
          reason: `Violated ${inv.id}: ${field} (${String(lookup.value)}) failed "${inv.rule}"`,
        });
      }
    }

    if (violations.length > 0) {
      // Escalate to the most severe violated action: halt_and_alert > require_approval > block_call
      let primary = violations[0];
      for (let i = 1; i < violations.length; i++) {
        if (
          VIOLATION_SEVERITY[violations[i].invariant.on_violation] >
          VIOLATION_SEVERITY[primary.invariant.on_violation]
        ) {
          primary = violations[i];
        }
      }
      const combinedReason =
        violations.length === 1
          ? primary.reason
          : `${primary.reason} (+${violations.length - 1} more: ${violations
              .filter((v) => v !== primary)
              .map((v) => v.invariant.id)
              .join(", ")})`;
      return {
        allowed: false,
        action: primary.invariant.on_violation,
        violatedInvariant: primary.invariant,
        violations,
        reason: combinedReason,
      };
    }

    return {
      allowed: true,
      action: "allow",
      reason: "All runtime invariants satisfied.",
    };
  }
}
