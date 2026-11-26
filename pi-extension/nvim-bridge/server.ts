/**
 * Socket server, discovery artifacts, connection handling, and lifecycle.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createServer as createPipeServer, type Socket } from "node:net";
import {
  mkdirSync,
  writeFileSync,
  unlinkSync,
  chmodSync,
  existsSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { state } from "./state.ts";
import { ProtoConn } from "./protocol.ts";
import { routeIncoming } from "./handlers.ts";

function lockDir(): string {
  const dir =
    process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  return join(dir, "nvim-bridge");
}

function writeMetaFile(metaPath: string): void {
  const ctx = state.ctx;
  const content = {
    pid: process.pid,
    startedAt: Date.now(),
    cwd: state.cwd,
    model: ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
    label: null,
  };
  writeFileSync(metaPath, JSON.stringify(content), { encoding: "utf8" });
}

function removeArtifacts(): void {
  if (state.sockPath && existsSync(state.sockPath)) {
    try {
      unlinkSync(state.sockPath);
    } catch {
      /* ignore */
    }
  }
  if (state.metaPath && state.metaPath !== null && existsSync(state.metaPath)) {
    try {
      unlinkSync(state.metaPath);
    } catch {
      /* ignore */
    }
  }
  state.sockPath = null;
  state.metaPath = null;
}

function onConnection(pi: ExtensionAPI, sock: Socket): void {
  // single-peer policy: one nvim at a time
  if (state.peer && state.peer.socket && !state.peer.socket.destroyed) {
    try {
      sock.end();
    } catch {
      /* ignore */
    }
    return;
  }
  const proto = new ProtoConn(sock);
  proto.onMessage = (msg) => {
    routeIncoming(pi, proto, msg).catch((err) => {
      try {
        proto.replyErr(msg?.id, "internal", `route error: ${String(err)}`);
      } catch {
        /* ignore */
      }
    });
  };
  proto.onEnd = () => {
    if (state.peer && state.peer.proto === proto) {
      state.peer = null;
      state.ctx?.ui.setStatus?.("nvim-bridge", "nvim-bridge (unlinked)");
    }
  };
  proto.onError = (err) => {
    if (state.peer && state.peer.proto === proto) {
      state.peer = null;
    }
    state.ctx?.ui.notify?.(`nvim-bridge: ${err}`, "error");
  };
  state.peer = { socket: sock, proto, role: null, pid: null };
}

export function registerBridgeLifecycle(pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, ctx) => {
    state.ctx = ctx;
    state.cwd = ctx.cwd || process.cwd();

    const embeddedSock = process.env.PI_NVIM_SOCK;
    if (embeddedSock) {
      // embedded mode: pi.nvim spawned us and told us where to listen
      state.sockPath = embeddedSock;
      state.metaPath = null;
      mkdirSync(dirname(embeddedSock), { recursive: true });
    } else {
      const dir = lockDir();
      mkdirSync(dir, { recursive: true });
      try {
        chmodSync(dir, 0o700);
      } catch {
        /* ignore */
      }
      state.sockPath = join(dir, `${process.pid}.sock`);
      state.metaPath = join(dir, `${process.pid}.sock.meta`);
    }

    // remove any stale socket file from a previous crashed run with same pid
    try {
      unlinkSync(state.sockPath);
    } catch {
      /* ignore */
    }

    const server = createPipeServer((sock) => onConnection(pi, sock));
    server.on("error", (err) => {
      ctx.ui.notify(`nvim-bridge server error: ${err.message}`, "error");
    });
    server.listen(state.sockPath, () => {
      try {
        if (state.metaPath) {
          writeMetaFile(state.metaPath);
        }
        ctx.ui.setStatus?.("nvim-bridge", `nvim-bridge pid=${process.pid}`);
      } catch (err) {
        ctx.ui.notify(`nvim-bridge meta file failed: ${String(err)}`, "error");
      }
    });
    state.server = server;
  });

  pi.on("session_shutdown", async () => {
    if (state.peer) {
      try {
        state.peer.proto.close();
      } catch {
        /* ignore */
      }
      state.peer = null;
    }
    if (state.server) {
      try {
        state.server.close();
      } catch {
        /* ignore */
      }
      state.server = null;
    }
    removeArtifacts();
    state.ctx = null;
  });
}
