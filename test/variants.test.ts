import { describe, expect, it } from "vitest";
import {
  captionEvents,
  hookWindow,
  pickCandidates,
  renderPlan,
  subtitlePlan,
  suggestKinds,
  titleEvent,
  type Candidate,
  type MediaInfo,
} from "../src/domain/variants.ts";

const NOW = new Date("2026-10-31T12:00:00Z");
const tall: MediaInfo = { duration: 20, width: 1080, height: 1920, hasAudio: true };
const wide: MediaInfo = { duration: 12, width: 3840, height: 2160, hasAudio: false };

describe("suggestKinds", () => {
  const normal = { skipRate: 0.78, views: 300 };
  it("suggests a new opening when viewers skip more than usual", () => {
    expect(suggestKinds({ skipRate: 0.86, avgWatchMs: 7000, views: 200 }, normal, false).map((s) => s.kind)).toEqual(["hook"]);
  });
  it("suggests a reshare when the hook already works", () => {
    expect(suggestKinds({ skipRate: 0.64, avgWatchMs: 7000, views: 900 }, normal, false).map((s) => s.kind)).toEqual(["reshare"]);
  });
  it("adds pacing for short watch time and a new sound when the library has tracks", () => {
    expect(suggestKinds({ skipRate: 0.9, avgWatchMs: 4000, views: 100 }, normal, true).map((s) => s.kind)).toEqual(["hook", "pacing", "audio"]);
  });
  it("judges by views when the skip rate is unknown, and says why", () => {
    const [s] = suggestKinds({ skipRate: null, avgWatchMs: null, views: 300 }, normal, false);
    expect(s).toEqual({ kind: "reshare", reason: expect.stringContaining("новом фоне") });
    expect(suggestKinds({ skipRate: null, avgWatchMs: null, views: 299 }, normal, false)).toEqual([]);
    expect(suggestKinds({ skipRate: 0.78, avgWatchMs: 5000, views: 1 }, { skipRate: null, views: null }, false).map((x) => x.kind)).toEqual(["hook"]);
    expect(suggestKinds({ skipRate: 0.78, avgWatchMs: null, views: 1 }, normal, false).map((x) => x.kind)).toEqual(["hook"]);
    expect(suggestKinds({ skipRate: 0, avgWatchMs: null, views: 1 }, { skipRate: 0, views: null }, false).map((x) => x.kind)).toEqual(["hook"]);
  });
});

describe("pickCandidates", () => {
  const c = (id: string, daysAgo: number, multiple: number | null, over: Partial<Candidate> = {}): Candidate => ({
    id,
    caption: `Reel ${id}`,
    postedAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
    multiple,
    trial: false,
    ...over,
  });
  const rows = [c("a", 10, 1.2), c("b", 2, 5), c("c", 30, 3), c("d", 40, 0.4), c("e", 20, 2, { trial: true }), c("f", 15, null), c("g", 12, 2.5, { caption: "#ad promo" })];
  it("takes mature grid reels, best first, leaving out used ones and skip words", () => {
    expect(pickCandidates(rows, { used: new Set(["c"]), skipWords: ["#AD"], count: 3, now: NOW }).map((r) => r.id)).toEqual(["a", "d", "f"]);
    expect(pickCandidates(rows, { used: new Set(), skipWords: [" ", ""], count: 2, now: NOW }).map((r) => r.id)).toEqual(["c", "g"]);
  });
  it("counts a reel exactly three days old as mature and ranks an unknown multiple below zero", () => {
    const edge = [c("unknown", 5, null), c("zero", 5, 0), c("three", 3, 0.1)];
    expect(pickCandidates(edge, { used: new Set(), skipWords: [], count: 3, now: NOW }).map((r) => r.id)).toEqual(["three", "zero", "unknown"]);
    expect(pickCandidates([...edge].reverse(), { used: new Set(), skipWords: [], count: 3, now: NOW }).map((r) => r.id)).toEqual(["three", "zero", "unknown"]);
  });
});

describe("hookWindow", () => {
  it("takes three seconds from the chosen moment, kept inside the video", () => {
    expect(hookWindow(8.4, 20)).toEqual({ start: 8.4, end: 11.4 });
    expect(hookWindow(19, 20)).toEqual({ start: 17, end: 20 });
    expect(hookWindow(-1, 20)).toEqual({ start: 0, end: 3 });
    expect(hookWindow(1, 2)).toEqual({ start: 0, end: 2 });
  });
});

