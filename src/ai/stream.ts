// Parses one line of `claude -p --output-format stream-json` into the events the app uses.
import { z } from "zod";

export type StreamEvent =
  | { type: "session"; id: string }
  | { type: "delta"; text: string }
  | { type: "tool"; name: string }
  | { type: "result"; text: string; isError: boolean };

const lineSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("system"), subtype: z.string().optional(), session_id: z.string().optional() }),
  z.object({
    type: z.literal("stream_event"),
    event: z.object({ type: z.string(), delta: z.object({ type: z.string(), text: z.string().optional() }).optional() }),
  }),
  z.object({
    type: z.literal("assistant"),
    message: z.object({ content: z.array(z.object({ type: z.string(), name: z.string().optional() })) }),
  }),
  z.object({ type: z.literal("result"), is_error: z.boolean().default(false), result: z.string().default("") }),
]);

type Line = z.infer<typeof lineSchema>;

function systemEvents(line: Extract<Line, { type: "system" }>): StreamEvent[] {
  return line.subtype === "init" && line.session_id ? [{ type: "session", id: line.session_id }] : [];
}

function deltaEvents(line: Extract<Line, { type: "stream_event" }>): StreamEvent[] {
  const delta = line.event.delta;
  return delta?.type === "text_delta" && delta.text ? [{ type: "delta", text: delta.text }] : [];
}

function toolEvents(line: Extract<Line, { type: "assistant" }>): StreamEvent[] {
  return line.message.content.flatMap((c) => (c.type === "tool_use" && c.name ? [{ type: "tool" as const, name: c.name }] : []));
}

function toEvents(line: Line): StreamEvent[] {
  switch (line.type) {
    case "system":
      return systemEvents(line);
    case "stream_event":
      return deltaEvents(line);
    case "assistant":
      return toolEvents(line);
    case "result":
      return [{ type: "result", text: line.result, isError: line.is_error }];
  }
}

export function parseStreamLine(raw: string): StreamEvent[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }
  const line = lineSchema.safeParse(json);
  return line.success ? toEvents(line.data) : [];
}
