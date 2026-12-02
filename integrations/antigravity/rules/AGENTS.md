# RailSpec Plugin Rules

When the user asks to design, clarify, test, guard, or audit a feature or
automation backed by `intent.yaml`:

- Use the `railspec` skill for the 5-step workflow (Typed NL -> Counterexamples
  -> Runtime Guardrails -> Spatial Canvas -> Drift Verification).
- **Always pass explicit `workspaceRoot` / `specPath`:** Because Antigravity
  shares one `railspec_studio` MCP server across workspaces, always pass
  `workspaceRoot` to `intent_list_specs` and `specPath` (e.g.
  `<workspace>/intent.yaml`) to `intent_read`, `intent_write`,
  `intent_open_studio`, `intent_apply_binding`, `intent_lock_assertion`,
  `intent_add_invariant`, `intent_compile`, and `intent_check_drift`.
- **Side-pane-first UX:** In Antigravity, open `intent_open_studio` at the very
  start of Phase 1 (passing `specPath` and `issues[]` for highlighted
  ambiguities) and drive Phase 2 by pushing `counterexamples[]` to
  `intent_open_studio(specPath, phase: "p2")` so the user clicks and resolves
  specs visually in the side pane instead of using chat Q&A popups.
- **Prefer token-aware shell rules (`!invokes`):** For shell command guardrails,
  prefer `command !invokes 'git push --force'` or
  `command !invokes 'git commit --no-verify'` over raw substring `!contains` so
  read-only commands (`grep`, `echo`, commit messages) never trigger false
  positives.
- No external `LLM_API_KEY` is needed inside Antigravity: inspect workspace
  schemas directly and push highlights/counterexamples via `intent_open_studio`
  or persist bindings/assertions via `intent_apply_binding` and
  `intent_lock_assertion`.
- Run `intent_check_drift` after implementation changes to catch stale offsets,
  renamed schema fields, unparseable invariants, or missing tests.
- Respect all `PreToolUse` guardrail decisions enforced by `intent.yaml`
  invariants; never attempt to work around a `deny` or `force_ask` block.
