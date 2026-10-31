import { randomUUID } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { SkillId } from "../domain/types.ts";
import type { AiRun, Store } from "../store/store.ts";
import { buildArgs, buildPrompt } from "./prompt.ts";
import { parseStreamLine, type StreamEvent } from "./stream.ts";

export interface Child extends EventEmitter {
  stdout: Readable;
  stderr: Readable;
}

export type Spawn = (bin: string, args: string[], opts: { cwd: string }) => Child;

export interface RunnerOptions {
  claudeBin: string;
  pluginDir: string;
  workspace: string;
  language: string;
  spawn?: Spawn;
  /** Ids of the runs Claude is still working on, shared by every runner of the app. */
  active?: Set<string>;
}

const defaultSpawn: Spawn = (bin, args, opts) => nodeSpawn(bin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });

/** Runs instagram-agent skills through the local claude CLI. Each run is written only by its own call. */
export class SkillRunner {
  private readonly store: Store;
  private readonly opts: Required<RunnerOptions>;

  constructor(store: Store, opts: RunnerOptions) {
    this.store = store;
    this.opts = { ...opts, spawn: opts.spawn ?? defaultSpawn, active: opts.active ?? new Set() };
  }

  async start(skill: SkillId, request: string, context: string, onEvent: (e: StreamEvent) => void, guidelines = ""): Promise<AiRun> {
    const now = new Date();
    const run: AiRun = { id: randomUUID(), skill, title: request.trim().slice(0, 80), sessionId: null, turns: [], createdAt: now, updatedAt: now };
    return this.exchange(run, request, buildPrompt(skill, request, context, guidelines), onEvent);
  }

  async followUp(runId: string, message: string, onEvent: (e: StreamEvent) => void): Promise<AiRun> {
    const run = this.store.run(runId);
    if (!run) throw new Error(`No run ${runId}`);
    return this.exchange(run, message, message, onEvent);
  }

  private async exchange(run: AiRun, shown: string, prompt: string, onEvent: (e: StreamEvent) => void): Promise<AiRun> {
    run.turns.push({ role: "user", text: shown });
    this.store.saveRun(run);
    const args = buildArgs({ prompt, pluginDir: this.opts.pluginDir, sessionId: run.sessionId, language: this.opts.language });
    this.opts.active.add(run.id);
    const answer = await this.execute(args, (e) => {
      if (e.type === "session") run.sessionId = e.id;
      onEvent(e);
    }).finally(() => this.opts.active.delete(run.id));
    run.turns.push({ role: "assistant", text: answer });
    run.updatedAt = new Date();
    this.store.saveRun(run);
    return run;
  }

  private execute(args: string[], onEvent: (e: StreamEvent) => void): Promise<string> {
    return new Promise((resolve) => {
      const child = this.opts.spawn(this.opts.claudeBin, args, { cwd: this.opts.workspace });
      let result: string | null = null;
      let stderr = "";
      createInterface({ input: child.stdout }).on("line", (line) => {
        for (const event of parseStreamLine(line)) {
          if (event.type === "result") result = event.isError ? `⚠️ ${event.text}` : event.text;
          onEvent(event);
        }
      });
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("error", (e: Error) => resolve(`⚠️ Не удалось запустить claude: ${e.message}`));
      child.on("close", (code: number | null) => {
        resolve(result ?? `⚠️ claude завершился с кодом ${code}${stderr.trim() ? `: ${stderr.trim().slice(0, 500)}` : ""}`);
      });
    });
  }
}
