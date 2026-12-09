// What the app can do, as a flat list of items: HTTP routes, front-end pages and views, and passing tests.
// The committed list (specs/inventory.txt) is the baseline: a change may add to it, never silently take away.
import { relative } from "node:path";

export interface VitestReport {
  testResults: { name: string; assertionResults: { ancestorTitles: string[]; title: string; status: string }[] }[];
}

/** Express keeps routes and middleware in one stack; only routes have `route`. */
interface Layer {
  route?: { path: string; methods: Partial<Record<string, boolean>> };
}

export function testItems(report: VitestReport, root: string): { passed: string[]; notPassed: string[] } {
  const passed: string[] = [];
  const notPassed: string[] = [];
  for (const file of report.testResults) {
    for (const t of file.assertionResults) {
      const item = `test: ${[relative(root, file.name), ...t.ancestorTitles, t.title].join(" › ")}`;
      (t.status === "passed" ? passed : notPassed).push(item);
    }
  }
  return { passed, notPassed };
}

export function routeItems(stack: readonly Layer[]): string[] {
  return stack.flatMap((layer) =>
    layer.route ? Object.keys(layer.route.methods).map((m) => `route: ${m.toUpperCase()} ${layer.route!.path}`) : [],
  );
}

function objectKeys(js: string, name: string): string[] {
  const body = new RegExp(`const ${name} = \\{([^}]*)\\}`).exec(js)?.[1];
  if (body === undefined) throw new Error(`public/app.js no longer declares ${name}`);
  return [...body.matchAll(/(?:"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/g)].map((m) => m[1] ?? m[2]!);
}

export function uiItems(appJs: string): string[] {
  return [...objectKeys(appJs, "PAGES").map((k) => `page: ${k}`), ...objectKeys(appJs, "ANALYTICS_VIEWS").map((k) => `view: ${k}`)];
}

export function lost(baseline: readonly string[], current: readonly string[], retired: ReadonlySet<string>): string[] {
  const now = new Set(current);
  return baseline.filter((item) => !now.has(item) && !retired.has(item));
}

export function added(baseline: readonly string[], current: readonly string[]): string[] {
  const before = new Set(baseline);
  return current.filter((item) => !before.has(item));
}

const HEADER = "# What the app can do. Written by `npm run gates -- --record`; a line may only go through a spec's Retired section.";

export function formatInventory(items: readonly string[]): string {
  return [HEADER, ...[...new Set(items)].sort()].join("\n") + "\n";
}

export function parseInventory(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}
