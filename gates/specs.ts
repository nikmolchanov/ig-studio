// Reads specs/*/spec.md and checks that every criterion names a proof that exists:
// a passing test, an eval suite, a contract someone has seen hold, or a note on how a person checks it.

export type Verify = "test" | "eval" | "contract" | "manual";
export type RefKind = "test" | "route" | "eval" | "contract" | "manual";
export type ContractStatus = "verified" | "broken" | "docs-only" | "mocked-only";

export interface Ref {
  kind: RefKind;
  value: string;
}

export interface Criterion {
  id: string;
  verify: Verify;
  where: string;
  refs: Ref[];
}

export interface Contract {
  id: string;
  status: ContractStatus;
  date: string | null;
  where: string;
}

export interface Problem {
  where: string;
  message: string;
}

export interface Spec {
  criteria: Criterion[];
  contracts: Contract[];
  retired: string[];
  problems: Problem[];
}

/** What exists now: passing tests and routes as inventory items, and eval suite names. */
export interface World {
  tests: readonly string[];
  routes: readonly string[];
  evalSuites: readonly string[];
}

const CRITERION = /^- \*\*([A-Z]{1,6}-\d{2,3})\*\* .+ \[verify: (test|eval|contract|manual)\]$/;
const REF = /^\s+- ([a-z]+): (.+)$/;
const REF_KINDS: readonly string[] = ["test", "route", "eval", "contract", "manual"];
const CONTRACT_ID = /^[A-Z]{1,6}-C\d+$/;
const STATUS = /^(?:(verified|broken) (\d{4}-\d{2}-\d{2})|(docs-only|mocked-only))$/;
const RETIRED = /^- `([^`]+)`\s+[—–-]+\s+\S/;

const BAD_CRITERION = "a criterion line must read `- **ABC-01** behaviour [verify: test|eval|contract|manual]`";
const BAD_STATUS = "contract status must be `verified <date>`, `broken <date>`, `docs-only` or `mocked-only`";

type Section = "criteria" | "contracts" | "retired" | "other";

const SECTIONS: Record<string, Section> = { Criteria: "criteria", "External contracts": "contracts", Retired: "retired" };

class SpecReader {
  readonly spec: Spec = { criteria: [], contracts: [], retired: [], problems: [] };
  private section: Section = "other";
  private current: Criterion | null = null;

  line(text: string, where: string): void {
    const heading = /^## (.+)$/.exec(text);
    if (heading) {
      this.section = SECTIONS[heading[1]!.trim()] ?? "other";
      return;
    }
    if (this.section === "criteria") this.criteriaLine(text, where);
    if (this.section === "contracts") this.contractLine(text, where);
    if (this.section === "retired") this.retiredLine(text, where);
  }

  private problem(where: string, message: string): void {
    this.spec.problems.push({ where, message });
  }

  private criteriaLine(text: string, where: string): void {
    if (text.startsWith("- **")) return this.criterion(text, where);
    const ref = REF.exec(text);
    if (ref) this.ref(ref[1]!, ref[2]!.trim(), where);
  }

  private criterion(text: string, where: string): void {
    const m = CRITERION.exec(text);
    this.current = m ? { id: m[1]!, verify: m[2] as Verify, where, refs: [] } : null;
    if (this.current) this.spec.criteria.push(this.current);
    else this.problem(where, BAD_CRITERION);
  }

  private ref(kind: string, value: string, where: string): void {
    if (!this.current) return this.problem(where, "a reference line with no criterion above it");
    if (!REF_KINDS.includes(kind)) return this.problem(where, `unknown reference kind '${kind}' (${REF_KINDS.join(", ")})`);
    this.current.refs.push({ kind: kind as RefKind, value });
  }

  private contractLine(text: string, where: string): void {
    const cells = text.startsWith("|") ? text.split("|").slice(1, -1).map((c) => c.trim()) : [];
    if (cells.length === 0 || cells[0] === "ID" || /^-+$/.test(cells[0]!)) return;
    if (!CONTRACT_ID.test(cells[0]!)) return this.problem(where, "contract id must look like ABC-C1");
    const s = STATUS.exec(cells[cells.length - 1]!);
    if (!s) return this.problem(where, BAD_STATUS);
    const status = (s[1] ?? s[3]) as ContractStatus;
    this.spec.contracts.push({ id: cells[0]!, status, date: s[2] ?? null, where });
  }

  private retiredLine(text: string, where: string): void {
    if (!text.startsWith("- ")) return;
    const m = RETIRED.exec(text);
    if (m) this.spec.retired.push(m[1]!);
    else this.problem(where, "a retired line must read - `item` — reason");
  }
}

export function parseSpec(file: string, text: string): Spec {
  const reader = new SpecReader();
  text.split("\n").forEach((line, i) => reader.line(line, `${file}:${i + 1}`));
  return reader.spec;
}

function mentions(title: string, id: string): boolean {
  return new RegExp(`(?<![A-Z0-9-])${id}(?![0-9])`).test(title);
}

/** Problems with the lines under a criterion: each must point at something that exists. */
function refProblems(c: Criterion, world: World, contracts: ReadonlyMap<string, Contract>): string[] {
  const exists: Record<RefKind, (value: string) => boolean> = {
    test: (v) => world.tests.includes(`test: test/${v}`),
    route: (v) => world.routes.includes(`route: ${v}`),
    eval: (v) => world.evalSuites.includes(v),
    contract: (v) => contracts.has(v),
    manual: () => true,
  };
  const missing: Record<RefKind, string> = { test: "passing test", route: "route", eval: "eval suite", contract: "contract", manual: "" };
  return c.refs
    .filter((r) => !exists[r.kind](r.value))
    .map((r) => `${c.id}: no ${missing[r.kind]} '${r.value}'${r.kind === "contract" ? " in any spec" : ""}`);
}

function valuesOf(c: Criterion, kind: RefKind): string[] {
  return c.refs.filter((r) => r.kind === kind).map((r) => r.value);
}

/** Problems with the proof the criterion's kind of verification asks for. */
function proofProblems(c: Criterion, world: World, contracts: ReadonlyMap<string, Contract>): string[] {
  switch (c.verify) {
    case "test":
      return valuesOf(c, "test").length > 0 || world.tests.some((t) => mentions(t, c.id))
        ? []
        : [`${c.id} has no test: name one under it or put ${c.id} in a test title`];
    case "eval":
      return valuesOf(c, "eval").length > 0 ? [] : [`${c.id} has no eval suite under it`];
    case "manual":
      return valuesOf(c, "manual").length > 0 ? [] : [`${c.id} does not say how it is checked by hand`];
    case "contract":
      return contractProblems(c, contracts);
  }
}

function contractProblems(c: Criterion, contracts: ReadonlyMap<string, Contract>): string[] {
  const ids = valuesOf(c, "contract");
  if (ids.length === 0) return [`${c.id} has no contract under it`];
  return ids
    .map((id) => contracts.get(id))
    .filter((k): k is Contract => k !== undefined && k.status !== "verified")
    .map((k) => `${c.id} rests on contract ${k.id}, which is ${k.status}${k.date ? ` ${k.date}` : ""}`);
}

function firstSeen<T extends { id: string; where: string }>(items: readonly T[]): Map<string, T> {
  const seen = new Map<string, T>();
  for (const item of items) if (!seen.has(item.id)) seen.set(item.id, item);
  return seen;
}

function duplicate(item: { id: string; where: string }, seen: ReadonlyMap<string, { where: string }>): Problem[] {
  const first = seen.get(item.id)!;
  return first.where === item.where ? [] : [{ where: item.where, message: `${item.id} is also defined at ${first.where}` }];
}

export function checkSpecs(specs: readonly Spec[], world: World): Problem[] {
  const criteria = firstSeen(specs.flatMap((s) => s.criteria));
  const contracts = firstSeen(specs.flatMap((s) => s.contracts));
  return specs.flatMap((spec) => [
    ...spec.problems,
    ...spec.criteria.flatMap((c) => [
      ...duplicate(c, criteria),
      ...[...refProblems(c, world, contracts), ...proofProblems(c, world, contracts)].map((message) => ({ where: c.where, message })),
    ]),
    ...spec.contracts.flatMap((k) => duplicate(k, contracts)),
  ]);
}
