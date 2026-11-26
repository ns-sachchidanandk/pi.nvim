/**
 * Length-prefixed connection framing and request correlation.
 *
 * Wire framing: [4-byte big-endian length][UTF-8 JSON].
 * Envelope: { id, method, params }           request
 *           { method, params }               notification (no reply)
 *           { id, ok:true, result? }         success reply
 *           { id, ok:false, error:{code,message} }  error reply
 */
import type { Socket } from "node:net";

export const PROTOCOL_V = 1;
export const MAX_PAYLOAD = 8 * 1024 * 1024; // 8 MiB

// ProtoConn wraps a Socket with buffered length-prefix framing and id
// correlation: request() returns a Promise resolved by the matching reply,
// notify() sends a notification (no reply), and onMessage dispatches
// incoming requests/notifications.

interface PendingEntry {
  resolve: (result: any) => void;
  reject: (err: { code: string; message: string }) => void;
  timer: NodeJS.Timeout;
}

type RequestHandler = (
  params: any,
) => Promise<any | { error: { code: string; message: string } }>;

export class ProtoConn {
  socket: Socket;
  buf: Buffer = Buffer.alloc(0);
  nextId = 1;
  pending = new Map<number, PendingEntry>();
  onMessage: (msg: any) => void = () => {};
  onEnd: () => void = () => {};
  onError: (err: string) => void = () => {};

  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("end", () => this.onEnd());
    socket.on("error", (err: Error) => this.onError(err.message));
  }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 4) return;
      const n = this.buf.readUInt32BE(0);
      if (n <= 0) {
        this.onError("invalid frame length 0");
        this.close();
        return;
      }
      if (n > MAX_PAYLOAD) {
        this.onError("payload_too_large: " + n);
        this.close();
        return;
      }
      if (this.buf.length < 4 + n) return; // wait for more
      const payload = this.buf.subarray(4, 4 + n).toString("utf8");
      this.buf = this.buf.subarray(4 + n);
      let msg: any;
      try {
        msg = JSON.parse(payload);
      } catch (e) {
        this.onError("json decode failed: " + String(e));
        this.close();
        return;
      }
      this.onMessage(msg);
    }
  }

  private writeJson(obj: any): void {
    const json = JSON.stringify(obj);
    const body = Buffer.from(json, "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    this.socket.write(Buffer.concat([len, body]));
  }

  request(method: string, params?: any, timeoutMs = 10000): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject({ code: "timeout", message: `${method} timed out` });
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.writeJson({ id, method, params });
    });
  }

  notify(method: string, params?: any): void {
    this.writeJson({ method, params });
  }

  replyOk(id: number, result?: any): void {
    this.writeJson({ id, ok: true, result: result ?? {} });
  }

  replyErr(id: number, code: string, message: string): void {
    this.writeJson({ id, ok: false, error: { code, message } });
  }

  resolveReply(msg: any): boolean {
    const id = msg.id;
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(msg.error || { code: "internal", message: "unknown" });
    }
    return true;
  }

  close(): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject({ code: "connection_closed", message: "connection closed" });
    }
    this.pending.clear();
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }
}
