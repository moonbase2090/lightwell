import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_SOURCE_CHARACTERS,
  SOURCE_READY_MESSAGE,
  SOURCE_REQUEST_MESSAGE,
  SOURCE_RESPONSE_MESSAGE,
  createHandedEditorSource,
} from "./map-sources/handed-editor.js";

interface Request { type: string; id: number; blockId: string; path: string }

function setup(options: { retryMs?: number; startingTimeoutMs?: number; answerTimeoutMs?: number } = {}) {
  const requests: Request[] = [];
  const handed = createHandedEditorSource({
    post: (message) => requests.push(message as Request),
    blockFor: (blockId) => blockId === "fn:add" ? { path: "calc/ops.py", label: "add" } : null,
    ...options,
  });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { handed, requests, tick };
}

test("a block's file comes back with the block's declaration line", async () => {
  const { handed, requests, tick } = setup();
  const pending = handed.editor.inspectBlock("handed", "fn:add");
  await tick();
  assert.equal(requests[0]?.type, SOURCE_REQUEST_MESSAGE);
  assert.equal(requests[0]?.path, "calc/ops.py");
  handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: requests[0]?.id, path: "calc/ops.py", content: "import x\n\ndef add(a, b):\n    return a + b\n" });
  assert.deepEqual(await pending, { path: "calc/ops.py", content: "import x\n\ndef add(a, b):\n    return a + b\n", line: 3, column: 1 });
});

test("a block with no file is refused without asking the page", async () => {
  const { handed, requests } = setup();
  await assert.rejects(handed.editor.inspectBlock("handed", "workspace:x"), /no source file/);
  assert.deepEqual(requests, []);
});

test("an answer for another request does not satisfy this one", async () => {
  const { handed, requests, tick } = setup({ answerTimeoutMs: 40 });
  const pending = handed.editor.inspectBlock("handed", "fn:add");
  await tick();
  handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: (requests[0]?.id ?? 0) + 99, path: "p", content: "x" });
  await assert.rejects(pending, /did not send/);
});

test("too-large, binary and other errors read as one line each", async () => {
  for (const [answer, message] of [
    [{ error: "too-large", bytes: 600000 }, /586 KB, too large/],
    [{ error: "binary" }, /not text/],
    [{ error: "outside-root" }, /outside the project folder/],
    [{ error: "not-found" }, /not in the project folder/],
    [{ error: "kernel-panic" }, /Could not read this file: kernel-panic/],
  ] as const) {
    const { handed, requests, tick } = setup();
    const pending = handed.editor.inspectBlock("handed", "fn:add");
    await tick();
    handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: requests[0]?.id, ...answer });
    await assert.rejects(pending, message);
  }
});

test("a page that is still starting is asked again, and the file shows once it is ready", async () => {
  const { handed, requests, tick } = setup({ retryMs: 10_000 });
  const pending = handed.editor.inspectBlock("handed", "fn:add");
  await tick();
  handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: requests[0]?.id, error: "starting" });
  await tick();
  assert.equal(requests.length, 1);

  handed.receive({ type: SOURCE_READY_MESSAGE });
  await tick();
  assert.equal(requests.length, 2);
  handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: requests[1]?.id, path: "calc/ops.py", content: "def add():\n  pass\n" });
  assert.equal((await pending).line, 1);
});

test("a page that stays starting past the limit gives up with a message", async () => {
  const requests: Request[] = [];
  const handed: ReturnType<typeof createHandedEditorSource> = createHandedEditorSource({
    post: (message) => {
      const request = message as Request;
      requests.push(request);
      queueMicrotask(() => handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: request.id, error: "starting" }));
    },
    blockFor: () => ({ path: "calc/ops.py", label: "add" }),
    retryMs: 1,
    startingTimeoutMs: 30,
  });
  await assert.rejects(handed.editor.inspectBlock("handed", "fn:add"), /still starting/);
  assert.ok(requests.length >= 2, "the page was asked again before the viewer gave up");
});

test("a file over the size the viewer accepts is refused", async () => {
  const { handed, requests, tick } = setup();
  const pending = handed.editor.inspectBlock("handed", "fn:add");
  await tick();
  handed.receive({ type: SOURCE_RESPONSE_MESSAGE, id: requests[0]?.id, path: "calc/ops.py", content: "x".repeat(MAX_SOURCE_CHARACTERS + 1) });
  await assert.rejects(pending, /too large/);
});

test("the framed editor reads only: no definitions, nothing to open, no stored settings", async () => {
  const { handed } = setup();
  assert.equal(handed.editor.readOnly, true);
  assert.deepEqual(await handed.editor.definitions("handed"), []);
  assert.deepEqual(await handed.editor.listPresets(), []);
  assert.deepEqual(await handed.editor.saveSettings({ commandTemplate: "vim {file}" }), { commandTemplate: null });
});

test("messages that are not source messages are left for the map source", () => {
  const { handed } = setup();
  assert.equal(handed.receive({ type: "lightwell:map", facts: {} }), false);
  assert.equal(handed.receive(null), false);
  assert.equal(handed.receive({ type: SOURCE_READY_MESSAGE }), true);
});
