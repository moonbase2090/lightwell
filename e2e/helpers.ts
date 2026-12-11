import { test as base, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BlockDiffDocument, CommitChanges, CommitSummary, ResolvedCommitRange, SourceFileDocument, SourceDefinition } from "../src/map-source.js";

// ---------------------------------------------------------------------------
// Console / pageerror gate
// ---------------------------------------------------------------------------
// Every spec goes through this fixture. Any console `error` message or
// uncaught page error fails the test at teardown.
//
// Allowlist: intentionally EMPTY. No benign console errors were observed in
// the fixture or mocked builds. Add an entry only with a comment naming the
// exact message and why it is benign.
const CONSOLE_ERROR_ALLOWLIST: readonly RegExp[] = [];

export const test = base.extend<{ consoleGate: void }>({
  consoleGate: [
    async ({ page }, use) => {
      const failures: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() !== "error") return;
        const text = msg.text();
        if (CONSOLE_ERROR_ALLOWLIST.some((re) => re.test(text))) return;
        failures.push(`console.error: ${text}`);
      });
      page.on("pageerror", (err) => {
        const text = String(err);
        if (CONSOLE_ERROR_ALLOWLIST.some((re) => re.test(text))) return;
        failures.push(`pageerror: ${text}`);
      });
      await use();
      expect(failures, `console/page errors during test:\n${failures.join("\n")}`).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

// ---------------------------------------------------------------------------
// Web (fixture) navigation
// ---------------------------------------------------------------------------
type TestMapView = "atlas" | "modules";
type PickerOutcome = { readonly kind: "error"; readonly message: string } | { readonly kind: "cancelled" };

async function chooseTestMapView(page: Page, view: TestMapView): Promise<void> {
  if (view === "atlas") return;
  await page.getByRole("group", { name: "Map view" }).first().getByRole("button", { name: "Modules" }).click();
}

export async function gotoWeb(page: Page, view: TestMapView = "modules"): Promise<void> {
  await page.goto("/");
  // The fixture build always offers Prismattyc and Scorecard.
  await expect(page.getByLabel("Project summary")).toBeVisible();
  await chooseTestMapView(page, view);
}

// ---------------------------------------------------------------------------
// IPC (mocked Tauri) navigation
// ---------------------------------------------------------------------------
// Captures come from e2e/fixtures/captures.json (real lightwell-core output;
// see e2e/README.md). The invoke handler replicates the mechanism of
// `mockIPC` from @tauri-apps/api/mocks (v2.12): it installs
// `window.__TAURI_INTERNALS__.invoke` before any app script runs via
// addInitScript, so `isTauri()` is true and src/main.tsx picks the desktop
// (Tauri) map source. Commands are answered from the captures.
const CAPTURES_JSON = readFileSync(
  fileURLToPath(new URL("./fixtures/captures.json", import.meta.url)),
  "utf8",
);

export async function gotoIpc(page: Page, overrides: {
  readonly picker?: PickerOutcome;
  readonly workspaces?: readonly { readonly id: string; readonly label: string }[];
  readonly maps?: Readonly<Record<string, unknown>>;
  readonly sources?: Readonly<Record<string, SourceFileDocument>>;
  readonly definitions?: readonly SourceDefinition[];
  readonly definitionDelayMs?: number;
  readonly sourceDelays?: Readonly<Record<string, number>>;
  readonly changes?: CommitChanges;
  readonly commits?: readonly CommitSummary[];
  readonly ranges?: Readonly<Record<string, ResolvedCommitRange | string>>;
  readonly diff?: BlockDiffDocument;
} = {}, view: TestMapView = "modules"): Promise<void> {
  await page.route("**/__lw-captures.json", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...JSON.parse(CAPTURES_JSON), ...overrides }) }),
  );
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const callbacks = new Map<number, (data: unknown) => void>();
    const eventHandlers = new Map<string, (data: unknown) => void>();
    let capsPromise: Promise<Record<string, unknown>> | undefined;
    const loadCaps = () => {
      capsPromise ??= fetch("/__lw-captures.json").then((r) => r.json());
      return capsPromise;
    };
    w.__LW_REFRESH_DEFINITIONS__ = async (workspaceId: string, definitions: readonly SourceDefinition[]) => {
      const caps = await loadCaps();
      caps.definitions = definitions;
      const maps = caps.maps;
      if (typeof maps !== "object" || maps === null) throw new Error("Missing fixture maps.");
      const handler = eventHandlers.get("workspace-map-changed");
      if (handler === undefined) throw new Error("The map subscription is missing.");
      handler({ event: "workspace-map-changed", id: 1, payload: { workspaceId, document: Reflect.get(maps, workspaceId) } });
    };
    // The desktop app keeps feature groups in `.lightwell/groups.json`; the mock keeps them here.
    const groupsState: { features: Record<string, unknown>[]; groups: { id: string; label: string; featureIds: string[] }[] } = { features: [], groups: [] };
    w.__LW_FAIL_FEATURE_SAVE__ = undefined;
    const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
    const uniqueId = (prefix: string, label: string, taken: string[]) => {
      let id = `${prefix}:${slug(label)}`;
      for (let n = 2; taken.includes(id); n += 1) id = `${prefix}:${slug(label)}-${n}`;
      return id;
    };
    const featureGroupsCommand = (cmd: string, args: Record<string, unknown>, doc: { facts: { blocks: { id: string; fingerprint: string; sourcePath: string | null }[] }; annotations: Record<string, unknown> }) => {
      if (cmd === "create_feature_group") {
        const label = String(args.label ?? "").trim().replace(/\s+/g, " ");
        if (label === "") throw "Give the group a name.";
        groupsState.groups.push({ id: uniqueId("group", label, groupsState.groups.map((g) => g.id)), label, featureIds: [] });
      } else if (cmd === "rename_feature_group") {
        const group = groupsState.groups.find((g) => g.id === args.groupId);
        if (!group) throw `No feature group has the ID ${String(args.groupId)}.`;
        group.label = String(args.label);
      } else if (cmd === "delete_feature_group") {
        const index = groupsState.groups.findIndex((g) => g.id === args.groupId);
        if (index < 0) throw `No feature group has the ID ${String(args.groupId)}.`;
        const [removed] = groupsState.groups.splice(index, 1);
        for (const id of removed.featureIds) {
          if (!groupsState.groups.some((g) => g.featureIds.includes(id))) groupsState.features = groupsState.features.filter((f) => f.id !== id);
        }
      } else if (cmd === "save_workspace_feature") {
        if (w.__LW_FAIL_FEATURE_SAVE__) throw String(w.__LW_FAIL_FEATURE_SAVE__);
        const input = args.feature as { id: string | null; groupId: string; label: string; description: string; status: string; memberIds: string[] };
        w.__LW_FEATURE_INPUT__ = input;
        const members = input.memberIds.map((id) => doc.facts.blocks.find((b) => b.id === id) ?? (() => { throw `The workspace map has no block with the ID ${id}.`; })());
        const id = input.id ?? uniqueId("feature", input.label, groupsState.features.map((f) => String(f.id)));
        const entry = {
          id, label: input.label.trim(), description: input.description, kind: "FEATURE", status: input.status, memberIds: input.memberIds,
          pathLabel: members[0]?.sourcePath ?? "", sourceFingerprints: Object.fromEntries(members.map((b) => [b.id, b.fingerprint])),
        };
        const at = groupsState.features.findIndex((f) => f.id === id);
        if (at >= 0) groupsState.features[at] = entry; else groupsState.features.push(entry);
        for (const group of groupsState.groups) group.featureIds = group.featureIds.filter((f) => f !== id);
        groupsState.groups.find((g) => g.id === input.groupId)?.featureIds.push(id);
      } else {
        groupsState.features = groupsState.features.filter((f) => f.id !== args.featureId);
        for (const group of groupsState.groups) group.featureIds = group.featureIds.filter((f) => f !== args.featureId);
      }
      return { ...doc.annotations, features: groupsState.features, groups: groupsState.groups };
    };
    const notesState: { notes: { blockId: string; text: string; sourceFingerprint: string; author: string; updatedAt: string; stale: boolean }[] } = {
      notes: [],
    };
    // Revision the mock hands out: a note's text and fingerprint, so a changed note has a new revision.
    const noteRevisionOf = (note: { blockId: string; text: string; sourceFingerprint: string }) =>
      `rev:${note.blockId}:${note.sourceFingerprint}:${note.text}`;
    const snapshot = () => ({ kind: "ready", notes: notesState.notes.map((note) => ({ ...note, revision: noteRevisionOf(note) })) });
    // Test hook: change the first note on "disk" after the dialog has loaded it, as another process would.
    w.__LW_NOTE_DISK_EDIT__ = (text: string) => {
      if (notesState.notes[0]) notesState.notes[0].text = text;
    };
    const committedNotes = new Map<string, string>();
    let notesRevision = 0;
    let languagePackRevision = 1;
    let languagePackEntries: Array<Record<string, unknown>> = [{
      kind: "loaded",
      id: "rust",
      packVersion: "1.0.0",
      origin: "builtin",
      manifestPath: null,
      manifest: {
        schemaVersion: 1,
        id: "rust",
        packVersion: "1.0.0",
        extensions: [".rs"],
        basenames: ["Cargo.toml"],
        basenamePrefixes: [],
        monaco: { id: "rust", highlighter: "rust", byExtension: {}, byBasename: {}, byBasenamePrefix: {} },
        extractors: { source: "rust-workspace", workspace: "rust" },
        fixtures: null,
      },
    }];
    const languagePackSnapshot = () => ({
      revision: languagePackRevision,
      userPacksDirectory: "/redacted/language-packs",
      entries: languagePackEntries,
    });
    const gitStatus = (blockId: string) => {
      if (typeof w.__LW_NOTES_GIT_STATE__ === "string") return { kind: w.__LW_NOTES_GIT_STATE__ };
      return { kind: "ready", state: "modified", revision: `saved-revision-${notesRevision}`, noteChanged: committedNotes.get(blockId) !== notesState.notes.find((note) => note.blockId === blockId)?.text };
    };

    async function handle(cmd: string, args: Record<string, unknown>): Promise<unknown> {
      const caps = (await loadCaps()) as {
        picker?: PickerOutcome;
        workspaces: { id: string; label: string }[];
        maps: Record<string, unknown>;
        sources: Record<string, unknown>;
        definitions?: readonly SourceDefinition[];
        definitionDelayMs?: number;
        sourceDelays?: Record<string, number>;
        commits: { id: string }[];
        ranges?: Record<string, unknown>;
        changes: unknown;
        diff: unknown;
        presets: unknown[];
      };
      switch (cmd) {
        case "recent_workspaces":
          return caps.workspaces;
        case "load_workspace_map":
        case "watch_workspace": {
          const doc = caps.maps[String(args.path ?? args.workspacePath ?? "")];
          if (!doc) throw new Error(`unknown workspace ${String(args.path)}`);
          return doc;
        }
        case "open_workspace":
          if (caps.picker?.kind === "error") return Promise.reject(caps.picker.message);
          if (caps.picker?.kind === "cancelled") return null;
          return caps.workspaces[0];
        case "inspect_block": {
          const doc = caps.sources[String(args.blockId)];
          if (!doc) throw new Error(`no source for block ${String(args.blockId)}`);
          const delay = caps.sourceDelays?.[String(args.blockId)];
          if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
          return doc;
        }
        case "project_definitions": {
          w.__LW_DEFINITION_CALLS__ = Number(w.__LW_DEFINITION_CALLS__ ?? 0) + 1;
          if (caps.definitionDelayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, caps.definitionDelayMs));
          w.__LW_DEFINITION_COMPLETED__ = true;
          return caps.definitions ?? [];
        }
        case "open_block_in_editor":
          w.__LW_EDITOR_TARGET__ = args.blockId;
          if ((globalThis as Record<string, unknown>).__LW_FAIL_EDITOR__) {
            throw new Error("mock editor launch failure");
          }
          return undefined;
        case "load_editor_settings":
          return { commandTemplate: null };
        case "save_editor_settings":
          return args.settings ?? { commandTemplate: null };
        case "editor_template_presets":
          return caps.presets;
        case "language_pack_catalog":
        case "reload_language_packs":
          return languagePackSnapshot();
        case "install_language_pack": {
          const source = args.source;
          if (typeof source !== "object" || source === null || !("kind" in source) || !("id" in source)
            || source.kind !== "catalog" || source.id !== "demo" || args.replace !== false
            || args.workspaceId !== "workspace:prismattyc") {
            throw new Error("Invalid captured language pack install request");
          }
          w.__LW_LANGUAGE_PACK_INSTALL_INPUT__ = args;
          languagePackRevision += 1;
          languagePackEntries = [...languagePackEntries, {
            kind: "loaded",
            id: "demo",
            packVersion: "1.0.0",
            origin: "user",
            manifestPath: "/redacted/language-packs/demo/language-pack.json",
            manifest: {
              schemaVersion: 1,
              id: "demo",
              packVersion: "1.0.0",
              extensions: [".demo"],
              basenames: ["DemoFile"],
              basenamePrefixes: [],
              monaco: { id: "plaintext", highlighter: null, byExtension: {}, byBasename: {}, byBasenamePrefix: {} },
              extractors: { source: null, workspace: null },
              fixtures: null,
            },
          }];
          return languagePackSnapshot();
        }
        case "remove_language_pack":
          languagePackRevision += 1;
          languagePackEntries = languagePackEntries.filter((entry) => entry.id !== args.id || entry.origin !== "user");
          return languagePackSnapshot();
        case "open_language_packs_directory":
          return undefined;
        case "create_feature_group":
        case "rename_feature_group":
        case "delete_feature_group":
        case "save_workspace_feature":
        case "delete_workspace_feature":
          return featureGroupsCommand(cmd, args, Reflect.get(caps.maps, String(args.path)) as Parameters<typeof featureGroupsCommand>[2]);
        case "add_workspace_note":
        case "edit_workspace_note": {
          notesRevision += 1;
          const blockId = String(args.blockId);
          const text = String(args.text ?? "");
          const existing = notesState.notes.find((n) => n.blockId === blockId);
          if (existing) existing.text = text;
          else notesState.notes.push({ blockId, text, sourceFingerprint: "capture", author: "preview", updatedAt: "2026-10-25T03:00:00Z", stale: false });
          return snapshot();
        }
        case "project_notes_git_status":
          return gitStatus(String(args.blockId));
        case "commit_workspace_note": {
          if (w.__LW_FAIL_NOTE_COMMIT__) throw new Error("Signing failed. Configure Git signing and retry.");
          if (args.revision !== `saved-revision-${notesRevision}`) throw new Error("Notes changed since the last refresh.");
          const blockId = String(args.blockId);
          committedNotes.set(blockId, String(args.text));
          w.__LW_NOTE_COMMIT_INPUT__ = args;
          return { commitId: "1234567890abcdef1234567890abcdef12345678", status: gitStatus(blockId) };
        }
        case "remove_workspace_note": {
          const blockId = String(args.blockId);
          const current = notesState.notes.find((n) => n.blockId === blockId);
          if (args.expectation === "matchesRevision" && typeof args.expectedRevision === "string") {
            if (!current) throw { kind: "revisionConflict", blockId, current: { kind: "deleted" } };
            const revision = noteRevisionOf(current);
            if (revision !== args.expectedRevision) {
              throw {
                kind: "revisionConflict",
                blockId,
                current: { kind: "present", text: current.text, sourceFingerprint: current.sourceFingerprint, revision },
              };
            }
          }
          notesState.notes = notesState.notes.filter((n) => n.blockId !== blockId);
          return snapshot();
        }
        case "recent_workspace_commits":
          return caps.commits;
        case "workspace_since_commits":
          return caps.commits.filter((commit) => commit.id !== args.through);
        case "workspace_commit_range": {
          w.__LW_RANGE_INPUT__ = args;
          if (typeof args.preset !== "object" || args.preset === null || !("kind" in args.preset)) {
            throw new Error("Invalid captured range request");
          }
          const kind = args.preset.kind;
          if (typeof kind !== "string") throw new Error("Invalid captured range request");
          const response = caps.ranges?.[kind];
          if (typeof response === "string") throw new Error(response);
          if (response) return response;
          if (typeof caps.changes !== "object" || caps.changes === null || !("commit" in caps.changes)) throw new Error("Missing captured commit");
          const changes = caps.changes;
          return { commit: changes.commit, baseCommit: null, commitCount: 1, releaseTag: null };
        }
        case "workspace_commit_changes":
          w.__LW_RANGE_DIFF_INPUT__ = args;
          return caps.changes;
        case "workspace_block_diff":
        case "workspace_path_diff":
          return caps.diff;
        case "update_delivery":
          return "manual";
        case "plugin:event|listen": {
          const handler = typeof args.handler === "number" ? callbacks.get(args.handler) : undefined;
          if (handler !== undefined && typeof args.event === "string") eventHandlers.set(args.event, handler);
          // Mirror mockIPC: the listen call resolves to the handler id.
          return args.handler;
        }
        case "plugin:event|emit":
        case "plugin:event|emit_to":
          return undefined;
        case "plugin:event|unlisten":
          return undefined;
        case "plugin:updater|check":
          return null;
        default:
          // Unknown plugin commands (window, webview, etc.) resolve empty
          // rather than crashing the shell under test.
          return undefined;
      }
    }

    // isTauri() in @tauri-apps/api/core reads the `isTauri` window global,
    // not __TAURI_INTERNALS__; without it main.tsx picks the fixture source
    // and every desktop-only path (editor, history, settings) stays absent.
    w.isTauri = true;
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown>) => handle(cmd, args ?? {}),
      transformCallback: (callback: (data: unknown) => void) => {
        const id = callbacks.size + 1;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
    };
    // _unlisten in @tauri-apps/api/event calls this before the IPC unlisten.
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: (_event: string, id: number) => callbacks.delete(id),
    };
  });
  await page.goto("/");
  // With no recent workspaces there is no map to wait for: the app shows its first-run screen.
  if (overrides.workspaces?.length === 0) return;
  await expect(page.getByLabel("Project summary")).toBeVisible();
  await chooseTestMapView(page, view);
}
