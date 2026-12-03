import type { MapSource, MapSourceDocument, MapSourceEntry } from "../map-source.js";
import { SOURCE_READY_MESSAGE, createHandedEditorSource, type HandedEditor, type HandedSourceBlock } from "./handed-editor.js";

/** Id of the one map a page hands to the viewer. */
export const HANDED_MAP_ID = "handed";
/** Message a page posts to the viewer. Carries `facts` and, optionally, `annotations` and `source: true`. Any other field is ignored. */
export const HANDED_MAP_MESSAGE = "lightwell:map";
/** Message the viewer posts to its parent page once it is listening. Carries no data. */
export const HANDED_READY_MESSAGE = "lightwell:ready";

export interface HandedMapHost {
  /** Subscribe to messages. The callback gets each message's data and whether its sender is trusted. */
  listen(onMessage: (data: unknown, trusted: boolean) => void): () => void;
  /** Tell the page that handed this viewer its map that the viewer is ready to receive one. */
  announceReady(): void;
  /** Post a message to the page that framed or opened the viewer. */
  post(message: unknown): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An overlay with no notes, for a page that hands in facts alone. */
function emptyAnnotations(facts: unknown): unknown {
  if (!isRecord(facts) || !isRecord(facts.project) || typeof facts.project.id !== "string") return undefined;
  return { schemaVersion: 1, projectId: facts.project.id, blocks: {}, features: [], groups: [] };
}

/**
 * Read one posted message. Returns null for any message that is not a map handoff.
 * The facts and annotations are passed on untouched; the viewer validates them when it loads the map.
 */
export function parseHandedMessage(data: unknown): MapSourceDocument | null {
  if (!isRecord(data) || data.type !== HANDED_MAP_MESSAGE || !("facts" in data)) return null;
  return {
    facts: data.facts,
    annotations: data.annotations === undefined ? emptyAnnotations(data.facts) : data.annotations,
  };
}

const sourceBlocksByFacts = new WeakMap<object, ReadonlyMap<string, HandedSourceBlock>>();

/** The blocks of a facts object that have a source file, by id. */
function sourceBlocks(facts: unknown): ReadonlyMap<string, HandedSourceBlock> {
  if (!isRecord(facts) || !Array.isArray(facts.blocks)) return new Map();
  const known = sourceBlocksByFacts.get(facts);
  if (known !== undefined) return known;
  const blocks = new Map<string, HandedSourceBlock>();
  for (const block of facts.blocks as unknown[]) {
    if (isRecord(block) && typeof block.id === "string" && typeof block.label === "string"
      && typeof block.sourcePath === "string" && block.sourcePath !== "") {
      blocks.set(block.id, { path: block.sourcePath, label: block.label });
    }
  }
  sourceBlocksByFacts.set(facts, blocks);
  return blocks;
}

/**
 * A map source for a viewer embedded in another page. The page posts the map; the viewer never
 * fetches one. Later messages replace the map, so the page can keep it live.
 *
 * A page that can read the project's files says so with `source: true` on a map message, or with a
 * `lightwell:source-ready` message. The viewer then asks it for each block's file (see handed-editor.ts).
 */
export function createHandedMapSource(host: HandedMapHost): MapSource {
  let current: MapSourceDocument | null = null;
  // The map the viewer last loaded, so a map that arrives before it starts watching is not lost.
  let loaded: MapSourceDocument | null = null;
  const watchers = new Set<(document: MapSourceDocument) => void>();
  const waiting: Array<(document: MapSourceDocument) => void> = [];
  let sourceOffered = false;
  const source: HandedEditor = createHandedEditorSource({
    post: (message) => host.post(message),
    blockFor: (blockId) => sourceBlocks(current?.facts).get(blockId) ?? null,
  });
  const offerSource = () => {
    if (sourceOffered) return;
    sourceOffered = true;
    // Let the viewer pick up the editor it did not have when it last drew.
    if (current !== null) for (const watcher of watchers) watcher(current);
  };

  host.listen((data, trusted) => {
    if (!trusted) return;
    if (source.receive(data)) {
      if (isRecord(data) && data.type === SOURCE_READY_MESSAGE) offerSource();
      return;
    }
    const document = parseHandedMessage(data);
    if (document === null) return;
    current = document;
    if (isRecord(data) && data.source === true) sourceOffered = true;
    for (const resolve of waiting.splice(0)) resolve(document);
    for (const watcher of watchers) watcher(document);
  });

  const handed = (): Promise<MapSourceDocument> => current === null
    ? new Promise((resolve) => { waiting.push(resolve); })
    : Promise.resolve(current);
  host.announceReady();

  return {
    get editor() {
      return sourceOffered ? source.editor : undefined;
    },
    async listMaps(): Promise<readonly MapSourceEntry[]> {
      await handed();
      return [{ id: HANDED_MAP_ID, label: "Handed map" }];
    },
    async loadMap(id) {
      if (id !== HANDED_MAP_ID) throw new Error(`Map "${id}" is not available in this viewer.`);
      loaded = await handed();
      return loaded;
    },
    async watchMap(id, onChange) {
      if (id !== HANDED_MAP_ID) throw new Error(`Map "${id}" is not available in this viewer.`);
      watchers.add(onChange);
      if (current !== null && current !== loaded) {
        const missed = current;
        loaded = missed;
        queueMicrotask(() => { if (watchers.has(onChange)) onChange(missed); });
      }
      return () => { watchers.delete(onChange); };
    },
  };
}

/**
 * Wire the source to a browser window. Only the page that framed or opened the viewer (or the
 * viewer's own window) may hand it a map. `?parentOrigin=` pins the sender's origin as well.
 */
export function handedMapHostForWindow(win: Window): HandedMapHost {
  const pinned = new URLSearchParams(win.location.search).get("parentOrigin");
  const parents = [win.parent, win.opener as Window | null].filter(
    (candidate): candidate is Window => candidate !== null && candidate !== win,
  );
  return {
    listen(onMessage) {
      const handler = (event: MessageEvent) => {
        const fromSelf = event.source === win;
        const fromParent = parents.some((parent) => event.source === parent);
        const originOk = pinned === null || event.origin === pinned;
        onMessage(event.data, fromSelf || (fromParent && originOk));
      };
      win.addEventListener("message", handler);
      return () => win.removeEventListener("message", handler);
    },
    announceReady() {
      for (const parent of parents) parent.postMessage({ type: HANDED_READY_MESSAGE }, pinned ?? "*");
    },
    post(message) {
      for (const parent of parents) parent.postMessage(message, pinned ?? "*");
    },
  };
}
