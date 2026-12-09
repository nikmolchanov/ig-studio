import { describe, expect, it } from "vitest";
import { checkSpecs, parseSpec, type Spec } from "../gates/specs.ts";

const SPEC = `# Publishing

Some prose. - **NOT-01** a bullet in prose is not a criterion [verify: test]

## Criteria

- **PUB-01** Publishes a due post once. [verify: test]
  - test: scheduler.test.ts › Scheduler › publishes once
  - route: POST /api/publish
- **PUB-02** Uploads a reel from disk. [verify: contract]
  - contract: PUB-C1
  - test: graph.test.ts › uploads a reel
- **PUB-03** Picks a good hook. [verify: eval]
  - eval: hook-choice
- **PUB-04** Looks right on a phone. [verify: manual]
  - manual: the user opens the reel on the phone

## External contracts

| ID | Call | Assumption | Status |
| --- | --- | --- | --- |
| PUB-C1 | POST me/media | resumable upload | broken 2026-11-11 |
| PUB-C2 | GET me | profile | verified 2026-12-09 |
| PUB-C3 | POST me/media_publish | publish | docs-only |

## Design

- **DES-01** not a criterion either [verify: test]

## Retired

- \`route: GET /api/old\` — moved to /api/new (LOG 12)
`;

const world = {
  tests: ["test: test/scheduler.test.ts › Scheduler › publishes once", "test: test/graph.test.ts › uploads a reel"],
  routes: ["route: POST /api/publish"],
  evalSuites: ["hook-choice"],
};

describe("parseSpec", () => {
  const spec = parseSpec("specs/publishing/spec.md", SPEC);

  it("reads criteria only from the Criteria section, with their verification and the lines under them", () => {
    expect(spec.criteria).toEqual([
      {
        id: "PUB-01",
        verify: "test",
        where: "specs/publishing/spec.md:7",
        refs: [
          { kind: "test", value: "scheduler.test.ts › Scheduler › publishes once" },
          { kind: "route", value: "POST /api/publish" },
        ],
      },
      {
        id: "PUB-02",
        verify: "contract",
        where: "specs/publishing/spec.md:10",
        refs: [
          { kind: "contract", value: "PUB-C1" },
          { kind: "test", value: "graph.test.ts › uploads a reel" },
        ],
      },
      { id: "PUB-03", verify: "eval", where: "specs/publishing/spec.md:13", refs: [{ kind: "eval", value: "hook-choice" }] },
      { id: "PUB-04", verify: "manual", where: "specs/publishing/spec.md:15", refs: [{ kind: "manual", value: "the user opens the reel on the phone" }] },
    ]);
  });

  it("reads contracts from the table, skipping its head", () => {
    expect(spec.contracts).toEqual([
      { id: "PUB-C1", status: "broken", date: "2026-11-11", where: "specs/publishing/spec.md:22" },
      { id: "PUB-C2", status: "verified", date: "2026-12-09", where: "specs/publishing/spec.md:23" },
      { id: "PUB-C3", status: "docs-only", date: null, where: "specs/publishing/spec.md:24" },
    ]);
  });

  it("reads retired items with their reasons", () => {
    expect(spec.retired).toEqual(["route: GET /api/old"]);
    expect(spec.problems).toEqual([]);
  });

  it("reports criteria, references, contracts and retired lines it cannot read", () => {
    const bad = parseSpec(
      "s.md",
      [
        "## Criteria",
        "  - test: orphan.test.ts › x",
        "- **PUB-1** short id [verify: test]",
        "- **PUB-05** no verification",
        "- **PUB-06** fine [verify: test]",
        "  - tset: typo.test.ts › x",
        "## External contracts",
        "| ID | Call | Assumption | Status |",
        "| --- | --- | --- | --- |",
        "| PUB-C9 | GET | x | verified |",
        "| C9 | GET | x | docs-only |",
        "| PUB-C8 | GET | x | maybe |",
        "## Retired",
        "- `route: GET /x`",
        "- route: GET /y — no backticks",
      ].join("\n"),
    );
    expect(bad.problems).toEqual([
      { where: "s.md:2", message: "a reference line with no criterion above it" },
      { where: "s.md:3", message: "a criterion line must read `- **ABC-01** behaviour [verify: test|eval|contract|manual]`" },
      { where: "s.md:4", message: "a criterion line must read `- **ABC-01** behaviour [verify: test|eval|contract|manual]`" },
      { where: "s.md:6", message: "unknown reference kind 'tset' (test, route, eval, contract, manual)" },
      { where: "s.md:10", message: "contract status must be `verified <date>`, `broken <date>`, `docs-only` or `mocked-only`" },
      { where: "s.md:11", message: "contract id must look like ABC-C1" },
      { where: "s.md:12", message: "contract status must be `verified <date>`, `broken <date>`, `docs-only` or `mocked-only`" },
      { where: "s.md:14", message: "a retired line must read - `item` — reason" },
      { where: "s.md:15", message: "a retired line must read - `item` — reason" },
    ]);
    expect(bad.criteria.map((c) => c.id)).toEqual(["PUB-06"]);
    expect(bad.contracts).toEqual([]);
    expect(bad.retired).toEqual([]);
  });
});