describe("text events", () => {
  it("turns speech into caption events and drops empty ones", () => {
    expect(captionEvents([{ start: 0, end: 1.5, text: " Привет " }, { start: 1.5, end: 2, text: " " }, { start: 2, end: 4.2, text: "Это Сальина" }])).toEqual([
      { start: 0, end: 1.5, text: "Привет", style: "caption" },
      { start: 2, end: 4.2, text: "Это Сальина", style: "caption" },
    ]);
  });
  it("drops whisper's notes for music and sounds, which are not speech", () => {
    const notes = ["[Music]", " (музыка) ", "♪ ♪", "[MUSIC PLAYING]", "*music*", "♪"].map((text, i) => ({ start: i, end: i + 1, text }));
    expect(captionEvents([...notes, { start: 9, end: 10, text: "Да [смеётся]" }])).toEqual([{ start: 9, end: 10, text: "Да [смеётся]", style: "caption" }]);
  });
  it("leaves the full stop off the end of a line on screen, but not an ellipsis or a question", () => {
    const lines = ["Это Сальина.", " Т.е. вулкан . ", "Ну...", "Правда?", "."].map((text, i) => ({ start: i, end: i + 1, text }));
    expect(captionEvents(lines).map((e) => e.text)).toEqual(["Это Сальина", "Т.е. вулкан", "Ну...", "Правда?"]);
  });

  it("makes a title from the caption's first sentence for a reel without speech", () => {
    expect(titleEvent("This island is not on your Italy list. It is a ferry ride away.\n\n#salina", 20)).toEqual({ start: 0, end: 3, text: "This island is not on your Italy list", style: "title" });
    expect(titleEvent("Short", 2)).toEqual({ start: 0, end: 2, text: "Short", style: "title" });
    expect(titleEvent("A".repeat(100), 20)?.text).toBe(`${"A".repeat(69)}…`);
    expect(titleEvent("B".repeat(70), 20)?.text).toBe("B".repeat(70));
    // The full stop does not count towards the length, as it is not shown.
    expect(titleEvent(`${"C".repeat(70)}.`, 20)?.text).toBe("C".repeat(70));
    expect(titleEvent("Why go? Because.", 20)?.text).toBe("Why go?");
    expect(titleEvent("   \n#tag", 20)).toBeNull();
  });
});

describe("subtitlePlan", () => {
  const caption = "Island of fire. More.";
  const tools = { canTranscribe: true, hasAudio: true };
  it("subtitles real speech and counts its lines in Russian", () => {
    const line = (n: number) => Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, text: `L${i}` }));
    expect(subtitlePlan(line(1), caption, 20, tools)).toMatchObject({ note: "Субтитры по речи: 1 строка" });
    expect(subtitlePlan(line(3), caption, 20, tools).note).toBe("Субтитры по речи: 3 строки");
    expect(subtitlePlan(line(4), caption, 20, tools).note).toBe("Субтитры по речи: 4 строки");
    expect(subtitlePlan(line(5), caption, 20, tools).note).toBe("Субтитры по речи: 5 строк");
    expect(subtitlePlan(line(14), caption, 20, tools).note).toBe("Субтитры по речи: 14 строк");
    expect(subtitlePlan(line(11), caption, 20, tools).note).toBe("Субтитры по речи: 11 строк");
    expect(subtitlePlan(line(12), caption, 20, tools).note).toBe("Субтитры по речи: 12 строк");
    expect(subtitlePlan(line(21), caption, 20, tools).note).toBe("Субтитры по речи: 21 строка");
    expect(subtitlePlan(line(22), caption, 20, tools).note).toBe("Субтитры по речи: 22 строки");
    expect(subtitlePlan(line(2), caption, 20, tools).events).toHaveLength(2);
  });
  it("puts the caption's first sentence on screen when there is no speech, and says why", () => {
    const music = [{ start: 0, end: 16, text: "[Music]" }];
    expect(subtitlePlan(music, caption, 20, tools)).toEqual({ events: [{ start: 0, end: 3, text: "Island of fire", style: "title" }], note: "Речи нет — на экран вынесен текст-хук из подписи" });
    expect(subtitlePlan(null, caption, 20, { canTranscribe: true, hasAudio: false }).note).toBe("Речи нет — на экран вынесен текст-хук из подписи");
    expect(subtitlePlan(null, caption, 20, { canTranscribe: false, hasAudio: true }).note).toBe("Распознавание речи не установлено — на экран вынесен текст-хук из подписи");
  });
  it("gives up in words with neither speech nor caption text", () => {
    expect(() => subtitlePlan(null, "#tag", 20, tools)).toThrow("нет речи");
  });
});

