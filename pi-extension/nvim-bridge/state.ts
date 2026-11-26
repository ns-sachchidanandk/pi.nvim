/**
 * Shared mutable session state for the nvim-bridge extension.
 *
 * All modules read and write the same singleton so the socket server, the
 * nvim -> pi handlers, and the pi -> nvim tools observe one session.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Server, Socket } from "node:net";
import type { ProtoConn } from "./protocol.ts";

export interface SelectionState {
  path: string;
  text: string;
  lineStart: number;
  lineEnd: number;
}

export interface Peer {
  socket: Socket;
  proto: ProtoConn;
  role: "nvim" | null;
  pid: number | null;
}

export interface BridgeState {
  server: Server | null;
  sockPath: string | null;
  metaPath: string | null; // null in embedded mode (PI_NVIM_SOCK set)
  ctx: ExtensionContext | null;
  peer: Peer | null;
  latestSelection: SelectionState | null;
  cwd: string;
}

export const state: BridgeState = {
  server: null,
  sockPath: null,
  metaPath: null,
  ctx: null,
  peer: null,
  latestSelection: null,
  cwd: process.cwd(),
};
