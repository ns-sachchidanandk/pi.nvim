/**
 * pi extension: nvim-bridge (socket transport)
 *
 * Run `pi` in one tmux pane and Neovim in another. This extension listens on
 * a Unix domain socket, writes a sidecar .meta file the pi.nvim plugin uses
 * for discovery, and carries a single full-duplex connection:
 *
 *   nvim -> pi: add / send / prompt / selection (notification) / handshake
 *   pi  -> nvim: get_latest_selection / get_nvim_state / get_diagnostics /
 *                open_in_nvim   (agent tools, sent over the same socket)
 *
 * Wire framing: [4-byte big-endian length][UTF-8 JSON].
 * Envelope: { id, method, params }           request
 *           { method, params }               notification (no reply)
 *           { id, ok:true, result? }         success reply
 *           { id, ok:false, error:{code,message} }  error reply
 *
 * Auth: the socket directory is 0700; only the same user can reach the
 * socket path. (Peer-credential enforcement is best-effort where available.)
 *
 * Discovery artifacts in $PI_CODING_AGENT_DIR/nvim-bridge/:
 *   <pid>.sock        AF_UNIX listening socket
 *   <pid>.sock.meta   JSON { pid, startedAt, cwd, model, label }
 *
 * Embedded mode: when PI_NVIM_SOCK is set (pi spawned by pi.nvim v2), the
 * extension listens on that exact socket path instead and skips the meta
 * file — the spawning nvim instance already knows where to connect.
 *
 * This file is the composition root; the implementation lives in ./nvim-bridge/.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBridgeLifecycle } from "./nvim-bridge/server.ts";
import { registerNvimTools } from "./nvim-bridge/tools.ts";

export default function nvimBridge(pi: ExtensionAPI): void {
  registerBridgeLifecycle(pi);
  registerNvimTools(pi);
}
