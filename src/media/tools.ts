// Where the media tools are: ffmpeg from PATH, Apple's swiftc, and whisper from ~/.local/share/ig-tools when installed.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
    ...over,
  };
}
