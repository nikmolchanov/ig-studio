// Where the media tools are: ffmpeg from LosslessCut or PATH, Apple's swiftc, and whisper, librosa and OpenCV from ~/.local/share/ig-tools when installed.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LOSSLESSCUT_APP } from "./losslesscut.ts";
import type { MediaTools } from "./media.ts";

const ROOT = join(import.meta.dirname, "../..");
const IG_TOOLS = join(homedir(), ".local/share/ig-tools");

const ifExists = (path: string): string | null => (existsSync(path) ? path : null);

/**
 * LosslessCut carries an ffmpeg built for this Mac's processor. The one from PATH may be an Intel build
 * (Homebrew in /usr/local), which gets no HEVC from the graphics chip. Both programs come from one place.
 */
function ffmpegTools(losslessCut: string | null): Pick<MediaTools, "ffmpeg" | "ffprobe"> {
  if (losslessCut) {
    const [ffmpeg, ffprobe] = [join(losslessCut, "Contents/Resources/ffmpeg"), join(losslessCut, "Contents/Resources/ffprobe")];
    if (existsSync(ffmpeg) && existsSync(ffprobe)) return { ffmpeg, ffprobe };
  }
  return { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
}

export function mediaTools(dataDir: string, { losslessCut = ifExists(LOSSLESSCUT_APP), ...over }: Partial<MediaTools> = {}): MediaTools {
  return {
    ...ffmpegTools(losslessCut),
    swiftc: "/usr/bin/swiftc",
    textSource: join(ROOT, "tools/render-text.swift"),
    textBinary: join(dataDir, "tools", "render-text"),
    whisperPython: ifExists(join(IG_TOOLS, "whisper-venv/bin/python")),
    whisperModel: ifExists(join(IG_TOOLS, "models/ggml-base.bin")),
    transcribeScript: join(ROOT, "scripts/transcribe.py"),
    rhythmPython: ifExists(join(IG_TOOLS, "librosa-venv/bin/python")),
    rhythmScript: join(ROOT, "scripts/rhythm.py"),
    shotsPython: ifExists(join(IG_TOOLS, "opencv-venv/bin/python")),
    shotsScript: join(ROOT, "scripts/shots.py"),
    losslessCut,
    ...over,
  };
}
