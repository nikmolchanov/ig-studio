# Work log

Every action and the reason for it, in order (ub-mode "Keep a Log").

1. Read the ub-mode skill from github.com/unclebob/ub-mode. Reason: the user asked the app to be written with it. The user excluded the "Push to the main line" step, so commits stay local.
2. Tried to install crapper / dryer / mutator (need Python ≥ 3.11; only 3.10 is installed) via uv. The environment blocked installing third-party code; gates are deferred to the user (see README "Quality gates").
3. Chose TypeScript run directly by Node 22 (type stripping) + Vitest. Reason: the gate tools support TypeScript, Type System Discipline asks for types, and no build step keeps the app small.
4. Vendored instagram-agent 1.0.0 (MIT) into `vendor/instagram-agent`. Reason: the app passes it to `claude --plugin-dir`, so it works on any machine with the CLI, plugin installed or not.
5. Wrote the domain types and GLOSSARY.md before any logic. Reason: "Get the data shape right before you write the logic". ScheduleState is a union so a failed post without an error, or a published post without a media id, cannot be written.
6. Metrics (median, engagement, outlier ranking, best times, growth) as pure functions, tests first. One test was wrong (100→103 is +3); fixed the test, not the code.
7. GraphSource for the Instagram API with Instagram Login, parsing every response with zod at the boundary. A test showed only some parse paths turned ZodError into InstagramError; root cause fixed by routing all parsing through one helper, not by adding guards.
8. Publishing takes an optional saved container id and reports a new one at once. Reason: idempotency; a crash after the container exists resumes instead of posting twice.
9. Deterministic DemoSource. Reason: the app and its tests run before the user has a token.
10. SQLite Store with CHECK constraints mirroring ScheduleState, and a Scheduler that serializes ticks and claims due posts atomically. Reason: one writer for publish state, enforced in the structure.
11. SkillRunner spawns `claude -p` with the vendored plugin and `--strict-mcp-config`. Reason: skills only write drafts; with no MCP servers they cannot post through any service. Verified live: /instagram-agent:ig-human loaded the vendored plugin and ran its Python tools.
12. Express API with zod-validated bodies; reel files must resolve inside data/uploads (path traversal test). Token is never sent back to the browser.
13. Vanilla-JS UI, no build step. Checked every page in the browser in demo mode; a real ig-caption run streamed end to end. Three layout bugs found and fixed there.
14. Covered error paths (invalid token → 502 and status message, token refresh, missing claude binary, CLI error result). Injected fetch into the context to test them without network; the tests failed before the injection.
15. Coverage: ~95% statements; the uncovered file is main.ts (process wiring). crapper / dryer / mutator not run: they need Python ≥ 3.11 and installing it was blocked. Their sources are cloned in ~/.local/share/ub-tools without virtualenvs.
16. Commits are local only, per the user's instruction; nothing was pushed.
17. Added bin/ig-studio and a double-clickable 'IG Studio.command'. Reason: the user asked to start the app from an executable file. Verified: cold start served /api/status and opened the browser; a second launch only opened the page.
