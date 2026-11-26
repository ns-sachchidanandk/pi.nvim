/**
 * Agent tools that call back into Neovim over the shared socket.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { state } from "./state.ts";

function errorContent(text: string) {
  return { content: [{ type: "text", text }], isError: true };
}

function okContent(data: any) {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

export function registerNvimTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "get_latest_selection",
    label: "Get Latest Selection",
    description:
      "Get the most recent text selection that the user made in Neovim, " +
      "including the file path, line range, and selected text. Use this when " +
      "the user refers to 'this' or 'the selection' and you need the exact " +
      "code they are looking at.",
    parameters: Type.Object({}),
    async execute() {
      if (!state.latestSelection) {
        return {
          content: [
            { type: "text", text: "No selection available from Neovim yet." },
          ],
        };
      }
      const s = state.latestSelection;
      return okContent({
        path: s.path,
        lineStart: s.lineStart,
        lineEnd: s.lineEnd,
        text: s.text,
      });
    },
  });

  pi.registerTool({
    name: "get_nvim_state",
    label: "Get Neovim State",
    description:
      "Query the linked Neovim instance for its current state: the working " +
      "directory, the active buffer, and all open buffers (name, filetype, " +
      "modified). Use this to understand what the user has open in their editor.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal) {
      if (!state.peer) {
        return errorContent(
          "Neovim is not linked. Use :PiLink in Neovim after starting pi.",
        );
      }
      try {
        const data = await state.peer.proto.request("get_nvim_state", {});
        return okContent(data);
      } catch (err: any) {
        return errorContent(
          `Failed to query Neovim: ${String(err?.message || err)}`,
        );
      }
    },
  });

  pi.registerTool({
    name: "get_diagnostics",
    label: "Get Neovim Diagnostics",
    description:
      "Get LSP diagnostics currently reported in the linked Neovim instance " +
      "(file, severity, message, source, line, column). Use this to find " +
      "errors/warnings the user sees in their editor.",
    parameters: Type.Object({
      path: Type.Optional(
        Type.String({
          description: "Optional file path to filter diagnostics by.",
        }),
      ),
    }),
    async execute(_id, params, _signal) {
      if (!state.peer) {
        return errorContent("Neovim is not linked.");
      }
      try {
        const data: any = await state.peer.proto.request("get_diagnostics", {});
        let diags = data?.diagnostics || [];
        if (params.path) {
          diags = diags.filter((d: any) => d.file === params.path);
        }
        return okContent({ diagnostics: diags });
      } catch (err: any) {
        return errorContent(
          `Failed to query Neovim diagnostics: ${String(err?.message || err)}`,
        );
      }
    },
  });

  pi.registerTool({
    name: "open_in_nvim",
    label: "Open in Neovim",
    description:
      "Open a file in the linked Neovim instance, optionally jumping to a " +
      "specific line and column. Use this to show the user a file or location " +
      "you are working on so they can see it in their editor.",
    parameters: Type.Object({
      path: Type.String({
        description: "Absolute or cwd-relative file path to open.",
      }),
      line: Type.Optional(
        Type.Number({ description: "Line number to jump to (1-indexed)." }),
      ),
      column: Type.Optional(
        Type.Number({ description: "Column number to jump to (1-indexed)." }),
      ),
    }),
    async execute(_id, params, _signal) {
      if (!state.peer) {
        return errorContent("Neovim is not linked.");
      }
      try {
        await state.peer.proto.request("open_in_nvim", {
          path: params.path,
          line: params.line,
          column: params.column,
        });
        return okContent({ success: true, path: params.path });
      } catch (err: any) {
        return errorContent(
          `Failed to open in Neovim: ${String(err?.message || err)}`,
        );
      }
    },
  });
}