describe("renderPlan", () => {
  const out = "out.mp4";
  const encode = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart"];

  it("moves the chosen three seconds to the front and keeps the sound running", () => {
    expect(renderPlan({ kind: "hook", input: "in.mp4", out, info: tall, hookStart: 8 })).toEqual([
      "-y", "-i", "in.mp4",
      "-filter_complex",
      "[0:v]trim=start=8:end=11,setpts=PTS-STARTPTS[h];[0:v]trim=start=0:end=8,setpts=PTS-STARTPTS[b];[0:v]trim=start=11,setpts=PTS-STARTPTS[a];[h][b][a]concat=n=3:v=1:a=0[v]",
      "-map", "[v]", "-map", "0:a?", ...encode, "-c:a", "aac", "-b:a", "160k", "-t", "20", out,
    ]);
  });

  it("accepts a hook half a second in", () => {
    expect(renderPlan({ kind: "hook", input: "in.mp4", out, info: tall, hookStart: 0.5 }).join(" ")).toContain("trim=start=0.5:end=3.5");
  });

  it("refuses a hook that is already at the start", () => {
    expect(() => renderPlan({ kind: "hook", input: "in.mp4", out, info: tall, hookStart: 0.3 })).toThrow("уже в начале");
    expect(() => renderPlan({ kind: "hook", input: "in.mp4", out, info: tall })).toThrow("уже в начале");
  });

  it("speeds a reel up by 15% with its sound", () => {
    expect(renderPlan({ kind: "pacing", input: "in.mp4", out, info: tall })).toEqual([
      "-y", "-i", "in.mp4", "-filter_complex", "[0:v]setpts=PTS/1.15[v];[0:a]atempo=1.15[s]", "-map", "[v]", "-map", "[s]", ...encode, "-c:a", "aac", "-b:a", "160k", out,
    ]);
    expect(renderPlan({ kind: "pacing", input: "in.mp4", out, info: wide })).toEqual(["-y", "-i", "in.mp4", "-filter_complex", "[0:v]setpts=PTS/1.15[v]", "-map", "[v]", ...encode, out]);
  });

  it("puts a new track under the video, from where its rhythm says, fading out at the end", () => {
    expect(renderPlan({ kind: "audio", input: "in.mp4", out, info: tall, audio: "track.mp3" })).toEqual([
      "-y", "-i", "in.mp4", "-i", "track.mp3", "-filter_complex", "[1:a]atrim=0:20,asetpts=PTS-STARTPTS,afade=t=out:st=19:d=1[s]", "-map", "0:v", "-map", "[s]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", out,
    ]);
    expect(renderPlan({ kind: "audio", input: "in.mp4", out, info: { ...tall, duration: 21.5 }, audio: "track.mp3", audioStart: 42.712 })).toContain("[1:a]atrim=42.712:64.212,asetpts=PTS-STARTPTS,afade=t=out:st=20.5:d=1[s]");
    expect(() => renderPlan({ kind: "audio", input: "in.mp4", out, info: tall })).toThrow("трек");
    expect(renderPlan({ kind: "audio", input: "in.mp4", out, info: { ...tall, duration: 0.6 }, audio: "t.mp3" }).join(" ")).toContain("afade=t=out:st=0:d=1");
  });

  it("overlays each text image only while its line is on screen", () => {
    const texts = [
      { file: "t0.png", start: 0, end: 1.5, style: "caption" as const },
      { file: "t1.png", start: 2, end: 4, style: "title" as const },
    ];
    expect(renderPlan({ kind: "subtitle", input: "in.mp4", out, info: tall, texts })).toEqual([
      "-y", "-i", "in.mp4", "-i", "t0.png", "-i", "t1.png",
      "-filter_complex",
      "[0:v][1:v]overlay=(W-w)/2:H*0.72-h/2:enable='between(t,0,1.5)'[v1];[v1][2:v]overlay=(W-w)/2:H*0.2-h/2:enable='between(t,2,4)'[v2]",
      "-map", "[v2]", "-map", "0:a?", ...encode, "-c:a", "copy", out,
    ]);
    expect(() => renderPlan({ kind: "subtitle", input: "in.mp4", out, info: tall, texts: [] })).toThrow("текста");
  });

  it("turns the text clockwise with a picture that was turned clockwise, keeping its place on the picture", () => {
    const texts = [
      { file: "t0.png", start: 0, end: 1.5, style: "caption" as const },
      { file: "t1.png", start: 2, end: 4, style: "title" as const },
    ];
    expect(renderPlan({ kind: "subtitle", input: "in.mp4", out, info: tall, texts, rotated: true })).toEqual([
      "-y", "-i", "in.mp4", "-i", "t0.png", "-i", "t1.png",
      "-filter_complex",
      [
        "[1:v]transpose=1[r1]",
        "[0:v][r1]overlay=W*0.28-w/2:(H-h)/2:enable='between(t,0,1.5)'[v1]",
        "[2:v]transpose=1[r2]",
        "[v1][r2]overlay=W*0.8-w/2:(H-h)/2:enable='between(t,2,4)'[v2]",
      ].join(";"),
      "-map", "[v2]", "-map", "0:a?", ...encode, "-c:a", "copy", out,
    ]);
    expect(renderPlan({ kind: "subtitle", input: "in.mp4", out, info: tall, texts, rotated: false }).join(" ")).not.toContain("transpose");
  });

  it("shrinks the reel onto a blurred copy of itself on a 9:16 canvas", () => {
    expect(renderPlan({ kind: "reshare", input: "in.mp4", out, info: wide })).toEqual([
      "-y", "-i", "in.mp4",
      "-filter_complex",
      "[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=40,eq=brightness=-0.08[bg];[b]scale=930:-2:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[v]",
      "-map", "[v]", "-map", "0:a?", ...encode, "-c:a", "copy", out,
    ]);
  });
});
