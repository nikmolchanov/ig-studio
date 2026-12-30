import { describe, expect, it } from "vitest";
import {
  coverLength, cropFilter, frameAt, intermediateArgs, intermediateCodec, intermediateKey, layout, masterArgs, masterCodec, montageList,
  nextMaster, parseEdl, parseEncoders, parseOverlays, parseShotStats, steadyStretches, totalFrames, type Edl,
} from "../src/domain/montage.ts";

const EDL = [
  "# fps=30 unit_frames=28.5375 lead_frames=132",
  "# audio=audio/Justice - Flower In A Hurricane.mp3 audio_start=61.0",
  "00\thook\tvulcano.mp4\t0.9\t1\t0.5",
  "01\ttanzania\tTanzania.mp4\t125.25\t1\t0.30",
  "02\tspain\t0603.mp4\t28\t2",
  "03\tdenmark\t1229(4).mp4\t2.0\t1\t0.5",
  "",
].join("\n");

const edl = (over: Partial<Edl> = {}): Edl => ({ ...parseEdl(EDL), ...over });
const VT = new Set(["h264_videotoolbox", "hevc_videotoolbox", "prores_videotoolbox", "libx264"]);
const SOFT = new Set(["libx264", "libx265"]);

describe("parseEdl", () => {
  it("reads the header, values with spaces included, and the rows", () => {
    const e = parseEdl(EDL);
    expect(e).toMatchObject({ fps: 30, unitFrames: 28.5375, leadFrames: 132, audio: "audio/Justice - Flower In A Hurricane.mp3", audioStart: 61 });
    expect(e.rows).toHaveLength(4);
    expect(e.rows[1]).toEqual({ id: "01", tag: "tanzania", source: "Tanzania.mp4", at: 125.25, units: 1, cropX: 0.3 });
    expect(e.rows[2]!.cropX).toBe(0.5);
  });

  it("defaults fps, the hook and the track, and refuses a list without the grid or without rows", () => {
    const e = parseEdl("# unit_frames=30\n00\tx\ta.mp4\t0\t1\n");
    expect(e).toMatchObject({ fps: 30, leadFrames: 0, audio: null, audioStart: 0 });
    expect(() => parseEdl("00\tx\ta.mp4\t0\t1\n")).toThrow("unit_frames");
    expect(() => parseEdl("# unit_frames=30\n")).toThrow("нет ни одного куска");
  });

  it("names a malformed row and caps the list", () => {
    expect(() => parseEdl("# unit_frames=30\n00\tx\ta.mp4\tsoon\t1\n")).toThrow("Строка 1");
    expect(() => parseEdl("# unit_frames=30\n00\tx\ta.mp4\t0\t0\n")).toThrow("Строка 1");
    expect(() => parseEdl("# unit_frames=30\n00\tx\ta.mp4\t0\t1\t1.5\n")).toThrow("Строка 1");
    const many = "# unit_frames=30\n" + Array.from({ length: 201 }, (_, i) => `${i}\tx\ta.mp4\t0\t1`).join("\n");
    expect(() => parseEdl(many)).toThrow("Не больше 200");
    expect(parseEdl("# unit_frames=30\n" + Array.from({ length: 200 }, (_, i) => `${i}\tx\ta.mp4\t0\t1`).join("\n")).rows).toHaveLength(200);
  });
});

describe("layout", () => {
  it("MON-01 puts every row on the beat grid, rounding each boundary, so the rows add up to the reel", () => {
    const shots = layout(edl());
    expect(shots.map((s) => [s.start, s.frames])).toEqual([[0, 132], [132, 29], [161, 57], [218, 28]]);
    expect(totalFrames(shots)).toBe(132 + Math.round(4 * 28.5375));
    expect(totalFrames(shots)).toBe(246);
  });

  it("MON-01 keeps the first row on the grid too when there is no hook", () => {
    const shots = layout(edl({ leadFrames: 0 }));
    expect(shots.map((s) => [s.start, s.frames])).toEqual([[0, 29], [29, 28], [57, 57], [114, 29]]);
    expect(layout(edl({ leadFrames: 1 }))[0]).toMatchObject({ start: 0, frames: 1 });
  });
});

