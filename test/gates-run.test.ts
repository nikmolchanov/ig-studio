import { describe, expect, it } from "vitest";
import { parseOptions, runGates, type Effects } from "../gates/run.ts";

const REPORT = {
  testResults: [{ name: "/r/test/a.test.ts", assertionResults: [{ ancestorTitles: ["S"], title: "publishes once", status: "passed" }] }],
};
const APP_JS = "const PAGES = { overview: o };\nconst ANALYTICS_VIEWS = { growth: g };";
const INVENTORY = "# baseline\npage: overview\nroute: GET /api/status\ntest: test/a.test.ts › S › publishes once\nview: growth\n";
const SPEC = "## Criteria\n- **PUB-01** publishes once [verify: test]\n  - test: a.test.ts › S › publishes once\n  - route: GET /api/status\n";
const EDN = String.raw`{:outcomes {"[\"src/a.ts\",\"a\",\"defn/f\",1,2,\"??\",\"||\"]" :survived}}`;

interface Fake {
  fx: Effects;
  calls: string[];
  lines: string[];
  written: Record<string, string>;
}

function fake(files: Record<string, string | null> = {}, codes: Record<string, { code: number; output?: string }> = {}): Fake {
  const all: Record<string, string | null> = {
    "public/app.js": APP_JS,
    "target/gates/vitest.json": JSON.stringify(REPORT),
    ".metrics/dry.edn": "{:candidates []}",
    "specs/inventory.txt": INVENTORY,
    "specs/publishing/spec.md": SPEC,
    "specs/_template.md": "- **XXX-01** ignored [verify: test]",
    ...files,
  };
  const calls: string[] = [];
  const lines: string[] = [];
  const written: Record<string, string> = {};
  const fx: Effects = {
    root: "/r",
    tools: "/t",
    run: async (cmd, args) => {
      const call = [cmd, ...args].join(" ");
      calls.push(call);
      const hit = Object.entries(codes).find(([prefix]) => call.startsWith(prefix))?.[1];
      return { code: hit?.code ?? 0, output: hit?.output ?? "" };
    },
    read: (path) => all[path] ?? null,
    write: (path, text) => {
      written[path] = text;
    },
    list: (dir) => [...new Set(Object.keys(all).filter((k) => k.startsWith(`${dir}/`) && all[k] !== null).map((k) => k.slice(dir.length + 1).split("/")[0]!))],
    routes: () => ["route: GET /api/status"],
    log: (line) => lines.push(line),
  };
  return { fx, calls, lines, written };
}

const FULL = { quick: false, record: false };

