// LosslessCut (github.com/mifi/lossless-cut), the desktop app, driven from IG Studio over its command line
// and its HTTP API (`--http-api`, 127.0.0.1 only): it opens a clip with the pieces already marked, and
// says when it has exported them, so the files come back here by themselves.
import type { Exec } from "./exec.ts";

export const LOSSLESSCUT_APP = "/Applications/LosslessCut.app";
/** Not LosslessCut's default 8080, which dev servers like to take. */
export const LOSSLESSCUT_PORT = 8765;
/** A freshly started app takes a few seconds before its API answers: up to 40 × 0.5 s. */
const START_TRIES = 40;
const START_PAUSE_MS = 500;

export interface LosslessCutDeps {
  /** The .app bundle, or null when it is not installed. */
  app: string | null;
  exec: Exec;
  fetch: typeof fetch;
  port: number;
  wait: (ms: number) => Promise<void>;
}

export class LosslessCut {
  private readonly deps: LosslessCutDeps;

  constructor(deps: LosslessCutDeps) {
    this.deps = deps;
  }

  get installed(): boolean {
    return this.deps.app !== null;
  }

  private url(path: string): string {
    return `http://127.0.0.1:${this.deps.port}${path}`;
  }

  /** Whether the app's API answers. It refuses requests with an Origin header, which fetch here does not send. */
  private async answers(): Promise<boolean> {
    try {
      return (await this.deps.fetch(this.url("/"))).ok;
    } catch {
      return false;
    }
  }

  /**
   * Opens a video or a project file. True when the app answers on its API, so its exports can be awaited;
   * false when it was already open without the API (it then opens the file but cannot be asked anything).
   */
  async open(file: string): Promise<boolean> {
    const { exec, app } = this.deps;
    if (await this.answers()) {
      await this.deps.fetch(this.url("/api/action/openFiles"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([file]) });
      return true;
    }
    const running = (await exec("pgrep", ["-x", "LosslessCut"], { codes: [0, 1] })).stdout.trim() !== "";
    if (running) {
      await exec("open", ["-a", app!, file]);
      return false;
    }
    await exec("open", ["-a", app!, "--args", "--http-api", String(this.deps.port), file]);
    for (let i = 0; i < START_TRIES; i++) {
      if (await this.answers()) return true;
      await this.deps.wait(START_PAUSE_MS);
    }
    return false;
  }

  /** Waits, however long it takes, for the next export to finish: the files it wrote, none when it failed. */
  async nextExport(): Promise<string[]> {
    const response = await this.deps.fetch(this.url("/api/await-event/export-complete"), { method: "POST" });
    const body = (await response.json()) as { paths?: string[] };
    return body.paths ?? [];
  }
}