describe("checkSpecs", () => {
  const spec = parseSpec("p.md", SPEC);

  it("passes criteria whose proof exists and stops on a contract nobody has seen hold", () => {
    expect(checkSpecs([spec], world)).toEqual([{ where: "p.md:10", message: "PUB-02 rests on contract PUB-C1, which is broken 2026-11-11" }]);
  });

  it("names every reference that points at nothing", () => {
    const problems = checkSpecs([spec], { tests: [], routes: [], evalSuites: [] });
    expect(problems).toEqual([
      { where: "p.md:7", message: "PUB-01: no passing test 'scheduler.test.ts › Scheduler › publishes once'" },
      { where: "p.md:7", message: "PUB-01: no route 'POST /api/publish'" },
      { where: "p.md:10", message: "PUB-02: no passing test 'graph.test.ts › uploads a reel'" },
      { where: "p.md:10", message: "PUB-02 rests on contract PUB-C1, which is broken 2026-11-11" },
      { where: "p.md:13", message: "PUB-03: no eval suite 'hook-choice'" },
    ]);
  });

  it("asks each kind of verification for its own proof", () => {
    const bare = parseSpec(
      "b.md",
      ["## Criteria", "- **B-01** t [verify: test]", "- **B-02** e [verify: eval]", "- **B-03** c [verify: contract]", "- **B-04** m [verify: manual]"].join("\n"),
    );
    expect(checkSpecs([bare], world)).toEqual([
      { where: "b.md:2", message: "B-01 has no test: name one under it or put B-01 in a test title" },
      { where: "b.md:3", message: "B-02 has no eval suite under it" },
      { where: "b.md:4", message: "B-03 has no contract under it" },
      { where: "b.md:5", message: "B-04 does not say how it is checked by hand" },
    ]);
  });

  it("accepts a test that carries the criterion's id in its title, but not a longer id that starts the same", () => {
    const one = parseSpec("t.md", "## Criteria\n- **NEW-01** x [verify: test]");
    expect(checkSpecs([one], { ...world, tests: ["test: test/n.test.ts › NEW-01 publishes once"] })).toEqual([]);
    expect(checkSpecs([one], { ...world, tests: ["test: test/n.test.ts › x › NEW-01"] })).toEqual([]);
    expect(checkSpecs([one], { ...world, tests: ["test: test/n.test.ts › NEW-012 other"] })).toHaveLength(1);
    expect(checkSpecs([one], { ...world, tests: ["test: test/n.test.ts › XNEW-01 other"] })).toHaveLength(1);
  });

  it("accepts only contracts that were seen to hold, and names unknown ones", () => {
    const text = (status: string) =>
      ["## Criteria", "- **K-01** k [verify: contract]", "  - contract: K-C1", "## External contracts", `| K-C1 | GET | x | ${status} |`].join("\n");
    expect(checkSpecs([parseSpec("k.md", text("verified 2026-12-09"))], world)).toEqual([]);
    expect(checkSpecs([parseSpec("k.md", text("mocked-only"))], world)).toEqual([{ where: "k.md:2", message: "K-01 rests on contract K-C1, which is mocked-only" }]);
    const unknown = parseSpec("u.md", ["## Criteria", "- **K-01** k [verify: contract]", "  - contract: K-C7"].join("\n"));
    expect(checkSpecs([unknown], world)).toEqual([{ where: "u.md:2", message: "K-01: no contract 'K-C7' in any spec" }]);
  });

  it("refuses an id used twice, across specs too", () => {
    const a = parseSpec("a.md", "## Criteria\n- **D-01** x [verify: manual]\n  - manual: look\n## External contracts\n| D-C1 | GET | x | verified 2026-12-09 |");
    const b = parseSpec("b.md", "## Criteria\n- **D-01** y [verify: manual]\n  - manual: look\n## External contracts\n| D-C1 | GET | x | verified 2026-12-09 |");
    expect(checkSpecs([a, b], world)).toEqual([
      { where: "b.md:2", message: "D-01 is also defined at a.md:2" },
      { where: "b.md:5", message: "D-C1 is also defined at a.md:5" },
    ]);
  });

  it("carries the problems found while reading", () => {
    const broken: Spec = { ...parseSpec("x.md", ""), problems: [{ where: "x.md:1", message: "m" }] };
    expect(checkSpecs([broken], world)).toEqual([{ where: "x.md:1", message: "m" }]);
  });
});
