// Mutants that survive in the files a change touched, less the ones written down as equivalent
// (the mutant behaves exactly like the original, so no test can tell them apart).

/** A survivor as `file function original -> mutant`; positions are left out because every edit moves them. */
export function survivorsOf(edn: string): string[] {
  return [...edn.matchAll(/"((?:[^"\\]|\\.)*)" :survived/g)].map((m) => {
    const [file, , fn, , , from, to] = JSON.parse(m[1]!.replace(/\\(.)/g, "$1")) as [string, string, string, number, number, string, string];
    return `${file} ${fn} ${from} -> ${to}`;
  });
}

/** gates/equivalent-mutants.txt: one accepted survivor per line, its reason after " # ". */
export function parseAllowed(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.split(" # ")[0]!.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Survivors no accepted line explains; one line explains one survivor. Only `files` count when given. */
export function unexplained(survivors: readonly string[], allowed: readonly string[], files?: readonly string[]): string[] {
  const left = [...allowed];
  return survivors
    .filter((s) => !files || files.includes(s.split(" ")[0]!))
    .filter((s) => {
      const i = left.indexOf(s);
      if (i >= 0) left.splice(i, 1);
      return i < 0;
    });
}

/** Added, modified or renamed TypeScript sources under src/ and gates/, from `git status --porcelain -uall`. */
export function changedSources(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter((line) => line.length > 3 && !line.slice(0, 2).includes("D"))
    .map((line) => line.slice(3).split(" -> ").pop()!)
    .filter((path) => /^(src|gates)\/.*\.ts$/.test(path));
}
