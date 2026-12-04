import { locateDeclarationLine } from "../block-line.js";
import type { EditorSettings, MapEditorSource, SourceFileDocument } from "../map-source.js";

/** Message the viewer posts to its parent to ask for one block's file. */
export const SOURCE_REQUEST_MESSAGE = "lightwell:source-request";
/** The page's answer: `{ id, path, content }`, or `{ id, error }` (`bytes` too for `too-large`). */
export const SOURCE_RESPONSE_MESSAGE = "lightwell:source";
/** The page says its files can be read now, after it answered `starting`. */
export const SOURCE_READY_MESSAGE = "lightwell:source-ready";

/** The most file text the viewer accepts from a page. */
export const MAX_SOURCE_CHARACTERS = 1_048_576;

/** What the viewer knows about a block that has a file. */
export interface HandedSourceBlock {
  readonly path: string;
  readonly label: string;
}

export interface HandedEditorOptions {
  readonly post: (message: unknown) => void;
  readonly blockFor: (blockId: string) => HandedSourceBlock | null;
  /** How long to wait for the page to answer one request. */
  readonly answerTimeoutMs?: number;
  /** How long to wait before asking again after the page says it is starting. */
  readonly retryMs?: number;
  /** How long the page may keep saying it is starting. */
  readonly startingTimeoutMs?: number;
}

export interface HandedEditor {
  readonly editor: MapEditorSource;
  /** Feed every trusted message the viewer receives; returns true when the message was a source message. */
  receive(data: unknown): boolean;
}

type Answer =
  | { readonly kind: "source"; readonly path: string; readonly content: string }
  | { readonly kind: "error"; readonly error: string; readonly bytes: number | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAnswer(data: Record<string, unknown>): Answer | null {
  if (typeof data.error === "string") {
    return { kind: "error", error: data.error, bytes: typeof data.bytes === "number" ? data.bytes : null };
  }
  if (typeof data.path === "string" && typeof data.content === "string") {
    return { kind: "source", path: data.path, content: data.content };
  }
  return null;
}

function describeFailure(answer: Extract<Answer, { kind: "error" }>): string {
  switch (answer.error) {
    case "too-large":
      return answer.bytes === null
        ? "This file is too large to show here."
        : `This file is ${Math.ceil(answer.bytes / 1024)} KB, too large to show here.`;
    case "binary":
      return "This file is not text, so it is not shown here.";
    case "starting":
      return "The sandbox is still starting.";
    case "outside-root":
      return "This file is outside the project folder, so it is not shown.";
    case "not-found":
      return "This file is not in the project folder.";
    default:
      return `Could not read this file: ${answer.error}`;
  }
}

const NO_EDITOR_SETTINGS: EditorSettings = { commandTemplate: null };

/**
 * A read-only editor source for a viewer embedded in a page. It asks the page for each file with
 * a message and waits for the answer; it never reads a file or fetches anything itself.
 */
export function createHandedEditorSource(options: HandedEditorOptions): HandedEditor {
  const answerTimeoutMs = options.answerTimeoutMs ?? 20_000;
  const retryMs = options.retryMs ?? 1_500;
  const startingTimeoutMs = options.startingTimeoutMs ?? 180_000;
  const waiting = new Map<number, (answer: Answer) => void>();
  const readyWaiters = new Set<() => void>();
  let sequence = 0;

  const ask = (blockId: string, path: string): Promise<Answer> => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error("The page did not send this file."));
    }, answerTimeoutMs);
    waiting.set(id, (answer) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(answer);
    });
    options.post({ type: SOURCE_REQUEST_MESSAGE, id, blockId, path });
  });

  const pause = (): Promise<void> => new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      readyWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, retryMs);
    readyWaiters.add(done);
  });

  const editor: MapEditorSource = {
    readOnly: true,
    openOnSelect: true,
    async definitions() {
      return [];
    },
    async inspectBlock(_workspaceId, blockId): Promise<SourceFileDocument> {
      const block = options.blockFor(blockId);
      if (block === null) throw new Error("This block has no source file.");
      const deadline = Date.now() + startingTimeoutMs;
      for (;;) {
        const answer = await ask(blockId, block.path);
        if (answer.kind === "source") {
          if (answer.content.length > MAX_SOURCE_CHARACTERS) throw new Error("This file is too large to show here.");
          return { path: answer.path, content: answer.content, line: locateDeclarationLine(answer.content, block.label), column: 1 };
        }
        if (answer.error !== "starting" || Date.now() >= deadline) throw new Error(describeFailure(answer));
        await pause();
      }
    },
    async openBlock() {
      // There is no local editor to open in a framed viewer.
    },
    async loadSettings() {
      return NO_EDITOR_SETTINGS;
    },
    async saveSettings() {
      return NO_EDITOR_SETTINGS;
    },
    async listPresets() {
      return [];
    },
  };

  return {
    editor,
    receive(data) {
      if (!isRecord(data)) return false;
      if (data.type === SOURCE_READY_MESSAGE) {
        for (const wake of [...readyWaiters]) wake();
        return true;
      }
      if (data.type !== SOURCE_RESPONSE_MESSAGE) return false;
      const resolve = typeof data.id === "number" ? waiting.get(data.id) : undefined;
      const answer = parseAnswer(data);
      if (resolve !== undefined && answer !== null) resolve(answer);
      return true;
    },
  };
}
