import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Exec } from "../src/media/exec.ts";
import { Media, parseDisplaySize, type MediaTools } from "../src/media/media.ts";

const dir = mkdtempSync(join(tmpdir(), "ig-media-montage-"));

function media(answers: Record<string, string>, over: Partial<MediaTools> = {}) {
  const calls: [string, string[]][] = [];
  const exec: Exec = async (bin, args) => {
    calls.push([bin, args]);
    return { stdout: answers[bin] ?? "", stderr: "" };
  };
  const tools: MediaTools = {
    ffmpeg: "ffmpeg", ffprobe: "ffprobe", swiftc: "swiftc", textSource: "t.swift", textBinary: join(dir, "t"),
    whisperPython: null, whisperModel: null, transcribeScript: "tr.py", rhythmPython: null, rhythmScript: "r.py",
    shotsPython: "/opencv/python", shotsScript: "scripts/shots.py", losslessCut: null, ...over,
  };
  return { media: new Media(tools, exec, fetch), calls };
}

const stream = (extra: object) => JSON.stringify({ streams: [{ codec_type: "audio" }, { codec_type: "video", width: 3840, height: 2160, ...extra }] });

describe("parseDisplaySize", () => {
  it("MON-04 turns a clip stored on its side, by its rotation side data or its rotate tag", () => {
    expect(parseDisplaySize(stream({}))).toEqual({ width: 3840, height: 2160 });
    expect(parseDisplaySize(stream({ side_data_list: [{ side_data_type: "Display Matrix", rotation: 90 }] }))).toEqual({ width: 2160, height: 3840 });
    expect(parseDisplaySize(stream({ side_data_list: [{}, { rotation: -90 }] }))).toEqual({ width: 2160, height: 3840 });
    expect(parseDisplaySize(stream({ tags: { rotate: "270" } }))).toEqual({ width: 2160, height: 3840 });
    expect(parseDisplaySize(stream({ side_data_list: [{ rotation: 180 }] }))).toEqual({ width: 3840, height: 2160 });
    expect(parseDisplaySize(stream({ side_data_list: [{}], tags: { rotate: "90" } }))).toEqual({ width: 2160, height: 3840 });
    expect(() => parseDisplaySize(JSON.stringify({ streams: [{ codec_type: "audio" }] }))).toThrow("нет видео");
  });
});

describe("Media for montage", () => {
  it("MON-05 asks ffmpeg for its encoders once", async () => {
    const { media: m, calls } = media({ ffmpeg: " V....D h264_videotoolbox  VT\n V..... libx264  x264\n" });
    expect(await m.encoders()).toEqual(new Set(["h264_videotoolbox", "libx264"]));
    await m.encoders();
    expect(calls).toEqual([["ffmpeg", ["-hide_banner", "-encoders"]]]);
  });

  it("reads the display size and counts frames without decoding", async () => {
    const { media: m, calls } = media({ ffprobe: stream({ side_data_list: [{ rotation: 90 }] }) });
    expect(await m.displaySize("a.mp4")).toEqual({ width: 2160, height: 3840 });
    expect(calls[0]).toEqual(["ffprobe", ["-v", "error", "-select_streams", "v:0", "-print_format", "json", "-show_streams", "a.mp4"]]);
    const counted = media({ ffprobe: "1274\n" });
    expect(await counted.media.frameCount("r.mp4")).toBe(1274);
    expect(counted.calls[0]![1]).toEqual(["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", "r.mp4"]);
  });

  it("MON-06 measures steadiness on a small copy made on the graphics chip, and reads the script's last line", async () => {
    const { media: m, calls } = media({ "/opencv/python": 'loading\nready\n[{"t":0,"rotation":0.2,"motion":0.4,"cut":false}]\n' });
    expect(m.canMeasureShots).toBe(true);
    expect(await m.shots("clip.mp4", dir)).toEqual([{ t: 0, rotation: 0.2, motion: 0.4, cut: false }]);
    expect(calls[0]).toEqual(["ffmpeg", ["-y", "-hwaccel", "videotoolbox", "-i", "clip.mp4", "-vf", "scale=320:-2,fps=25", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", join(dir, "shots.mp4")]]);
    expect(calls[1]).toEqual(["/opencv/python", ["-I", "scripts/shots.py", join(dir, "shots.mp4")]]);
  });

  it("MON-06 measures nothing when OpenCV is not installed", async () => {
    const { media: m, calls } = media({}, { shotsPython: null });
    expect(m.canMeasureShots).toBe(false);
    expect(await m.shots("clip.mp4", dir)).toBeNull();
    expect(calls).toEqual([]);
  });
});
