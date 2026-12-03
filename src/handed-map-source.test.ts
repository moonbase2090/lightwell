import assert from "node:assert/strict";
import { test } from "node:test";
import scorecardAnnotations from "../maps/scorecard.annotations.json";
import scorecardFacts from "../maps/scorecard.facts.json";
import type { MapSourceDocument } from "./map-source.js";
import {
  HANDED_MAP_ID,
  HANDED_MAP_MESSAGE,
  HANDED_READY_MESSAGE,
  createHandedMapSource,
  handedMapHostForWindow,
  parseHandedMessage,
  type HandedMapHost,
} from "./map-sources/handed.js";
import { SOURCE_READY_MESSAGE, SOURCE_REQUEST_MESSAGE, SOURCE_RESPONSE_MESSAGE } from "./map-sources/handed-editor.js";
import { parseAnnotationOverlay, parseFactMap, resolveMap } from "./schema.js";

function fakeHost() {
  let deliver: (data: unknown, trusted: boolean) => void = () => {};
  let ready = 0;
  const posted: unknown[] = [];
  const host: HandedMapHost = {
    listen(onMessage) {
      deliver = onMessage;
      return () => {};
    },
    announceReady() {
      ready += 1;
    },
    post(message) {
      posted.push(message);
    },
  };
  return { host, posted, send: (data: unknown, trusted = true) => deliver(data, trusted), readyCount: () => ready };
}

const mapMessage = { type: HANDED_MAP_MESSAGE, facts: scorecardFacts, annotations: scorecardAnnotations };