describe("runGates", () => {
  it("runs every gate in order and passes when all of them pass", async () => {
    const { fx, calls, lines } = fake();
    expect(await runGates(fx, FULL)).toBe(0);
    expect(calls).toEqual([
      "npx tsc --noEmit",
      "npx vitest run --coverage --reporter=dot --reporter=json --outputFile.json=target/gates/vitest.json",
      "/t/crapper/crapper --use-existing-coverage --threshold 10 src gates",
      "/t/dryer/dryer --threshold 0.8 src gates",
      "/t/dryer/dryer --threshold 0.8 public",
      "git status --porcelain -uall",
    ]);
    expect(lines).toEqual([
      "PASS typecheck",
      "PASS tests",
      "PASS crapper (CRAP < 10)",
      "PASS dryer src gates (similarity < 0.8)",
      "PASS dryer public (similarity < 0.8)",
      "PASS mutator",
      "     no changed sources to mutate",
      "PASS specs and inventory",
      "     1 criteria, 4 inventory items",
      "ALL GATES PASS",
    ]);
  });

  it("fails on a failing command and still reports the rest", async () => {
    const { fx, lines } = fake({}, { "npx tsc": { code: 2 }, "/t/crapper": { code: 2 } });
    expect(await runGates(fx, FULL)).toBe(1);
    expect(lines.filter((l) => /^(PASS|FAIL)/.test(l))).toEqual([
      "FAIL typecheck",
      "PASS tests",
      "FAIL crapper (CRAP < 10)",
      "PASS dryer src gates (similarity < 0.8)",
      "PASS dryer public (similarity < 0.8)",
      "PASS mutator",
      "PASS specs and inventory",
    ]);
    expect(lines.at(-1)).toBe("GATES FAILED: typecheck, crapper (CRAP < 10)");
  });

  it("fails dryer when it lists duplicate candidates, though dryer itself exits 0", async () => {
    const { fx, lines } = fake({ ".metrics/dry.edn": "{:candidates [{:score 0.9}]}" });
    expect(await runGates(fx, FULL)).toBe(1);
    expect(lines).toContain("FAIL dryer src gates (similarity < 0.8)");
    expect(lines).toContain("     see .metrics/dry.edn");
  });

  it("mutates only the changed sources and accepts survivors written down as equivalent", async () => {
    const porcelain = " M src/a.ts\n?? test/a.test.ts\n";
    const { fx, calls, lines } = fake(
      { ".metrics/mutate/a.edn": EDN, "gates/equivalent-mutants.txt": "src/a.ts defn/f ?? -> || # number, 0 means none" },
      { "git status": { code: 0, output: porcelain }, "/t/mutator": { code: 3 } },
    );
    expect(await runGates(fx, FULL)).toBe(0);
    expect(calls).toContain("/t/mutator/mutator --use-existing-coverage src/a.ts");
    expect(lines).toContain("PASS mutator");
  });

  it("fails on a survivor nobody explained, and on a mutator that could not run", async () => {
    const changed = { "git status": { code: 0, output: " M src/a.ts\n" } };
    const survived = fake({ ".metrics/mutate/a.edn": EDN }, { ...changed, "/t/mutator": { code: 3 } });
    expect(await runGates(survived.fx, FULL)).toBe(1);
    expect(survived.lines).toContain("     survived: src/a.ts defn/f ?? -> ||");
    const broken = fake({}, { ...changed, "/t/mutator": { code: 2 } });
    expect(await runGates(broken.fx, FULL)).toBe(1);
    expect(broken.lines).toContain("FAIL mutator");
    expect(broken.lines).toContain("     mutator exited 2");
  });

  it("does not mutate against failing tests", async () => {
    const { fx, calls, lines } = fake({}, { "npx vitest": { code: 1 } });
    expect(await runGates(fx, FULL)).toBe(1);
    expect(calls.some((c) => c.startsWith("git status") || c.startsWith("/t/mutator"))).toBe(false);
    expect(lines).toContain("     skipped: the tests failed");
  });

  it("skips the mutator in a quick run and says that is not a gate pass", async () => {
    const { fx, calls, lines } = fake();
    expect(await runGates(fx, { quick: true, record: false })).toBe(0);
    expect(calls.some((c) => c.startsWith("git status"))).toBe(false);
    expect(lines.at(-1)).toBe("QUICK RUN: mutator skipped, this is not a gate pass");
  });

  it("fails when something the app could do is gone, unless a spec retired it", async () => {
    const gone = fake({ "specs/inventory.txt": `${INVENTORY}route: GET /api/old\n` });
    expect(await runGates(gone.fx, FULL)).toBe(1);
    expect(gone.lines).toContain("FAIL specs and inventory");
    expect(gone.lines).toContain("     lost: route: GET /api/old");
    const retired = fake({
      "specs/inventory.txt": `${INVENTORY}route: GET /api/old\n`,
      "specs/publishing/spec.md": `${SPEC}## Retired\n- \`route: GET /api/old\` — replaced by /api/status (LOG 90)\n`,
    });
    expect(await runGates(retired.fx, FULL)).toBe(0);
  });

  it("fails on spec problems and names where they are", async () => {
    const { fx, lines } = fake({ "specs/publishing/spec.md": "## Criteria\n- **PUB-01** x [verify: eval]\n" });
    expect(await runGates(fx, FULL)).toBe(1);
    expect(lines).toContain("     specs/publishing/spec.md:2 PUB-01 has no eval suite under it");
  });

  it("knows the eval suites by their file names", async () => {
    const spec = "## Criteria\n- **PUB-01** x [verify: eval]\n  - eval: hook-choice\n";
    const { fx } = fake({ "specs/publishing/spec.md": spec, "evals/suites/hook-choice.ts": "export {}" });
    expect(await runGates(fx, FULL)).toBe(0);
  });

  it("asks for a baseline when there is none", async () => {
    const { fx, lines } = fake({ "specs/inventory.txt": null });
    expect(await runGates(fx, FULL)).toBe(1);
    expect(lines).toContain("     no specs/inventory.txt: record one with npm run gates -- --record");
  });

  it("notes what is new, and records it only when asked and nothing was lost", async () => {
    const more = fake({}, {});
    more.fx.routes = () => ["route: GET /api/status", "route: POST /api/new"];
    expect(await runGates(more.fx, FULL)).toBe(0);
    expect(more.lines).toContain("     new since the baseline: route: POST /api/new (record with --record)");
    expect(more.written).toEqual({});
    expect(await runGates(more.fx, { quick: false, record: true })).toBe(0);
    expect(more.written["specs/inventory.txt"]).toContain("route: POST /api/new\n");
    expect(more.lines).toContain("     recorded specs/inventory.txt");

    const gone = fake({ "specs/inventory.txt": `${INVENTORY}route: GET /api/old\n` });
    expect(await runGates(gone.fx, { quick: false, record: true })).toBe(1);
    expect(gone.written).toEqual({});
  });
});

describe("parseOptions", () => {
  it("reads --quick and --record, and refuses anything else", () => {
    expect(parseOptions([])).toEqual({ quick: false, record: false });
    expect(parseOptions(["--record", "--quick"])).toEqual({ quick: true, record: true });
    expect(() => parseOptions(["--fast"])).toThrow("Unknown option --fast (use --quick or --record)");
  });
});
