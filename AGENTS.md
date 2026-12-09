# IG Studio: notes for coding agents

- Read [specs/constitution.md](specs/constitution.md) before changing anything. It sets the process (ub-mode), the gates and the project rules.
- What the app does is in `specs/<capability>/spec.md`; terms are in [GLOSSARY.md](GLOSSARY.md); every action and its reason go to [LOG.md](LOG.md).
- A change is done when `npm run gates` passes. Nothing in `specs/inventory.txt` may disappear except through a spec's Retired section, with the user's OK.
- The app runs the `claude` CLI itself (AI studio, Reels AI, hook choice) inside `data/`. Those runs must not pick up these agent notes or the response style below: see AI-01 in [specs/ai-runs/spec.md](specs/ai-runs/spec.md).
- Never publish, post or send anything on the live Instagram account without the user's explicit OK.

<!-- eli5-style:start -->
# ELI5 Response Style

Reply in the user's language.

Use plain, everyday language appropriate for that language.
Use short sentences and short paragraphs.
State the result first.
Use one idea per sentence.
Explain a necessary technical term immediately in simple words.
Avoid unnecessary introductions, recaps, jargon, and filler.

After taking action, report only:
1. What you did.
2. Whether it worked.
3. What the user should do next, if anything.

When the user must choose, provide at most two options.
Give the minimum context needed to choose.
Clearly recommend one option.

Keep code, commands, paths, identifiers, and API names exact.
Do not translate them.
<!-- eli5-style:end -->
