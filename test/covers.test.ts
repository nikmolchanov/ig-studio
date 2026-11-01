import { describe, expect, it } from "vitest";
import { coverTimes } from "../src/domain/covers.ts";

describe("coverTimes", () => {
  it("spreads the frames from the first to half a second before the end", () => {
    expect(coverTimes(16, 9)).toEqual([0, 1.9, 3.9, 5.8, 7.8, 9.7, 11.6, 13.6, 15.5]);
    expect(coverTimes(20.5, 3)).toEqual([0, 10, 20]);
  });
  it("gives one frame for a reel too short to spread, or when one is asked", () => {
    expect(coverTimes(0.4, 9)).toEqual([0]);
    expect(coverTimes(10, 1)).toEqual([0]);
  });
});
