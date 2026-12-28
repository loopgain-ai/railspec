# Changelog

## 0.1.7 — 2026-12-28

### Added
- Native `PreToolUse` hooks for Cursor (`.cursor/hooks.json`) and OpenAI Codex CLI (`.codex/hooks.json`).
- `railspec setup cursor` and `railspec setup codex` now install those hooks idempotently, alongside the existing MCP server, rules, and skill.
- Codex `apply_patch` parsing for `Update File`, `Add File`, `Delete File`, and `Move to` headers, including multi-file patches.
- Cursor deny verdicts return `permission: "deny"` and exit code `2`; Codex deny verdicts return `hookSpecificOutput.permissionDecision: "deny"`.

### Changed
- Cloudflare Pages is the canonical production host for `railspec.dev`. Vercel hosting files (`vercel.json` and `api/`) were removed; shared Fetch handlers now live under `server/`.
- Docs, README, Guides, and `llms.txt` now describe native hooks for Claude Code, Antigravity, Codex CLI, and Cursor. Codex CLI users must trust the repo-local hook once with `/hooks`.
- MCP proxy (`railspec mcp -- <upstream>`) and CI `railspec diff-gate` remain complementary enforcement layers.
