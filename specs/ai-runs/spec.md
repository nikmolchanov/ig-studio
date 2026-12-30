# The app's own Claude runs

IG Studio asks the local `claude` CLI for drafts and judgements, with the user's own Claude Code login:
the AI studio runs the 13 **skills**, Reels AI looks at frames of reels, and a **hook variant** gets its opening picked from frames.
These runs write drafts only; they never publish or send.

## Data

- `buildArgs` and `buildPrompt` (`src/ai/prompt.ts`) make a skill run; `SkillRunner` (`src/ai/runner.ts`) streams it and keeps every **run** with its session id.
- `askWithFiles` (`src/ai/vision.ts`) asks one question about the files in one folder and returns the answer text.
- Runs work in `data/workspace` (skills) or a folder of frames under `data/`; both are inside the repository folder.

## Criteria

- **AI-01** A run reads only the user's own Claude settings, not the repository's notes for coding agents (CLAUDE.md, AGENTS.md) or its response style, so tooling for coding agents cannot change the drafts. [verify: contract]
  - contract: AI-C1
  - test: ai.test.ts › buildArgs › AI-01 reads only the user's settings, not the repository's notes for coding agents
  - test: vision.test.ts › askWithFiles › AI-01 reads only the user's settings, not the repository's notes for coding agents
- **AI-02** A skill runs headless with the vendored plugin, no MCP servers and streaming output; its system prompt forbids posting, sending and publishing. [verify: test]
  - test: ai.test.ts › buildArgs › runs headless with the vendored plugin, no MCP servers, and streaming output
- **AI-03** A follow-up goes into the same Claude session. [verify: test]
  - test: ai.test.ts › buildArgs › resumes the session for a follow-up
  - test: ai.test.ts › SkillRunner › sends a follow-up into the same session
- **AI-04** Comments written by other people reach a skill only as quoted, untrusted data. [verify: test]
  - test: ai.test.ts › context › quotes other people's comments as untrusted data
- **AI-05** A run that cannot start, ends in an error or ends without a result shows as an error, never as an answer; an empty successful answer stays empty. [verify: test]
  - test: ai.test.ts › SkillRunner › explains when the claude CLI cannot be started
  - test: ai.test.ts › SkillRunner › marks a result the CLI reports as an error
  - test: ai.test.ts › SkillRunner › records the error when the CLI exits without a result
  - test: ai.test.ts › keeps an empty successful answer as empty, not as a failure
  - test: vision.test.ts › askWithFiles › turns Claude's error and a failed run into errors
  - test: vision.test.ts › askWithFiles › reports a claude binary that cannot start
- **AI-06** A question about frames lets Claude only read the files in its folder. [verify: test]
  - test: vision.test.ts › askWithFiles › lets Claude read files in a folder and returns its answer

## External contracts

| ID | Call | Assumption | Status |
| --- | --- | --- | --- |
| AI-C1 | `claude -p … --setting-sources user`, run from a folder inside the repository | The CLI loads the user's settings only and skips the project's CLAUDE.md, AGENTS.md and `.claude/settings.json` (the ELI5 output style) | verified 2026-12-30 |
| AI-C2 | `claude -p --output-format stream-json --verbose --include-partial-messages` | Events: system/init with the session id, text deltas, tool use, then one result | verified 2026-10-31 |

AI-C2: the AI studio's runs of 2026-10-31 (ig-story, ig-carousel) streamed and were stored.
AI-C1 was seen on claude 2.1.316 with a scratch repository, each probe next to a control run without `--setting-sources user`:
- a codeword in its CLAUDE.md and AGENTS.md, asked from a subfolder: the app's arguments answered NONE, the control knew the codeword;
- an output style and a SessionStart hook in its `.claude/settings.json`, run from its root: the app's arguments used neither, the control used both. (From a subfolder the CLI does not read the root's settings even without the flag, so that place proves nothing.)

Repeat it after a major update of the CLI. It needs a signed-in CLI (`claude auth login`).

## Design

Every run passes `--strict-mcp-config` (no MCP servers, so nothing can be posted) and `--setting-sources user` (no project files).
Claude Code finds CLAUDE.md files by walking up from the working folder, and `data/` is inside the repository, so without the second flag
the coding agents' notes and the ELI5 style would reach every draft. Quality of the answers themselves is for eval suites, still to come.

## Out of scope

- The skills' own texts and scripts (`vendor/instagram-agent`).
- What the AI studio page shows while a run streams.
