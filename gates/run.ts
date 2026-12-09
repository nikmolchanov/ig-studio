// `npm run gates`: the ub-mode gates (typecheck, tests, crapper, dryer, mutator) plus the spec gates
// (every criterion has its proof, nothing the app could do is gone), run in one pass with one verdict.
import { added, formatInventory, lost, parseInventory, testItems, uiItems, type VitestReport } from "./inventory.ts";
import { changedSources, parseAllowed, survivorsOf, unexplained } from "./mutants.ts";
import { checkSpecs, parseSpec, type Spec } from "./specs.ts";

export interface Effects {
  root: string;
  /** Where crapper, dryer and mutator are checked out, each with its launcher inside. */
  tools: string;
  run(cmd: string, args: string[]): Promise<{ code: number; output: string }>;
  /** A file under the root, or null when there is none. */
  read(path: string): string | null;
  write(path: string, text: string): void;
  /** Names directly under a directory of the root; empty when there is none. */
  list(dir: string): string[];
  /** The app's routes as inventory items. */
  routes(): string[];
  log(line: string): void;
}

export interface Options {
  quick: boolean;
  record: boolean;
}

interface Verdict {
  name: string;
  ok: boolean;
  notes: string[];
}

const REPORT = "target/gates/vitest.json";
const INVENTORY = "specs/inventory.txt";

export function parseOptions(argv: readonly string[]): Options {
  for (const a of argv) if (a !== "--quick" && a !== "--record") throw new Error(`Unknown option ${a} (use --quick or --record)`);
  return { quick: argv.includes("--quick"), record: argv.includes("--record") };
}

async function command(fx: Effects, name: string, cmd: string, args: string[]): Promise<Verdict> {
  return { name, ok: (await fx.run(cmd, args)).code === 0, notes: [] };
}

/** dryer always exits 0; its candidates are in the report it writes. */
async function dryer(fx: Effects, dirs: string[]): Promise<Verdict> {
  await fx.run(`${fx.tools}/dryer/dryer`, ["--threshold", "0.8", ...dirs]);
  const ok = /:candidates \[\s*\]/.test(fx.read(".metrics/dry.edn") ?? "");
  return { name: `dryer ${dirs.join(" ")} (similarity < 0.8)`, ok, notes: ok ? [] : ["see .metrics/dry.edn"] };
}

function survivorsIn(fx: Effects, files: string[]): string[] {
  const all = fx.list(".metrics/mutate").flatMap((f) => survivorsOf(fx.read(`.metrics/mutate/${f}`) ?? ""));
  return unexplained(all, parseAllowed(fx.read("gates/equivalent-mutants.txt") ?? ""), files);
}

async function mutator(fx: Effects): Promise<Verdict> {
  const files = changedSources((await fx.run("git", ["status", "--porcelain", "-uall"])).output);
  if (files.length === 0) return { name: "mutator", ok: true, notes: ["no changed sources to mutate"] };
  const { code } = await fx.run(`${fx.tools}/mutator/mutator`, ["--use-existing-coverage", ...files]);
  if (code !== 0 && code !== 3) return { name: "mutator", ok: false, notes: [`mutator exited ${code}`] };
  const left = code === 3 ? survivorsIn(fx, files) : [];
  return { name: "mutator", ok: left.length === 0, notes: left.map((s) => `survived: ${s}`) };
}

function readSpecs(fx: Effects): Spec[] {
  return fx.list("specs").flatMap((name) => {
    const path = `specs/${name}/spec.md`;
    const text = fx.read(path);
    return text === null ? [] : [parseSpec(path, text)];
  });
}

function inventoryNotes(fx: Effects, opts: Options, current: string[], specs: Spec[]): { ok: boolean; notes: string[] } {
  const text = fx.read(INVENTORY);
  if (text === null && !opts.record) return { ok: false, notes: [`no ${INVENTORY}: record one with npm run gates -- --record`] };
  const baseline = parseInventory(text ?? "");
  const gone = lost(baseline, current, new Set(specs.flatMap((s) => s.retired)));
  if (gone.length > 0) return { ok: false, notes: gone.map((item) => `lost: ${item}`) };
  if (opts.record) {
    fx.write(INVENTORY, formatInventory(current));
    return { ok: true, notes: [`recorded ${INVENTORY}`] };
  }
  return { ok: true, notes: added(baseline, current).map((item) => `new since the baseline: ${item} (record with --record)`) };
}

function specGate(fx: Effects, opts: Options): Verdict {
  const name = "specs and inventory";
  const report = fx.read(REPORT);
  if (report === null) return { name, ok: false, notes: [`no test report at ${REPORT}`] };
  const tests = testItems(JSON.parse(report) as VitestReport, fx.root).passed;
  const routes = fx.routes();
  const current = [...routes, ...uiItems(fx.read("public/app.js") ?? ""), ...tests];
  const specs = readSpecs(fx);
  const evalSuites = fx.list("evals/suites").map((f) => f.replace(/\.[^.]+$/, ""));
  const problems = checkSpecs(specs, { tests, routes, evalSuites }).map((p) => `${p.where} ${p.message}`);
  const inventory = inventoryNotes(fx, opts, current, specs);
  const ok = problems.length === 0 && inventory.ok;
  const summary = ok ? [`${specs.reduce((n, s) => n + s.criteria.length, 0)} criteria, ${current.length} inventory items`] : [];
  return { name, ok, notes: [...problems, ...inventory.notes, ...summary] };
}

function report(fx: Effects, v: Verdict): Verdict {
  fx.log(`${v.ok ? "PASS" : "FAIL"} ${v.name}`);
  for (const note of v.notes) fx.log(`     ${note}`);
  return v;
}

async function mutatorStep(fx: Effects, opts: Options, testsOk: boolean): Promise<Verdict[]> {
  if (opts.quick) return [];
  if (!testsOk) return [report(fx, { name: "mutator", ok: false, notes: ["skipped: the tests failed"] })];
  return [report(fx, await mutator(fx))];
}

export async function runGates(fx: Effects, opts: Options): Promise<number> {
  const tool = (name: string) => `${fx.tools}/${name}/${name}`;
  const verdicts = [
    report(fx, await command(fx, "typecheck", "npx", ["tsc", "--noEmit"])),
    report(fx, await command(fx, "tests", "npx", ["vitest", "run", "--coverage", "--reporter=dot", "--reporter=json", `--outputFile.json=${REPORT}`])),
    report(fx, await command(fx, "crapper (CRAP < 10)", tool("crapper"), ["--use-existing-coverage", "--threshold", "10", "src", "gates"])),
    report(fx, await dryer(fx, ["src", "gates"])),
    report(fx, await dryer(fx, ["public"])),
  ];
  verdicts.push(...(await mutatorStep(fx, opts, verdicts[1]!.ok)), report(fx, specGate(fx, opts)));
  const failed = verdicts.filter((v) => !v.ok).map((v) => v.name);
  if (failed.length > 0) fx.log(`GATES FAILED: ${failed.join(", ")}`);
  else fx.log(opts.quick ? "QUICK RUN: mutator skipped, this is not a gate pass" : "ALL GATES PASS");
  return failed.length > 0 ? 1 : 0;
}
