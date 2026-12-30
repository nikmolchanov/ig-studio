// Where the media tools are: ffmpeg from PATH, Apple's swiftc, and whisper, librosa and OpenCV from ~/.local/share/ig-tools when installed.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LOSSLESSCUT_APP } from "./losslesscut.ts";
import type { MediaTools } from "./media.ts";

const ROOT = join(import.meta.dirname, "../..");
const IG_TOOLS = join(homedir(), ".local/share/ig-tools");

const ifExists = (path: string): string | null => (existsSync(path) ? path : null);

export function mediaTools(dataDir: string, over: Partial<MediaTools> = {}): MediaTools {
  return {
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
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
    losslessCut: ifExists(LOSSLESSCUT_APP),
    ...over,
  };
}