test("the viewer announces itself once and lists no map until one is handed in", async () => {
  const { host, send, readyCount } = fakeHost();
  const source = createHandedMapSource(host);
  assert.equal(readyCount(), 1);

  let listed = false;
  const pending = source.listMaps().then((entries) => { listed = true; return entries; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(listed, false);

  send(mapMessage);
  assert.deepEqual((await pending).map((entry) => entry.id), [HANDED_MAP_ID]);
});

test("a handed map loads and parses as the viewer's own map", async () => {
  const { host, send } = fakeHost();
  const source = createHandedMapSource(host);
  send(mapMessage);
  const document = await source.loadMap(HANDED_MAP_ID);
  const map = resolveMap(parseFactMap(document.facts), parseAnnotationOverlay(document.annotations));
  assert.equal(map.facts.project.name, "Scorecard");
});

test("a message from an untrusted sender, or one that is not a map, is ignored", async () => {
  const { host, send } = fakeHost();
  const source = createHandedMapSource(host);
  send(mapMessage, false);
  send({ type: "something-else", facts: scorecardFacts });
  send("lightwell:map");
  send(null);
  send({ type: HANDED_MAP_MESSAGE });
  let loaded = false;
  void source.loadMap(HANDED_MAP_ID).then(() => { loaded = true; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(loaded, false);
});

test("a later message replaces the map and reaches a watcher until it stops watching", async () => {
  const { host, send } = fakeHost();
  const source = createHandedMapSource(host);
  send(mapMessage);
  await source.loadMap(HANDED_MAP_ID);
  const seen: MapSourceDocument[] = [];
  assert.ok(source.watchMap);
  const stop = await source.watchMap(HANDED_MAP_ID, (document) => seen.push(document), () => {});

  const next = { ...scorecardFacts, project: { ...scorecardFacts.project, name: "Renamed" } };
  send({ type: HANDED_MAP_MESSAGE, facts: next, annotations: scorecardAnnotations });
  assert.equal(seen.length, 1);
  assert.equal(parseFactMap(seen[0]?.facts).project.name, "Renamed");
  assert.equal(parseFactMap((await source.loadMap(HANDED_MAP_ID)).facts).project.name, "Renamed");

  stop();
  send(mapMessage);
  assert.equal(seen.length, 1);
});

test("a map handed in between loading and watching still reaches the watcher", async () => {
  const { host, send } = fakeHost();
  const source = createHandedMapSource(host);
  send({ type: HANDED_MAP_MESSAGE, facts: { nope: true } });
  const first = await source.loadMap(HANDED_MAP_ID);
  assert.throws(() => parseFactMap(first.facts));

  send(mapMessage);
  const seen: MapSourceDocument[] = [];
  assert.ok(source.watchMap);
  await source.watchMap(HANDED_MAP_ID, (document) => seen.push(document), () => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(seen.length, 1);
  assert.equal(parseFactMap(seen[0]?.facts).project.name, "Scorecard");
});

test("facts handed in alone get an empty notes overlay that the viewer accepts", () => {
  const document = parseHandedMessage({ type: HANDED_MAP_MESSAGE, facts: scorecardFacts });
  assert.ok(document);
  const overlay = parseAnnotationOverlay(document.annotations);
  assert.equal(overlay.projectId, scorecardFacts.project.id);
  assert.deepEqual(overlay.blocks, {});
  assert.equal(resolveMap(parseFactMap(document.facts), overlay).facts.project.name, "Scorecard");
});

test("a map the viewer cannot parse still reaches it, so the viewer can say why", () => {
  const document = parseHandedMessage({ type: HANDED_MAP_MESSAGE, facts: { nope: true } });
  assert.ok(document);
  assert.throws(() => parseFactMap(document.facts));
});

test("an unknown map id is refused", async () => {
  const { host } = fakeHost();
  const source = createHandedMapSource(host);
  await assert.rejects(source.loadMap("other"), /not available in this viewer/);
  assert.ok(source.watchMap);
  await assert.rejects(source.watchMap("other", () => {}, () => {}), /not available in this viewer/);
});

interface FakeWindow {
  location: { search: string };
  parent: unknown;
  opener: unknown;
  addEventListener(type: string, fn: (event: unknown) => void): void;
  removeEventListener(type: string, fn: (event: unknown) => void): void;
}

function fakeWindows(search: string) {
  const posted: Array<{ message: unknown; origin: string }> = [];
  const parent = { postMessage: (message: unknown, origin: string) => posted.push({ message, origin }) };
  const stranger = {};
  let handler: (event: unknown) => void = () => {};
  const win: FakeWindow = {
    location: { search },
    parent,
    opener: null,
    addEventListener: (_type, fn) => { handler = fn; },
    removeEventListener: () => {},
  };
  const deliver = (source: unknown, origin: string) => {
    const trusted: boolean[] = [];
    handledHost.listen((_data, ok) => trusted.push(ok));
    handler({ source, origin, data: {} });
    return trusted[0];
  };
  const handledHost = handedMapHostForWindow(win as unknown as Window);
  return { win, parent, stranger, posted, deliver, host: handledHost };
}

test("only the framing page or the viewer's own window may hand in a map", () => {
  const { win, parent, stranger, deliver } = fakeWindows("");
  assert.equal(deliver(parent, "https://try.example"), true);
  assert.equal(deliver(win, "null"), true);
  assert.equal(deliver(stranger, "https://try.example"), false);
});

test("a pinned parent origin rejects the framing page from any other origin", () => {
  const { parent, deliver } = fakeWindows("?parentOrigin=https%3A%2F%2Ftry.example");
  assert.equal(deliver(parent, "https://try.example"), true);
  assert.equal(deliver(parent, "https://evil.example"), false);
});

test("the viewer has no editor until the page offers its files", async () => {
  const { host, send } = fakeHost();
  const source = createHandedMapSource(host);
  const editorNow = () => source.editor;
  send(mapMessage);
  assert.equal(editorNow(), undefined);
  send({ ...mapMessage, source: true });
  const editor = editorNow();
  assert.ok(editor);
  assert.equal(editor.readOnly, true);
});

test("a source-ready message offers the files later and tells a watcher to redraw", async () => {
  const { host, send } = fakeHost();
  const source = createHandedMapSource(host);
  send(mapMessage);
  await source.loadMap(HANDED_MAP_ID);
  const seen: MapSourceDocument[] = [];
  assert.ok(source.watchMap);
  await source.watchMap(HANDED_MAP_ID, (document) => seen.push(document), () => {});
  const editorNow = () => source.editor;
  assert.equal(editorNow(), undefined);
  send({ type: SOURCE_READY_MESSAGE });
  assert.ok(editorNow());
  assert.equal(seen.length, 1);
});

test("a block's file is requested from the page with the path in the facts, and a source message from an untrusted sender is ignored", async () => {
  const { host, posted, send } = fakeHost();
  const source = createHandedMapSource(host);
  send({ ...mapMessage, source: true });
  const block = (scorecardFacts.blocks as Array<{ id: string; sourcePath: string | null }>).find((candidate) => candidate.sourcePath !== null);
  assert.ok(block?.sourcePath);
  assert.ok(source.editor);
  const pending = source.editor.inspectBlock(HANDED_MAP_ID, block.id);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const request = posted[0] as { type: string; id: number; blockId: string; path: string };
  assert.equal(request.type, SOURCE_REQUEST_MESSAGE);
  assert.equal(request.blockId, block.id);
  assert.equal(request.path, block.sourcePath);

  send({ type: SOURCE_RESPONSE_MESSAGE, id: request.id, path: "forged", content: "evil" }, false);
  send({ type: SOURCE_RESPONSE_MESSAGE, id: request.id, path: block.sourcePath, content: "fn real() {}\n" });
  const document = await pending;
  assert.equal(document.path, block.sourcePath);
  assert.equal(document.content, "fn real() {}\n");
});

test("the ready signal goes to the framing page, to the pinned origin when there is one", () => {
  const open = fakeWindows("");
  open.host.announceReady();
  assert.deepEqual(open.posted, [{ message: { type: HANDED_READY_MESSAGE }, origin: "*" }]);

  const pinned = fakeWindows("?parentOrigin=https%3A%2F%2Ftry.example");
  pinned.host.announceReady();
  assert.deepEqual(pinned.posted, [{ message: { type: HANDED_READY_MESSAGE }, origin: "https://try.example" }]);
});
