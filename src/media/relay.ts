// Serves single files on this Mac under random one-time names, so Instagram can download a reel (PUB-08, PUB-09).
// It listens on 127.0.0.1 only: the tunnel is the one way in from outside, and it reaches nothing but these files.
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname } from "node:path";

const HOST = "127.0.0.1";
/** 256 random bits: nobody finds a file by guessing its address. */
const NAME_BYTES = 32;
const READS = new Set(["GET", "HEAD"]);
const TYPES: Partial<Record<string, string>> = { ".mp4": "video/mp4", ".mov": "video/quicktime" };

export interface ByteRange {
  start: number;
  end: number;
}

export function contentType(file: string): string {
  const ext = extname(file).toLowerCase();
  return Object.hasOwn(TYPES, ext) ? TYPES[ext]! : "application/octet-stream";
}

/**
 * The one byte range a Range header asks for. Null means the whole file: no header, several ranges or one it does
 * not understand (a server may ignore those). A range that starts past the end cannot be served.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | null {
  if (header === undefined) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m) return null;
  const [from, to] = [m[1]!, m[2]!];
  if (from === "") return to === "" ? null : lastBytes(Number(to), size);
  const start = Number(from);
  if (start >= size) return "unsatisfiable";
  const end = to === "" ? size - 1 : Number(to);
  return end < start ? null : { start, end: Math.min(end, size - 1) };
}

function lastBytes(count: number, size: number): ByteRange | "unsatisfiable" {
  return count > 0 ? { start: Math.max(size - count, 0), end: size - 1 } : "unsatisfiable";
}

export class FileRelay {
  private readonly files = new Map<string, string>();
  private server: Server | null = null;

  /** Starts listening on a free port, once; later calls give the same address. */
  async start(): Promise<AddressInfo> {
    if (this.server === null) this.server = await listen((req, res) => void this.serve(req, res));
    return this.server.address() as AddressInfo;
  }

  /** Shares a file and returns the path it is served at. */
  add(file: string): string {
    const path = `/${randomBytes(NAME_BYTES).toString("base64url")}${extname(file).toLowerCase()}`;
    this.files.set(path, file);
    return path;
  }

  remove(path: string): void {
    this.files.delete(path);
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const file = READS.has(String(req.method)) ? this.files.get(String(req.url).split("?")[0]!) : undefined;
    const size = file === undefined ? 0 : await sizeOf(file);
    if (file === undefined || size === 0) {
      res.writeHead(404).end();
      return;
    }
    respond(req, res, file, size);
  }
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, HOST, () => resolve(server));
  });
}

/** The file's size; 0 when it is gone or empty, and then it is not served. */
function sizeOf(file: string): Promise<number> {
  return stat(file).then(
    (s) => s.size,
    () => 0,
  );
}

function respond(req: IncomingMessage, res: ServerResponse, file: string, size: number): void {
  const range = parseRange(req.headers.range, size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return;
  }
  const { start, end } = range === null ? { start: 0, end: size - 1 } : range;
  const partial = range === null ? {} : { "Content-Range": `bytes ${start}-${end}/${size}` };
  res.writeHead(range === null ? 200 : 206, {
    "Content-Type": contentType(file),
    "Content-Length": end - start + 1,
    "Accept-Ranges": "bytes",
    ...partial,
  });
  if (req.method === "HEAD") res.end();
  else
    createReadStream(file, { start, end })
      .on("error", () => res.destroy())
      .pipe(res);
}
