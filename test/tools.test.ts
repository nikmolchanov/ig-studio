import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOSSLESSCUT_APP } from "../src/media/losslesscut.ts";
import { mediaTools } from "../src/media/tools.ts";

/** A LosslessCut.app holding only the programs named. */
function losslessCut(...programs: string[]): { app: string; inside: (name: string) => string } {
  const app = join(mkdtempSync(join(tmpdir(), "ig-tools-")), "LosslessCut.app");
  const inside = (name: string) => join(app, "Contents/Resources", name);
  mkdirSync(inside(""), { recursive: true });
  for (const name of programs) writeFileSync(inside(name), "");
  return { app, inside };
}

const programs = (app: string | null) => {
  const { ffmpeg, ffprobe } = mediaTools("/data", { losslessCut: app });
  return { ffmpeg, ffprobe };
};

describe("mediaTools", () => {
  it("MON-08 takes ffmpeg and ffprobe from LosslessCut when both are inside it", () => {
    const { app, inside } = losslessCut("ffmpeg", "ffprobe");
    expect(programs(app)).toEqual({ ffmpeg: inside("ffmpeg"), ffprobe: inside("ffprobe") });
  });

  it("MON-08 takes both from PATH without LosslessCut, or when it lacks one of them", () => {
    const fromPath = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
    expect(programs(null)).toEqual(fromPath);
    expect(programs(losslessCut("ffmpeg").app)).toEqual(fromPath);
    expect(programs(losslessCut("ffprobe").app)).toEqual(fromPath);
  });

  it("MON-08 looks for LosslessCut in /Applications by itself", () => {
    // Holds with and without LosslessCut on the machine that runs the tests.
    const installed = existsSync(LOSSLESSCUT_APP) ? LOSSLESSCUT_APP : null;
    expect(mediaTools("/data")).toEqual(mediaTools("/data", { losslessCut: installed }));
  });

  it("keeps the tools it is given", () => {
    expect(mediaTools("/data", { losslessCut: losslessCut("ffmpeg", "ffprobe").app, ffmpeg: "/mine/ffmpeg" }).ffmpeg).toBe("/mine/ffmpeg");
  });
});
