# Work log

Every action and the reason for it, in order (ub-mode "Keep a Log").

1. Read the ub-mode skill from github.com/unclebob/ub-mode. Reason: the user asked the app to be written with it. The user excluded the "Push to the main line" step, so commits stay local.
2. Tried to install crapper / dryer / mutator (need Python ≥ 3.11; only 3.10 is installed) via uv. The environment blocked installing third-party code; gates are deferred to the user (see README "Quality gates").
3. Chose TypeScript run directly by Node 22 (type stripping) + Vitest. Reason: the gate tools support TypeScript, Type System Discipline asks for types, and no build step keeps the app small.
4. Vendored instagram-agent 1.0.0 (MIT) into `vendor/instagram-agent`. Reason: the app passes it to `claude --plugin-dir`, so it works on any machine with the CLI, plugin installed or not.
5. Wrote the domain types and GLOSSARY.md before any logic. Reason: "Get the data shape right before you write the logic". ScheduleState is a union so a failed post without an error, or a published post without a media id, cannot be written.
