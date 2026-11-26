/**
 * nvim -> pi request handlers and the incoming envelope dispatcher.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { state } from "./state.ts";
import { PROTOCOL_V, type ProtoConn } from "./protocol.ts";
import { fileRef, prefillEditor, pushContext } from "./context.ts";

async function handleHandshake(proto: ProtoConn, msg: any): Promise<void> {
  const v = msg.params?.v;
  if (v !== PROTOCOL_V) {
    proto.replyErr(
      msg.id,
      "version_mismatch",
      `pi supports v${PROTOCOL_V} only, client offered v${v}`,
    );
    proto.close();
    return;
  }
  state.peer = state.peer
    ? { ...state.peer, proto, role: "nvim", pid: msg.params?.pid ?? null }
    : {
        socket: proto.socket,
        proto,
        role: "nvim",
        pid: msg.params?.pid ?? null,
      };
  const ctx = state.ctx;
  proto.replyOk(msg.id, {
    v: PROTOCOL_V,
    server: "pi",
    pid: process.pid,
    cwd: state.cwd,
    model: ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
  });
}

async function handleRegister(proto: ProtoConn, msg: any): Promise<void> {
  if (state.peer) {
    state.peer.pid = msg.params?.pid ?? state.peer.pid;
  }
  proto.replyOk(msg.id, {});
}

async function handleIdentify(proto: ProtoConn, msg: any): Promise<void> {
  const ctx = state.ctx;
  proto.replyOk(msg.id, {
    pid: process.pid,
    startedAt: Math.floor(Date.now()),
    cwd: state.cwd,
    model: ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
    label: null,
  });
}

async function handleAdd(
  pi: ExtensionAPI,
  proto: ProtoConn,
  msg: any,
): Promise<void> {
  const path = String(msg.params?.path || "");
  if (!path) {
    proto.replyErr(msg.id, "bad_params", "path required");
    return;
  }
  const ref = fileRef(path, msg.params?.lineStart, msg.params?.lineEnd);
  pushContext(pi, `Context from Neovim: @${ref}`);
  prefillEditor(`@${ref}`);
  state.ctx?.ui.notify?.(`Added @${ref} to context`, "info");
  proto.replyOk(msg.id, {});
}

async function handleSend(
  pi: ExtensionAPI,
  proto: ProtoConn,
  msg: any,
): Promise<void> {
  const path = String(msg.params?.path || "");
  const text = String(msg.params?.text || "");
  const ref = fileRef(path, msg.params?.lineStart, msg.params?.lineEnd);
  const block = text ? `\n\n\`\`\`\n${text}\n\`\`\`\n` : "";
  pushContext(pi, `Selection from Neovim @${ref}:${block}`);
  prefillEditor(`@${ref} `);
  state.ctx?.ui.notify?.(`Sent selection @${ref} to context`, "info");
  proto.replyOk(msg.id, {});
}

async function handlePrompt(
  pi: ExtensionAPI,
  proto: ProtoConn,
  msg: any,
): Promise<void> {
  const message = String(msg.params?.message || "");
  if (!message) {
    proto.replyErr(msg.id, "bad_params", "message required");
    return;
  }
  const ref = msg.params?.path
    ? fileRef(
        String(msg.params.path),
        msg.params?.lineStart,
        msg.params?.lineEnd,
      )
    : null;
  const full = ref ? `${message}\n\n(@${ref})` : message;
  if (pi && typeof (pi as any).sendUserMessage === "function") {
    (pi as any).sendUserMessage(full);
    state.ctx?.ui.notify?.("Prompt sent from Neovim", "info");
    proto.replyOk(msg.id, {});
  } else {
    proto.replyErr(msg.id, "internal", "agent api not ready");
  }
}

function handleSelection(proto: ProtoConn, msg: any): void {
  // notification: no reply
  state.latestSelection = {
    path: String(msg.params?.path || ""),
    text: String(msg.params?.text || ""),
    lineStart: Number(msg.params?.lineStart || 0),
    lineEnd: Number(msg.params?.lineEnd || 0),
  };
}

export async function routeIncoming(
  pi: ExtensionAPI,
  proto: ProtoConn,
  msg: any,
): Promise<void> {
  // reply?
  if (msg.id !== undefined && msg.method === undefined) {
    proto.resolveReply(msg);
    return;
  }
  if (msg.method === undefined) {
    proto.replyErr(msg.id, "protocol_error", "ambiguous envelope");
    return;
  }
  try {
    switch (msg.method) {
      case "handshake":
        await handleHandshake(proto, msg);
        return;
      case "register-nvim":
        await handleRegister(proto, msg);
        return;
      case "identify":
        await handleIdentify(proto, msg);
        return;
      case "add":
        await handleAdd(pi, proto, msg);
        return;
      case "send":
        await handleSend(pi, proto, msg);
        return;
      case "prompt":
        await handlePrompt(pi, proto, msg);
        return;
      case "selection":
        handleSelection(proto, msg);
        return;
      default:
        if (msg.id !== undefined) {
          proto.replyErr(
            msg.id,
            "unknown_method",
            `unknown method: ${msg.method}`,
          );
        }
    }
  } catch (e) {
    if (msg.id !== undefined) {
      proto.replyErr(msg.id, "internal", String(e));
    } else {
      state.ctx?.ui.notify?.(
        `nvim-bridge handler error: ${String(e)}`,
        "error",
      );
    }
  }
}
