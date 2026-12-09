import { describe, expect, it } from "vitest";
import { changedSources, parseAllowed, survivorsOf, unexplained } from "../gates/mutants.ts";

const EDN = String.raw`{:version 1 :source "src/a.ts" :namespace "a" :outcomes {"[\"src/a.ts\",\"a\",\"defn/f\",10,12,\"??\",\"||\"]" :survived "[\"src/a.ts\",\"a\",\"defn/f\",20,21,\"!\",\"\"]" :killed "[\"src/a.ts\",\"a\",\"defn-/g\",30,32,\"<=\",\"<\"]" :survived "[\"src/a.ts\",\"a\",\"defn/f\",40,42,\"??\",\"||\"]" :survived "[\"src/a.ts\",\"a\",\"defn/h\",50,54,\"\\\"x\\\"\",\"\"]" :survived}}`;

describe("survivorsOf", () => {
  it("reads the mutants that survived, without their positions, which move with every edit", () => {
    expect(survivorsOf(EDN)).toEqual([
      "src/a.ts defn/f ?? -> ||",
      "src/a.ts defn-/g <= -> <",
      "src/a.ts defn/f ?? -> ||",
      'src/a.ts defn/h "x" -> ',
    ]);
  });

  it("finds none in a snapshot where everything was killed", () => {
    expect(survivorsOf(String.raw`{:outcomes {"[\"src/a.ts\",\"a\",\"defn/f\",1,2,\"!\",\"\"]" :killed}}`)).toEqual([]);
  });
});

describe("parseAllowed", () => {
  it("reads one accepted survivor per line, without the reason after ' # ' and without blank or comment lines", () => {
    const text = "# equivalent mutants\n\nsrc/a.ts defn/f ?? -> || # 0 and missing mean the same\n  src/a.ts defn-/g <= -> <  \n";
    expect(parseAllowed(text)).toEqual(["src/a.ts defn/f ?? -> ||", "src/a.ts defn-/g <= -> <"]);
  });
});

describe("unexplained", () => {
  const survivors = ["src/a.ts defn/f ?? -> ||", "src/a.ts defn-/g <= -> <", "src/a.ts defn/f ?? -> ||"];

  it("lists survivors no accepted line explains, one line explaining one survivor", () => {
    expect(unexplained(survivors, ["src/a.ts defn/f ?? -> ||"])).toEqual(["src/a.ts defn-/g <= -> <", "src/a.ts defn/f ?? -> ||"]);
    expect(unexplained(survivors, ["src/a.ts defn/f ?? -> ||", "src/a.ts defn/f ?? -> ||", "src/a.ts defn-/g <= -> <"])).toEqual([]);
  });

  it("only looks at the files that changed", () => {
    expect(unexplained([...survivors, "src/b.ts defn/k ! -> "], survivors, ["src/a.ts"])).toEqual([]);
    expect(unexplained([...survivors, "src/b.ts defn/k ! -> "], survivors, ["src/b.ts"])).toEqual(["src/b.ts defn/k ! -> "]);
  });
});

describe("changedSources", () => {
  it("lists added, modified and renamed TypeScript sources the gates measure, not tests or deleted files", () => {
    const porcelain = [" M src/a.ts", "?? gates/new.ts", "A  src/b.ts", "R  src/old.ts -> src/c.ts", " D src/gone.ts", "?? test/x.test.ts", " M public/app.js", "?? specs/p/spec.md", "MM gates/run.ts", ""].join("\n");
    expect(changedSources(porcelain)).toEqual(["src/a.ts", "gates/new.ts", "src/b.ts", "src/c.ts", "gates/run.ts"]);
  });
});
