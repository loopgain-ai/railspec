# Security Policy

## Supported Versions

RailSpec is currently in `0.x` active development. Security fixes are applied to the latest `main` branch and released in the next minor/patch version.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities (such as guardrail bypasses, expression-evaluator escapes, path-confinement issues, or MCP proxy leaks) via public GitHub Issues.

Instead, use **GitHub Private Vulnerability Reporting** on this repository:
- Go to the **Security** tab -> **Advisories** -> **Report a vulnerability**.

Include:
1. A concise description of the issue and affected component (GuardrailEngine, MCP server/proxy, CLI hook, compiler, or Studio).
2. Minimal reproduction steps or a failing `intent.yaml` + tool-call payload.
3. Expected vs. actual behavior.

We will acknowledge reports within 48 hours and coordinate a fix and disclosure timeline with you.
