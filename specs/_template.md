# Capability name

One paragraph: what this capability is for, in the user's words. Terms in **bold** are in [GLOSSARY.md](../GLOSSARY.md).

## Data

The types this capability owns or reads, by name and file, e.g. `ScheduledPost` in `src/domain/types.ts`.
Shape first: the illegal states should be impossible to write.

## Criteria

One observable behaviour per line: an ID, the behaviour, and how it is verified.
The lines under a criterion say where the proof is. `npm run gates` checks every one of them.

- **XXX-01** When something happens, the app does something the user can see. [verify: test]
  - test: example.test.ts › describe block › test title
  - route: POST /api/example
- **XXX-02** Something that only holds if another system behaves as assumed. [verify: contract]
  - contract: XXX-C1
- **XXX-03** Something judged by taste or produced by a model. [verify: eval]
  - eval: example-suite
- **XXX-04** Something only a person can check. [verify: manual]
  - manual: who checks what, and where

A new test may instead carry the ID in its title, e.g. `it("XXX-05 publishes once", …)`.

## External contracts

What the code assumes about systems it does not own, and whether anyone has seen it hold.

| ID | Call | Assumption | Status |
| --- | --- | --- | --- |
| XXX-C1 | POST graph.instagram.com/{version}/me/media | What we send and what we expect back | verified 2026-01-01 |

Status is one of `verified <date>` (seen to hold against the live service), `docs-only`, `mocked-only`, `broken <date>` (seen to fail live).
Only `verified` passes the gate.

## Design

How it is built and why, as if it had been built this way from the start. Kept current; the history goes to LOG.md.

## Out of scope

## Retired

Anything the app stops doing. Each line needs the user's OK and a reason.

- `route: GET /api/example-old` — why it went and where its job moved (LOG n).