describe("intermediates", () => {
  it("MON-02 covers 28 and 29 frames alike, so a row moved on the grid keeps its intermediate", () => {
    expect(coverLength(28, 30)).toBe(coverLength(29, 30));
    expect(coverLength(29, 30)).toBe(1.2);
    expect(coverLength(132, 30)).toBe(4.7);
    expect(coverLength(57, 30)).toBe(2.2);
  });

  it("MON-02 keys an intermediate by source, size, start, crop and length", () => {
    const k = intermediateKey("/a.mp4", 100, 1.5, 0.5, 1.2);
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(intermediateKey("/a.mp4", 100, 1.5, 0.5, 1.2)).toBe(k);
    const others: [string, number, number, number, number][] = [["/b.mp4", 100, 1.5, 0.5, 1.2], ["/a.mp4", 101, 1.5, 0.5, 1.2], ["/a.mp4", 100, 1.6, 0.5, 1.2], ["/a.mp4", 100, 1.5, 0.6, 1.2], ["/a.mp4", 100, 1.5, 0.5, 1.4]];
    for (const [source, bytes, at, cropX, length] of others) expect(intermediateKey(source, bytes, at, cropX, length)).not.toBe(k);
  });

  it("MON-03 cuts lossless: ProRes on the graphics chip, else all-intra lossless H.264", () => {
    expect(intermediateCodec(VT)).toEqual(["-c:v", "prores_videotoolbox", "-profile:v", "standard"]);
    expect(intermediateCodec(SOFT)).toEqual(["-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "1", "-pix_fmt", "yuv420p"]);
    expect(intermediateArgs("in.mp4", 2.5, 1.2, "crop=1214:2160:100:0", 30, SOFT, "out.mov")).toEqual([
      "-y", "-ss", "2.5", "-i", "in.mp4", "-t", "1.2", "-vf", "crop=1214:2160:100:0,scale=2160:3840:flags=lanczos,setsar=1,setpts=PTS-STARTPTS,fps=30",
      "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "1", "-pix_fmt", "yuv420p", "-an", "out.mov",
    ]);
    // A piece that starts between two frames must still begin at 0, or the join drops its last frame (MON-C2).
    expect(intermediateArgs("in.mp4", 0, 1.2, null, 30, VT, "o.mov")[8]).toBe("scale=2160:3840:flags=lanczos,setsar=1,setpts=PTS-STARTPTS,fps=30");
  });

  it("MON-04 crops a landscape frame to 9:16 around the centre asked, inside the frame; a portrait one is not cropped", () => {
    expect(cropFilter(3840, 2160, 0.5)).toBe("crop=1216:2160:1312:0");
    expect(cropFilter(3840, 2160, 0)).toBe("crop=1216:2160:0:0");
    expect(cropFilter(3840, 2160, 1)).toBe("crop=1216:2160:2624:0");
    expect(cropFilter(3840, 2160, 0.3)).toBe("crop=1216:2160:544:0");
    expect(cropFilter(2160, 3840, 0.3)).toBeNull();
    expect(cropFilter(2000, 2000, 0.3)).toBeNull();
  });
});

describe("encoders", () => {
  it("reads ffmpeg's encoder list", () => {
    const list = " V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)\n VF.... prores_ks   Apple ProRes\n A..... aac  AAC\n";
    expect(parseEncoders(list)).toEqual(new Set(["h264_videotoolbox", "prores_ks", "aac"]));
    expect(parseEncoders("Encoders:\n V..... = Video\n")).toEqual(new Set(["="]));
  });

  it("MON-05 the 4K master is H.264 at 100 Mb/s or HEVC at 80 Mb/s on the graphics chip, software when the chip has no encoder", () => {
    expect(masterCodec("h264", VT)).toEqual(["-c:v", "h264_videotoolbox", "-profile:v", "high", "-b:v", "100M"]);
    // Without -allow_sw an Intel ffmpeg on Apple silicon lists this encoder but cannot open it (MON-C3).
    expect(masterCodec("hevc", VT)).toEqual(["-c:v", "hevc_videotoolbox", "-allow_sw", "1", "-tag:v", "hvc1", "-b:v", "80M"]);
    expect(masterCodec("h264", SOFT)).toEqual(["-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-b:v", "100M", "-maxrate", "100M", "-bufsize", "200M"]);
    expect(masterCodec("hevc", SOFT)).toEqual(["-c:v", "libx265", "-preset", "medium", "-tag:v", "hvc1", "-b:v", "80M"]);
  });
});

describe("the master", () => {
  const shots = layout(edl());

  it("joins each intermediate up to its last frame", () => {
    expect(montageList([{ file: "/c/a.mov", frames: 29 }, { file: "/c/it's.mov", frames: 132 }], 30)).toBe(
      "file '/c/a.mov'\noutpoint 0.950000\nfile '/c/it'\\''s.mov'\noutpoint 4.383333\n",
    );
  });

  it("places text by frame or by the start and end of a row", () => {
    expect(frameAt("54", shots)).toBe(54);
    expect(frameAt("c01", shots)).toBe(132);
    expect(frameAt("c01e", shots)).toBe(161);
    expect(frameAt(" c03e ", shots)).toBe(246);
    expect(() => frameAt("c09", shots)).toThrow("Нет куска 09");
    expect(() => frameAt("soon", shots)).toThrow("Не понимаю");
    expect(parseOverlays("# png\tstart\tend\nhook.png\t0\tc00e\t0.3\t0.45\nend.png\tc02\tc03e\n\n", shots)).toEqual([
      { image: "hook.png", start: 0, end: 132, fadeIn: 0.3, fadeOut: 0.45 },
      { image: "end.png", start: 161, end: 246, fadeIn: 0, fadeOut: 0 },
    ]);
    expect(() => parseOverlays("hook.png\t\tc00e\n", shots)).toThrow("Не понимаю");
    expect(() => parseOverlays("hook.png\t0\t\t0.3\n", shots)).toThrow("Не понимаю");
  });

  it("MON-04 encodes once: the joined pieces, the text with its fades, the track from its start, exactly the reel's frames", () => {
    const overlays = [{ image: "/p/hook.png", start: 0, end: 132, fadeIn: 0.3, fadeOut: 0.45 }, { image: "/p/end.png", start: 189, end: 246, fadeIn: 0, fadeOut: 0 }];
    const args = masterArgs({ list: "/c/list.txt", frames: 246, fps: 30, overlays, audio: { file: "/p/track.mp3", start: 61 }, codec: "h264", encoders: VT, out: "/p/out/r.mp4" });
    expect(args.slice(0, 7)).toEqual(["-y", "-f", "concat", "-safe", "0", "-i", "/c/list.txt"]);
    expect(args.join(" ")).toContain("-loop 1 -framerate 30 -t 4.4000 -i /p/hook.png -loop 1 -framerate 30 -t 1.9000 -i /p/end.png -ss 61 -t 8.2000 -i /p/track.mp3");
    const graph = args[args.indexOf("-filter_complex") + 1]!.split(";");
    expect(graph).toEqual([
      "[0:v]setpts=N/30/TB,format=yuv420p[b0]",
      "[1:v]format=rgba,setpts=PTS-STARTPTS+0.0000/TB,fade=t=in:st=0.0000:d=0.3:alpha=1,fade=t=out:st=3.9500:d=0.45:alpha=1[o0]",
      "[b0][o0]overlay=0:0:eof_action=pass[b1]",
      "[2:v]format=rgba,setpts=PTS-STARTPTS+6.3000/TB[o1]",
      "[b1][o1]overlay=0:0:eof_action=pass[b2]",
      "[3:a]afade=t=in:d=0.05,afade=t=out:st=7.600:d=0.6[aout]",
    ]);
    expect(args.join(" ")).toContain("-map [b2] -map [aout] -c:a aac -b:a 320k -ar 48000 -c:v h264_videotoolbox -profile:v high -b:v 100M -pix_fmt yuv420p -r 30 -frames:v 246");
    expect(args.at(-1)).toBe("/p/out/r.mp4");
  });

  it("MON-05 a reel without text or track maps the joined pieces only, as 2160x3840 bt709", () => {
    const args = masterArgs({ list: "l.txt", frames: 60, fps: 30, overlays: [], audio: null, codec: "hevc", encoders: SOFT, out: "o.mp4" });
    expect(args[args.indexOf("-filter_complex") + 1]).toBe("[0:v]setpts=N/30/TB,format=yuv420p[b0]");
    expect(args).not.toContain("[aout]");
    expect(args.join(" ")).toContain("-map [b0] -c:v libx265");
    expect(args.join(" ")).toContain("-color_primaries bt709 -color_trc bt709 -colorspace bt709 -movflags +faststart o.mp4");
    expect(intermediateArgs("a", 0, 1, null, 30, SOFT, "b").join(" ")).toContain("scale=2160:3840");
  });

  it("never overwrites an earlier master", () => {
    expect(nextMaster("itogi", [])).toBe("itogi_4k_v1.mp4");
    expect(nextMaster("itogi", ["itogi_4k_v1.mp4", "itogi_4k_v12.mp4", "other_4k_v40.mp4", "itogi_4k_v3.mov"])).toBe("itogi_4k_v13.mp4");
  });
});

describe("shot stats", () => {
  const at = (t: number, rotation: number, cut = false) => ({ t, rotation, motion: 0.3, cut });

  it("reads the script's answer", () => {
    expect(parseShotStats('[{"t":0,"rotation":0.4,"motion":0.6,"cut":false}]')).toEqual([at(0, 0.4)].map((s) => ({ ...s, motion: 0.6 })));
    expect(() => parseShotStats('[{"t":0}]')).toThrow();
  });

  it("MON-06 finds stretches without cuts or turning, longest first", () => {
    const stats = [at(0, 4), at(0.5, 0.2), at(1, 0.4), at(1.5, 0.9), at(2, 2.5), at(2.5, 0.1), at(3, 0.1, true), at(3.5, 0.3), at(4, 0.2), at(4.5, 0.2), at(5, 0.1), at(5.5, 0.1)];
    expect(steadyStretches(stats, 1)).toEqual([{ start: 3.5, end: 6 }, { start: 0.5, end: 2 }]);
    expect(steadyStretches(stats, 2)).toEqual([{ start: 3.5, end: 6 }]);
    expect(steadyStretches(stats, 3)).toEqual([]);
    expect(steadyStretches([at(0, 1), at(0.5, 0.99)], 0.5)).toEqual([{ start: 0.5, end: 1 }]);
    expect(steadyStretches([], 1)).toEqual([]);
    const three = [at(0, 0), at(0.5, 0), at(1, 9), at(1.5, 0), at(2, 0), at(2.5, 0), at(3, 0), at(3.5, 9), at(4, 0), at(4.5, 0), at(5, 0)];
    expect(steadyStretches(three, 1)).toEqual([{ start: 1.5, end: 3.5 }, { start: 4, end: 5.5 }, { start: 0, end: 1 }]);
  });
});
