import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Media, parseProbe, type MediaTools } from "../src/media/media.ts";
import type { Exec } from "../src/media/exec.ts";

function fakeExec(answers: Record<string, string> = {}) {
  const calls: [string, string[]][] = [];
  const exec: Exec = async (bin, args) => {
    calls.push([bin, args]);
    // The text tool and swiftc leave files behind, as the real ones do.
    if (bin.endsWith("swiftc")) writeFileSync(args[args.indexOf("-o") + 1]!, "bin");
    return { stdout: answers[bin] ?? "", stderr: "" };
  };
  return { exec, calls };
}

function tools(dir: string, over: Partial<MediaTools> = {}): MediaTools {
  return {
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
    swiftc: "/usr/bin/swiftc",
    textSource: "tools/render-text.swift",
    textBinary: join(dir, "tools", "render-text"),
    whisperPython: "/venv/python",
    whisperModel: "/models/base.bin",
    transcribeScript: "scripts/transcribe.py",
    rhythmPython: "/librosa/python",
    rhythmScript: "scripts/rhythm.py",
    shotsPython: "/opencv/python",
    shotsScript: "scripts/shots.py",
    losslessCut: null,
    ...over,
  };
}

const PROBE = JSON.stringify({
  streams: [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }],
  format: { duration: "21.5" },
});

describe("parseProbe", () => {
  it("reads size, length and whether there is sound", () => {
    expect(parseProbe(PROBE)).toEqual({ duration: 21.5, width: 1080, height: 1920, hasAudio: true });
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: "video", width: 3840, height: 2160 }], format: { duration: "9" } }))).toEqual({ duration: 9, width: 3840, height: 2160, hasAudio: false });
  });
  it("rejects a file without video", () => {
    expect(() => parseProbe(JSON.stringify({ streams: [{ codec_type: "audio" }], format: { duration: "3" } }))).toThrow("нет видео");
  });
});

