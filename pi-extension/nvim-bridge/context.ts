/**
 * Helpers that push Neovim context into pi and format file references.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { state } from "./state.ts";

export function pushContext(pi: ExtensionAPI, text: string): void {
  if (pi && typeof (pi as any).sendMessage === "function") {
    (pi as any).sendMessage(
      {
        customType: "nvim-bridge",
        content: text,
        display: true,
      },
      { deliverAs: "nextTurn" },
    );
  }
}

export function prefillEditor(text: string): void {
  const ctx = state.ctx;
  if (!ctx || ctx.mode !== "tui") return;
  try {
    const existing = (ctx.ui as any).getEditorText?.() ?? "";
    if (existing && existing.trim().length > 0) {
      (ctx.ui as any).setEditorText?.(
        existing.replace(/\s*$/, "") + " " + text + " ",
      );
    } else {
      (ctx.ui as any).setEditorText?.(text + " ");
    }
  } catch {
    /* ignore */
  }
}

export function fileRef(
  path: string,
  lineStart?: number,
  lineEnd?: number,
): string {
  const cwd = state.cwd;
  let display = path;
  if (path.startsWith(cwd + "/")) {
    display = path.slice(cwd.length + 1);
  } else if (path.startsWith(cwd)) {
    display = path.slice(cwd.length);
  }
  if (lineStart != null && lineEnd != null && lineStart === lineEnd) {
    return `${display}:${lineStart}`;
  }
  if (lineStart != null && lineEnd != null) {
    return `${display}:${lineStart}-${lineEnd}`;
  }
  return display;
}