describe("Media", () => {
  const dir = mkdtempSync(join(tmpdir(), "ig-media-"));

  it("probes with ffprobe", async () => {
    const { exec, calls } = fakeExec({ ffprobe: PROBE });
    expect(await new Media(tools(dir), exec, fetch).probe("in.mp4")).toMatchObject({ duration: 21.5 });
    expect(calls).toEqual([["ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", "in.mp4"]]]);
  });

  it("takes one small frame per moment", async () => {
    const { exec, calls } = fakeExec();
    const frames = await new Media(tools(dir), exec, fetch).frames("in.mp4", [0, 1.5], dir);
    expect(frames).toEqual([{ file: "f00.jpg", at: 0 }, { file: "f01.jpg", at: 1.5 }]);
    expect(calls[1]).toEqual(["ffmpeg", ["-y", "-ss", "1.5", "-i", "in.mp4", "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", join(dir, "f01.jpg")]]);
  });

  it("transcribes through a 16 kHz WAV, and reports no speech tool as null", async () => {
    const logs = "[2026-10-31 22:03:14,233] {model.py:221} INFO - Initializing the model ...\n[2026-10-31 22:03:14,853] {model.py:130} INFO - Transcribing ...\n";
    const { exec, calls } = fakeExec({ "/venv/python": `${logs}[{"start": 0, "end": 1.2, "text": " Привет"}]\n` });
    expect(await new Media(tools(dir), exec, fetch).transcribe("in.mp4", dir)).toEqual([{ start: 0, end: 1.2, text: " Привет" }]);
    expect(calls).toEqual([
      ["ffmpeg", ["-y", "-i", "in.mp4", "-vn", "-ar", "16000", "-ac", "1", join(dir, "speech.wav")]],
      ["/venv/python", ["-I", "scripts/transcribe.py", "/models/base.bin", join(dir, "speech.wav")]],
    ]);
    const none = new Media(tools(dir, { whisperPython: null }), fakeExec().exec, fetch);
    expect(none.canTranscribe).toBe(false);
    expect(await none.transcribe("in.mp4", dir)).toBeNull();
    expect(new Media(tools(dir, { whisperModel: null }), fakeExec().exec, fetch).canTranscribe).toBe(false);
  });

  it("measures a track's rhythm with librosa through a WAV, and reports no librosa as null", async () => {
    const answer = { duration: 20, tempo: 117.5, beats: [1.02, 1.53], energy: [0.5, 1], step: 0.1 };
    const { exec, calls } = fakeExec({ "/librosa/python": `UserWarning: PySoundFile failed\nTrying audioread\n${JSON.stringify(answer)}\n` });
    const media = new Media(tools(dir), exec, fetch);
    expect(media.canMeasureRhythm).toBe(true);
    expect(await media.rhythm("track.mp3", dir)).toEqual(answer);
    expect(calls).toEqual([
      ["ffmpeg", ["-y", "-i", "track.mp3", "-vn", "-ac", "1", "-ar", "22050", join(dir, "track.wav")]],
      ["/librosa/python", ["-I", "scripts/rhythm.py", join(dir, "track.wav")]],
    ]);
    const none = new Media(tools(dir, { rhythmPython: null }), fakeExec().exec, fetch);
    expect(none.canMeasureRhythm).toBe(false);
    expect(await none.rhythm("track.mp3", dir)).toBeNull();
  });

  it("lists the keyframes from the packets, without decoding", async () => {
    const { exec, calls } = fakeExec({ ffprobe: "0.000000,K__\n0.033367,___\n1.001000,K__\n" });
    expect(await new Media(tools(dir), exec, fetch).keyframes("in.mp4")).toEqual([0, 1.001]);
    expect(calls).toEqual([["ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", "in.mp4"]]]);
  });

  it("measures long footage on its keyframes only, decoded by the graphics chip", async () => {
    const { exec, calls } = fakeExec({ ffmpeg: "frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=69.4\nlavfi.signalstats.SATAVG=11.2\nlavfi.signalstats.YDIF=0\n" });
    expect(await new Media(tools(dir), exec, fetch).footageSignals("in.mp4")).toEqual([{ t: 0, motion: 0, saturation: 11.2, brightness: 69.4, cut: false }]);
    expect(calls[0]![1].slice(0, 9)).toEqual(["-hide_banner", "-loglevel", "error", "-nostdin", "-hwaccel", "videotoolbox", "-skip_frame", "nokey", "-i"]);
    expect(calls[0]![1]).toContain("scale=320:-2,signalstats,scdet=threshold=5,metadata=mode=print:file=-");
  });

  it("compiles the text tool once, then renders text images with it", async () => {
    const own = mkdtempSync(join(tmpdir(), "ig-text-"));
    const { exec, calls } = fakeExec();
    const media = new Media(tools(own, { textBinary: join(own, "data", "tools", "render-text") }), exec, fetch);
    await media.textImage("Привет", "title", join(own, "t0.png"), 1080);
    await media.textImage("Пока", "caption", join(own, "t1.png"), 720);
    expect(calls).toEqual([
      ["/usr/bin/swiftc", ["-O", "tools/render-text.swift", "-o", join(own, "data", "tools", "render-text")]],
      [join(own, "data", "tools", "render-text"), [join(own, "t0.png"), "1080", "78", "title", "Привет"]],
      // The image is as wide as the video, with the font scaled to match.
      [join(own, "data", "tools", "render-text"), [join(own, "t1.png"), "720", "39", "caption", "Пока"]],
    ]);
    expect(existsSync(join(own, "data", "tools", "render-text"))).toBe(true);
  });

  it("rebuilds the text tool when its source changed after the last build", async () => {
    const own = mkdtempSync(join(tmpdir(), "ig-text-"));
    const [source, binary] = [join(own, "render-text.swift"), join(own, "render-text")];
    writeFileSync(source, "// v2");
    writeFileSync(binary, "bin");
    const at = (file: string, time: number) => utimesSync(file, time, time);
    at(source, 2000);
    at(binary, 1000);
    const { exec, calls } = fakeExec();
    const media = new Media(tools(own, { textSource: source, textBinary: binary }), exec, fetch);
    await media.textImage("Привет", "title", join(own, "t.png"), 1080);
    expect(calls.map(([bin]) => bin)).toEqual(["/usr/bin/swiftc", binary]);
    // A build as new as its source is used as it is.
    calls.length = 0;
    at(source, 3000);
    at(binary, 3000);
    await media.textImage("Пока", "title", join(own, "t.png"), 1080);
    expect(calls.map(([bin]) => bin)).toEqual([binary]);
  });

  it("measures motion, colour and cuts in one ffmpeg pass", async () => {
    const log = "frame:0 pts:0 pts_time:0\nlavfi.signalstats.YAVG=60\nlavfi.signalstats.SATAVG=9\nlavfi.signalstats.YDIF=0.5\nlavfi.scd.time=0\n";
    const { exec, calls } = fakeExec({ ffmpeg: log });
    expect(await new Media(tools(dir), exec, fetch).signals("in.mp4")).toEqual([{ t: 0, motion: 0.5, saturation: 9, brightness: 60, cut: true }]);
    expect(calls).toEqual([["ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", "in.mp4", "-vf", "scale=320:-2,signalstats,scdet=threshold=5,metadata=mode=print:file=-", "-an", "-f", "null", "-"]]]);
  });

  it("renders with ffmpeg", async () => {
    const { exec, calls } = fakeExec();
    await new Media(tools(dir), exec, fetch).render(["-y", "-i", "a", "b"]);
    expect(calls).toEqual([["ffmpeg", ["-y", "-i", "a", "b"]]]);
  });

  it("downloads a file, and says so when the server refuses", async () => {
    const ok = (async () => new Response("video-bytes")) as typeof fetch;
    const file = join(dir, "dl.mp4");
    await new Media(tools(dir), fakeExec().exec, ok).download("https://cdn/x.mp4", file);
    expect(readFileSync(file, "utf8")).toBe("video-bytes");
    const gone = (async () => new Response("", { status: 403 })) as typeof fetch;
    await expect(new Media(tools(dir), fakeExec().exec, gone).download("https://cdn/x.mp4", file)).rejects.toThrow("HTTP 403");
  });
});
