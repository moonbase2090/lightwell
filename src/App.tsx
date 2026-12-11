import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Command,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  Layers3,
  Maximize2,
  Pencil,
  Plus,
  Trash2,
  Search,
  RotateCw,
  Settings2,
  StickyNote,
  Waypoints,
} from "lucide-react";
import {
  Background,
  Controls,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Viewport,
  type NodeMouseHandler,
} from "@xyflow/react";
import { isTauri } from "@tauri-apps/api/core";
import type { FeatureGroupsUpdate, FeatureInput, MapSource, MapSourceDocument, MapSourceEntry, ProjectNoteView, ProjectNotesSnapshot, ResolvedCommitRange, SourceDefinition } from "./map-source.js";
import { mapFooterText } from "./map-footer.js";
import { moduleAttributesLabel, moduleKindLabel } from "./module-language.js";
import CommitRangePicker from "./CommitRangePicker.js";
import {
  closeMapPopoutWindow,
  emitMapPopoutSync,
  isMapPopoutSearch,
  listenMapPopoutSync,
  mapPopoutShortcut,
  openMapPopoutWindow,
  workspaceFromPopoutSearch,
  type MapPopoutSync,
} from "./map-popout.js";
import EditorSettingsPanel from "./EditorSettingsPanel.js";
import UpdatePrompt from "./UpdatePrompt.js";
import { readUpdateCheck, writeUpdateCheck, type UpdateDelivery } from "./app-updates.js";
import { readTreeSelectAction, writeTreeSelectAction, type TreeSelectAction } from "./tree-select.js";
import { checkDesktopUpdate, desktopUpdateDelivery, type DesktopUpdate } from "./desktop-updates.js";
import FileExplorer, { TreeInspector } from "./FileExplorer.js";
import { resolveSourceDefinition } from "./module-definition.js";
import { blockSourceFiles } from "./block-source-files.js";
import SourceInspectorPanel, { type DiffInspectionState, type SourceInspectionState } from "./SourceInspectorPanel.js";
import type { AnnotationOverlay, DisplayBlock, DisplayFeature, DisplayNode, FactConnection, ResolvedMap } from "./model.js";
import { parseAnnotationOverlay, parseFactMap, resolveMap } from "./schema.js";
import { connectionChangesById, rollUpChanges, unmappedFiles, type BlockDiff } from "./commit-diff.js";
import {
  blockIdForCommitPath,
  commitDiffEntries,
  wrapCommitDiffIndex,
  type CommitDiffEntry,
} from "./commit-diff-summary.js";
import CommitDiffSummary from "./CommitDiffSummary.js";
import type { CommitChanges, CommitSummary } from "./map-source.js";
import { readThemePreference, resolveTheme, saveThemePreference, type ThemePreference } from "./theme.js";
import { clampTextSize, readTextSize, textSizeVars, writeTextSize, type TextSize } from "./type-scale.js";
import { readWordWrapPreference, readWordWrapShortcut, saveWordWrapPreference, saveWordWrapShortcut } from "./source-view-preferences.js";
import { FeatureDialog, GroupNameDialog } from "./FeatureGroupDialogs.js";
import ProjectNotesDialog from "./ProjectNotesDialog.js";
import { readNoteRevisionConflict } from "./notes-reload.js";
import NoteContextMenu, {
  addNoteShortcut,
  isAddNoteShortcut,
  isContextMenuKey,
  noteMenuItems,
  type NoteMenuAction,
  type NoteMenuTarget,
} from "./NoteContextMenu.js";
import Splitter from "./Splitter.js";
import BlockNodeView, { type MapNode } from "./viewer/BlockNode.js";
import {
  createCompoundLayoutClient,
  createCompoundLayoutFeature,
  type CompoundLayoutClient,
  type CompoundLayoutFeature,
} from "./viewer/compound-layout-client.js";
import {
  buildCompoundGraph,
  buildCompoundLayoutInput,
  type CompoundGraphNode,
  type OrthogonalEdge,
} from "./viewer/compound-graph.js";
import {
  CompoundGroupNode,
  CompoundSummaryNode,
  DependencyLegend,
  OrthogonalEdge as OrthogonalEdgeView,
} from "./viewer/CompoundGraphView.js";
import type { CompoundLayoutStats } from "./viewer/compound-layout.js";
import StateChartFeature from "./StateChartFeature.js";
import AtlasView from "./viewer/AtlasView.js";
import { emphasizeGraph, layoutBlocks } from "./viewer/layout.js";
import {
  DEFAULT_MAP_DEPTH,
  blocksWithinDepth,
  depthOptions,
  readMapDepth,
  subtreeDepth,
  writeMapDepth,
  type MapDepth,
  type MapDepthStorage,
} from "./map-depth.js";
import {
  buildFileTree,
  defaultExpandedIds,
  fileScopeCrumbs,
  fileTreeContainsEdges,
  fileTreeDisplayBlock,
  folderNodeId,
  folderPathFromId,
  FILE_TREE_ZOOM_DEFAULT,
  readFileTreeZoom,
  readMapView,
  readTreeOrientation,
  revealExpanded,
  rollupAlongParents,
  scopeDirectory,
  writeFileTreeZoom,
  writeMapView,
  writeTreeOrientation,
  type FileTreeNode,
  type MapView,
  type TreeOrientation,
} from "./file-tree.js";

const nodeTypes = {
  codeBlock: BlockNodeView,
  compoundGroup: CompoundGroupNode,
  compoundSummary: CompoundSummaryNode,
};
const edgeTypes = { orthogonal: OrthogonalEdgeView };
const featureColors = ["#88a8ff", "#5ed7c0", "#d19af5", "#efba78", "#80c7f2", "#f08db4", "#a8d989", "#e4cf73"];
const emptyProjectNotes: ProjectNotesSnapshot = { kind: "ready", notes: [] };

type BaseGraph = {
  readonly kind: "flat";
  readonly nodes: MapNode[];
  readonly edges: Edge[];
} | {
  readonly kind: "compound";
  readonly nodes: CompoundGraphNode[];
  readonly edges: OrthogonalEdge[];
  readonly stats: CompoundLayoutStats;
  readonly durationMs: number;
};

type MapCatalogState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly entries: readonly MapSourceEntry[] }
  | { readonly kind: "error"; readonly message: string };

type LoadedMapState =
  | { readonly kind: "loading"; readonly id: string | null }
  | {
      readonly kind: "ready";
      readonly id: string;
      readonly map: ResolvedMap;
      readonly projectNotes: ProjectNotesSnapshot;
    }
  | { readonly kind: "error"; readonly id: string; readonly message: string };

interface ConnectorPath {
  readonly d: string;
  readonly color: string;
}

function labelType(node: DisplayNode): string {
  return node.annotationKind.toLowerCase();
}

function childCount(block: DisplayBlock): number {
  return block.children.length;
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  if (typeof error === "object" && error !== null && "message" in error
    && typeof error.message === "string" && error.message.length > 0) return error.message;
  return fallback;
}

function pathLabel(block: DisplayBlock): string {
  switch (block.type) {
    case "workspace": return "Cargo workspace";
    case "crate": return block.sourcePath ?? "Cargo package";
    case "app": return block.entryPath;
    case "module": return block.sourcePath ?? block.declaredByPath;
    case "cargo_feature": return `${block.packageName} · Cargo feature`;
    default: {
      const exhaustive: never = block;
      return exhaustive;
    }
  }
}

function kindLabel(block: DisplayBlock): string {
  switch (block.type) {
    case "workspace": return "workspace root";
    case "crate": return "Cargo crate";
    case "app": return "binary entry point";
    case "module": return moduleKindLabel(block.language);
    case "cargo_feature": return "Cargo feature";
    default: {
      const exhaustive: never = block;
      return exhaustive;
    }
  }
}

function formatStatus(status: DisplayNode["status"]): string {
  switch (status) {
    case "ready": return "ready";
    case "wip": return "in progress";
    case "deprecated": return "deprecated";
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

function sameScopePath(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function popoutSyncKey(sync: {
  readonly workspaceId: string;
  readonly selectedId: string;
  readonly scopePath: readonly string[];
  readonly mapView: MapView;
  readonly orientation: TreeOrientation;
  readonly fileScope: string;
  readonly notesRevision: number;
}): string {
  return JSON.stringify([
    sync.workspaceId,
    sync.selectedId,
    sync.scopePath,
    sync.mapView,
    sync.orientation,
    sync.fileScope,
    sync.notesRevision,
  ]);
}

function mapDepthStorage(): MapDepthStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function countConnectionKinds(connections: readonly FactConnection[]): { readonly contains: number; readonly depends: number } {
  let contains = 0;
  let depends = 0;
  for (const connection of connections) {
    if (connection.kind === "contains") contains += 1;
    else depends += 1;
  }
  return { contains, depends };
}

function displayConnections(scopeId: string, blocks: readonly DisplayBlock[], connections: readonly FactConnection[]) {
  const ids = new Set(blocks.map((block) => block.id));
  const relevant = connections.filter((connection) => ids.has(connection.source) && ids.has(connection.target));
  return {
    relevant,
    contains: relevant.filter((connection) => connection.kind === "contains").length,
    depends: relevant.filter((connection) => connection.kind === "depends_on").length,
    scopeId,
  };
}

function MapSourceState({
  message,
  title,
  openWorkspace,
  opening,
  error = false,
  recent,
  onChooseRecent,
}: {
  readonly message: string;
  readonly title: string;
  readonly openWorkspace?: () => void;
  readonly opening?: boolean;
  readonly error?: boolean;
  readonly recent?: readonly { readonly id: string; readonly label: string }[];
  readonly onChooseRecent?: (id: string) => void;
}) {
  const Icon = error ? CircleAlert : Activity;
  return (
    <div className="source-state">
      <section className="source-state-card">
        <div className="workspace-glyph"><FolderOpen size={18} /></div>
        <h1>{title}</h1>
        <p role={error ? "alert" : undefined}>{message}</p>
        {recent !== undefined && recent.length > 0 && onChooseRecent !== undefined && (
          <ul className="recent-workspaces" aria-label="Recent workspaces">
            {recent.map((entry) => (
              <li key={entry.id}>
                <button type="button" onClick={() => onChooseRecent(entry.id)}>{entry.label}</button>
              </li>
            ))}
          </ul>
        )}
        {openWorkspace !== undefined && (
          <button className="open-workspace-primary" type="button" onClick={openWorkspace} disabled={opening}>
            {opening ? <Activity size={15} /> : <FolderOpen size={15} />}
            {opening ? "Opening project…" : "Choose project folder"}
          </button>
        )}
        {openWorkspace === undefined && <Icon className="source-state-status" size={15} />}
      </section>
    </div>
  );
}

function SearchResults({
  query,
  nodes,
  onChoose,
}: {
  readonly query: string;
  readonly nodes: readonly DisplayNode[];
  readonly onChoose: (node: DisplayNode) => void;
}) {
  if (query.trim().length === 0) return null;
  const term = query.trim().toLocaleLowerCase();
  const matches = nodes
    .filter((node) => `${node.label} ${node.description} ${node.virtual ? node.pathLabel : node.sourcePath ?? ""}`.toLocaleLowerCase().includes(term))
    .slice(0, 8);
  return (
    <div className="search-results" role="listbox" aria-label="Map search results">
      {matches.length === 0 ? <div className="search-empty">No matching blocks</div> : matches.map((node) => (
        <button className="search-result" key={node.id} type="button" onClick={() => onChoose(node)}>
          <span className={`result-mark result-${labelType(node)}`} />
          <span className="result-copy">
            <span className="result-title">{node.label}</span>
            <span className="result-path">{node.virtual ? node.pathLabel : node.sourcePath ?? "workspace"}</span>
          </span>
          {node.annotationState !== "missing" && <span className={`result-status status-${node.status}`}>{node.status}</span>}
        </button>
      ))}
    </div>
  );
}

function noteButtonLabel(hasNote: boolean): "Add note" | "Edit note" {
  return hasNote ? "Edit note" : "Add note";
}

/** A block's saved project note, shown with the block it belongs to. */
function BlockNoteCard({ note, onEdit }: { readonly note: ProjectNoteView; readonly onEdit?: () => void }) {
  return (
    <section className="block-note-card" aria-label="Project note">
      <div className="block-note-header">
        <span><StickyNote size={12} /> PROJECT NOTE</span>
        {onEdit !== undefined && <button type="button" className="block-note-edit" onClick={onEdit}>Edit</button>}
      </div>
      <p className="block-note-text">{note.text}</p>
      {note.stale && <div className="block-note-stale"><CircleAlert size={12} /> Code changed since this note was written.</div>}
    </section>
  );
}

function DetailsPanel({
  node,
  map,
  onOpen,
  canOpenSource,
  onSelectBlock,
  noteAction,
  onAddNote,
  note,
  onBlockContextMenu,
  onEditFeature,
}: {
  readonly node: DisplayNode;
  readonly map: ResolvedMap;
  readonly onOpen: (node: DisplayNode) => void;
  readonly canOpenSource: boolean;
  readonly onSelectBlock: (id: string) => void;
  /** Note button label for this block, or undefined when notes are unavailable. */
  readonly noteAction?: "Add note" | "Edit note";
  readonly onAddNote?: () => void;
  /** The saved project note for this block, shown above the stats. */
  readonly note?: ProjectNoteView;
  readonly onBlockContextMenu?: (block: DisplayBlock, x: number, y: number) => void;
  /** Opens the feature editor; present for a feature when feature groups can be saved. */
  readonly onEditFeature?: () => void;
}) {
  const rowMenuProps = (block: DisplayBlock) => onBlockContextMenu === undefined ? {} : {
    "aria-haspopup": "menu" as const,
    onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      onBlockContextMenu(block, event.clientX, event.clientY);
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (!isContextMenuKey(event)) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      onBlockContextMenu(block, rect.left + 12, rect.bottom);
    },
  };
  if (node.virtual) {
    const members = node.memberIds.map((id) => map.blockById.get(id)).filter((block): block is DisplayBlock => block !== undefined);
    return (
      <aside className="details-panel">
        <div className="detail-kicker"><span className="kind-dot feature-dot" /> FEATURE GROUP</div>
        <div className="detail-title-row"><h2>{node.label}</h2>{node.annotationState !== "missing" && <span className={`status-pill status-${node.status}`}>{formatStatus(node.status)}</span>}</div>
        <p className="detail-description">{node.description}</p>
        {node.annotationState === "changed" && <div className="stale-note"><CircleAlert size={14} /> Source changed since this note was written.</div>}
        <div className="detail-divider" />
        <div className="detail-section-label">CONNECTED BLOCKS <span>{members.length}</span></div>
        <div className="member-list">
          {members.map((member) => (
            <button className="member-row" key={member.id} type="button" onClick={() => { onSelectBlock(member.id); onOpen(member); }} {...rowMenuProps(member)}>
              <span className={`member-type member-${member.annotationKind.toLowerCase()}`} />
              <span>{member.label}</span>
              <ChevronRight size={13} />
            </button>
          ))}
        </div>
        <div className="detail-path"><span>GROUP</span><code>{node.pathLabel}</code></div>
        {onEditFeature !== undefined && (
          <button className="open-block-button" type="button" onClick={onEditFeature}><Pencil size={13} /> Edit feature</button>
        )}
      </aside>
    );
  }

  const incoming = map.connections.filter((connection) => connection.target === node.id).length;
  const outgoing = map.connections.filter((connection) => connection.source === node.id).length;
  const children = node.children.map((id) => map.blockById.get(id)).filter((block): block is DisplayBlock => block !== undefined);
  const changedBlocks = node.annotationState === "changed" ? 1 : 0;
  return (
    <aside className="details-panel">
      <div className="detail-kicker"><span className={`kind-dot dot-${node.annotationKind.toLowerCase()}`} /> {node.annotationKind} <span className="detail-kicker-muted">/ {kindLabel(node)}</span></div>
      <div className="detail-title-row"><h2>{node.label}</h2>{node.annotationState !== "missing" && <span className={`status-pill status-${node.status}`}>{formatStatus(node.status)}</span>}</div>
      <p className="detail-description">{node.description}</p>
      {node.annotationState === "changed" && <div className="stale-note"><CircleAlert size={14} /> Code changed since this note was written.</div>}
      {node.annotationState === "missing" && <div className="stale-note"><CircleAlert size={14} /> Add a description to the annotation overlay.</div>}
      {noteAction !== undefined && onAddNote !== undefined && (
        <button
          className="details-add-note"
          type="button"
          onClick={onAddNote}
          title={`${noteAction} for ${node.label} (${addNoteShortcut}). Notes are saved in .lightwell/notes.json.`}
        >
          <StickyNote size={14} /> {noteAction}<kbd>{addNoteShortcut}</kbd>
        </button>
      )}
      {note !== undefined && <BlockNoteCard note={note} {...(onAddNote === undefined ? {} : { onEdit: onAddNote })} />}

      <div className="detail-divider" />
      <div className="detail-section-label">BLOCK STATS</div>
      <div className="detail-stat-grid">
        <div><strong>{children.length}</strong><span>children</span></div>
        <div><strong>{incoming}</strong><span>incoming</span></div>
        <div><strong>{outgoing}</strong><span>outgoing</span></div>
        <div><strong>{changedBlocks}</strong><span>changed</span></div>
      </div>

      {node.type === "crate" && (
        <div className="detail-pair"><span>PACKAGE VERSION</span><code>{node.version}</code></div>
      )}
      {node.type === "app" && (
        <div className="detail-pair"><span>TARGET TYPE</span><code>{node.targetKind}</code></div>
      )}
      {node.type === "module" && node.cfgAttributes.length > 0 && (
        <div className="detail-pair"><span>{moduleAttributesLabel(node.language)}</span><code>{node.cfgAttributes.join(" · ")}</code></div>
      )}
      {node.type === "module" && node.unresolved && (
        <div className="stale-note"><CircleAlert size={14} /> The declaration has no source file at its resolved path.</div>
      )}
      {node.type === "workspace" && (
        <div className="detail-pair"><span>WORKSPACE MEMBERS</span><code>{node.memberCount} crates</code></div>
      )}
      {node.type === "cargo_feature" && (
        <div className="detail-pair"><span>CARGO FEATURE</span><code>{node.featureName}</code></div>
      )}

      <div className="detail-path"><span>SOURCE</span><code>{pathLabel(node)}</code></div>
      {children.length > 0 && (
        <>
          <div className="detail-divider compact" />
          <div className="detail-section-label">CHILD BLOCKS <span>{children.length}</span></div>
          <div className="member-list">
            {children.slice(0, 7).map((child) => (
              <button className="member-row" key={child.id} type="button" onClick={() => { onSelectBlock(child.id); onOpen(child); }} {...rowMenuProps(child)}>
                <span className={`member-type member-${child.annotationKind.toLowerCase()}`} />
                <span>{child.label}</span>
                <ChevronRight size={13} />
              </button>
            ))}
            {children.length > 7 && <div className="more-children">+ {children.length - 7} more blocks</div>}
          </div>
        </>
      )}
      {(children.length > 0 || (canOpenSource && node.sourcePath !== null)) && (
        <button className="open-block-button" type="button" onClick={() => onOpen(node)}>
          <ArrowDownRight size={15} /> {children.length === 0 ? "Open source" : `Open ${node.type === "workspace" ? "workspace" : node.type}`}
        </button>
      )}
    </aside>
  );
}

function FolderDetails({
  node,
  nodeById,
  blockById,
  onSelect,
}: {
  readonly node: FileTreeNode;
  readonly nodeById: ReadonlyMap<string, FileTreeNode>;
  readonly blockById: ReadonlyMap<string, DisplayBlock>;
  readonly onSelect: (id: string) => void;
}) {
  const children = node.children
    .map((id) => nodeById.get(id))
    .filter((child): child is FileTreeNode => child !== undefined);
  return (
    <aside className="details-panel">
      <div className="detail-kicker"><span className="kind-dot" /> FOLDER</div>
      <div className="detail-title-row"><h2>{node.label}</h2></div>
      <p className="detail-description">{children.length === 1 ? "1 item in this folder." : `${children.length} items in this folder.`}</p>
      <div className="detail-path"><span>PATH</span><code>{node.sourcePath ?? node.label}</code></div>
      {children.length > 0 && (
        <>
          <div className="detail-divider compact" />
          <div className="detail-section-label">CONTENTS <span>{children.length}</span></div>
          <div className="member-list">
            {children.map((child) => {
              const block = child.blockId === null ? undefined : blockById.get(child.blockId);
              const kind = child.folder ? "folder" : block?.annotationKind.toLowerCase() ?? "file";
              return (
                <button className="member-row" key={child.id} type="button" onClick={() => onSelect(child.id)}>
                  <span className={`member-type member-${kind}`} />
                  <span>{child.label}</span>
                  <ChevronRight size={13} />
                </button>
              );
            })}
          </div>
        </>
      )}
    </aside>
  );
}

function FeatureFooter({
  map,
  group,
  activeFeatureId,
  selectedId,
  onGroupChange,
  onFeatureSelect,
  onFeatureHover,
  groupsError,
  onNewGroup,
  onRenameGroup,
  onDeleteGroup,
  onNewFeature,
}: {
  readonly map: ResolvedMap;
  readonly group: AnnotationOverlay["groups"][number] | undefined;
  readonly activeFeatureId: string | null;
  readonly selectedId: string;
  readonly onGroupChange: (id: string) => void;
  readonly onFeatureSelect: (feature: DisplayFeature) => void;
  readonly onFeatureHover: (id: string | null) => void;
  /** Why the saved groups could not be read; the footer shows it in place of the groups. */
  readonly groupsError: string;
  /** The editing actions are present only when the source can save feature groups. */
  readonly onNewGroup?: () => void;
  readonly onRenameGroup?: (id: string) => void;
  readonly onDeleteGroup?: (id: string) => void;
  readonly onNewFeature?: () => void;
}) {
  const groups = map.annotations.groups;
  const currentGroup = groups.find((item) => item.id === group?.id) ?? groups[0];
  const features = map.annotations.features.filter((feature) => currentGroup?.featureIds.includes(feature.id));
  return (
    <footer className="feature-footer">
      <div className="footer-head">
        <div className="footer-title"><Waypoints size={14} /><span>FEATURE GROUPS</span><span className="footer-count">{map.annotations.features.length}</span></div>
        <div className="group-tabs" role="tablist" aria-label="Feature groups">
          {groups.map((item) => (
            <button
              className={`group-tab${item.id === currentGroup?.id ? " active" : ""}`}
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === currentGroup?.id}
              onClick={() => onGroupChange(item.id)}
            >
              {item.label}<span>{item.featureIds.length}</span>
            </button>
          ))}
          {onNewGroup !== undefined && (
            <button className="group-tab group-tab-add" type="button" aria-label="New group" title="New feature group" onClick={onNewGroup}><Plus size={13} /></button>
          )}
        </div>
        {currentGroup !== undefined && onRenameGroup !== undefined && onDeleteGroup !== undefined && (
          <div className="group-actions">
            <button type="button" aria-label="Rename group" title="Rename this group" onClick={() => onRenameGroup(currentGroup.id)}><Pencil size={13} /></button>
            <button type="button" aria-label="Delete group" title="Delete this group" onClick={() => onDeleteGroup(currentGroup.id)}><Trash2 size={13} /></button>
          </div>
        )}
        <span className="footer-hint">Hover a feature to trace its code</span>
      </div>
      <div className="feature-cards">
        {features.map((feature) => {
          const display = map.nodeById.get(feature.id);
          if (display === undefined || !display.virtual) return null;
          const colorIndex = map.annotations.features.findIndex((item) => item.id === feature.id);
          return (
            <button
              key={feature.id}
              type="button"
              data-feature-id={feature.id}
              className={`feature-card${feature.id === activeFeatureId ? " tracing" : ""}${feature.id === selectedId ? " chosen" : ""}${display.annotationState === "changed" ? " feature-changed" : ""} feature-color-${colorIndex % featureColors.length}`}
              onMouseEnter={() => onFeatureHover(feature.id)}
              onMouseLeave={() => onFeatureHover(null)}
              onFocus={() => onFeatureHover(feature.id)}
              onBlur={() => onFeatureHover(null)}
              onClick={() => onFeatureSelect(display)}
            >
              <span className="feature-type">FEATURE <i className={`status-mark status-${feature.status}`} /></span>
              <span className="feature-title">{feature.label}</span>
              <span className="feature-meta"><span>{feature.memberIds.length} blocks</span><ArrowRight size={13} /></span>
            </button>
          );
        })}
        {onNewFeature !== undefined && currentGroup !== undefined && (
          <button className="feature-card feature-card-new" type="button" onClick={onNewFeature}>
            <span className="feature-type">NEW</span>
            <span className="feature-title"><Plus size={14} /> New feature</span>
            <span className="feature-meta">Pick blocks to group</span>
          </button>
        )}
        {groupsError !== "" && <div className="feature-empty feature-groups-error" role="alert"><CircleAlert size={14} /> {groupsError}</div>}
        {groupsError === "" && groups.length === 0 && (
          <div className="feature-empty">
            {onNewGroup === undefined
              ? "No feature groups in this map."
              : <>No feature groups yet. <button className="feature-empty-action" type="button" onClick={onNewGroup}>Create a group</button> to collect related blocks.</>}
          </div>
        )}
        {groupsError === "" && groups.length > 0 && features.length === 0 && onNewFeature === undefined && <div className="feature-empty">No feature notes in this group.</div>}
      </div>
    </footer>
  );
}

/**
 * The top padding is in pixels so a fitted map always starts below the canvas header
 * (Modules / Files, Depth), which floats over the top of the canvas.
 */
const GRAPH_FIT_OPTIONS = { padding: { top: "68px", right: 0.2, bottom: 0.2, left: 0.2 }, minZoom: 0.18, maxZoom: 1.2 } as const;

/** Children kept in view around the scope block; wide scopes pan for the rest. */
const FIT_NEAREST_CHILDREN = 8;

/**
 * Fit the scope block and its nearest children when a map first loads and after
 * each scope change. Fitting every child of a wide scope (80+ crates in one row)
 * zooms out until the cards cannot be read.
 */
/** A one-time request to center and zoom on a block, such as from Show on map. */
export interface FocusRequest {
  readonly blockId: string;
  readonly sequence: number;
}

function FitOnScopeChange({
  scopeId,
  viewKey,
  layoutRevision,
  focus,
  onFocusHandled,
}: {
  readonly scopeId: string;
  readonly viewKey: string;
  readonly layoutRevision: number;
  /** Cleared by the parent through onFocusHandled, so a remount does not repeat it. */
  readonly focus: FocusRequest | null;
  readonly onFocusHandled: () => void;
}) {
  const { fitView, getNodes } = useReactFlow();
  const previousScopeId = useRef(`${scopeId}\0${viewKey}`);
  // The first fit waits for the first finished layout (#104). Revision 0 means
  // layoutBlocks has not placed any node yet.
  const nextLayoutRevision = useRef(Math.max(layoutRevision, 1));
  const waitingForLayout = useRef(true);

  useEffect(() => {
    const fitKey = `${scopeId}\0${viewKey}`;
    if (previousScopeId.current !== fitKey) {
      previousScopeId.current = fitKey;
      nextLayoutRevision.current = layoutRevision + 1;
      waitingForLayout.current = true;
    }
    const pendingFocus = focus;
    const layoutReady = !waitingForLayout.current || layoutRevision >= nextLayoutRevision.current;
    if (pendingFocus !== null && layoutReady) {
      waitingForLayout.current = false;
      const frame = requestAnimationFrame(() => {
        // Cleared only once the fit runs: a re-render before the frame retries it.
        onFocusHandled();
        if (getNodes().some((node) => node.id === pendingFocus.blockId)) {
          void fitView({ nodes: [{ id: pendingFocus.blockId }], padding: 0.35, minZoom: 0.5, maxZoom: 1.2, duration: 250 });
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    if (waitingForLayout.current && layoutRevision >= nextLayoutRevision.current) {
      waitingForLayout.current = false;
      // Wait a frame so React Flow has measured the new nodes.
      const frame = requestAnimationFrame(() => {
        const nodes = getNodes();
        const root = nodes.find((node) => node.id === scopeId);
        if (root === undefined || nodes.length <= FIT_NEAREST_CHILDREN + 1) {
          void fitView({ ...GRAPH_FIT_OPTIONS, duration: 200 });
          return;
        }
        // Distance in both axes: a wide layer wraps into rows (layout.ts), so the nearest
        // children by x alone are one tall column and the fit zooms out too far.
        const center = (node: (typeof nodes)[number]) => ({
          x: node.position.x + (node.measured?.width ?? 0) / 2,
          y: node.position.y + (node.measured?.height ?? 0) / 2,
        });
        const rootCenter = center(root);
        const distance = (node: (typeof nodes)[number]) => {
          const point = center(node);
          return Math.hypot(point.x - rootCenter.x, point.y - rootCenter.y);
        };
        const nearest = nodes
          .filter((node) => node.id !== root.id)
          .sort((left, right) => distance(left) - distance(right))
          .slice(0, FIT_NEAREST_CHILDREN);
        void fitView({ ...GRAPH_FIT_OPTIONS, duration: 200, nodes: [root, ...nearest].map((node) => ({ id: node.id })) });
      });
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [fitView, focus, getNodes, layoutRevision, onFocusHandled, scopeId, viewKey]);

  return null;
}

function RestoreViewport({
  refreshVersion,
  layoutRevision,
  getSavedViewport,
}: {
  readonly refreshVersion: number;
  readonly layoutRevision: number;
  readonly getSavedViewport: () => Viewport | null;
}) {
  const { setViewport } = useReactFlow();
  const previousRefreshVersion = useRef(refreshVersion);
  const nextLayoutRevision = useRef(layoutRevision);
  const waitingForLayout = useRef(false);

  useEffect(() => {
    if (previousRefreshVersion.current !== refreshVersion) {
      previousRefreshVersion.current = refreshVersion;
      nextLayoutRevision.current = layoutRevision + 1;
      waitingForLayout.current = true;
    }
    if (waitingForLayout.current && layoutRevision >= nextLayoutRevision.current) {
      waitingForLayout.current = false;
      const viewport = getSavedViewport();
      if (viewport !== null) void setViewport(viewport, { duration: 0 });
    }
  }, [getSavedViewport, layoutRevision, refreshVersion, setViewport]);

  return null;
}

function App({ mapSource }: { readonly mapSource: MapSource }) {
  const [compoundLayoutFeature] = useState<CompoundLayoutFeature>(() => (
    import.meta.env.VITE_ENABLE_COMPOUND_LAYOUT !== "false"
      ? createCompoundLayoutFeature("true")
      : { kind: "disabled" }
  ));
  const layoutClientRef = useRef<CompoundLayoutClient | null>(
    compoundLayoutFeature.kind === "enabled" ? compoundLayoutFeature.client : null,
  );
  const [layoutAttempt, setLayoutAttempt] = useState(0);
  const retryLayout = useCallback(() => {
    layoutClientRef.current?.dispose();
    layoutClientRef.current = createCompoundLayoutClient();
    setGraphError("");
    setLayoutAttempt((attempt) => attempt + 1);
  }, []);
  useEffect(() => {
    if (import.meta.env.VITE_ENABLE_COMPOUND_LAYOUT === "false") return undefined;
    return () => {
      layoutClientRef.current?.dispose();
    };
  }, []);
  const popoutWorkspaceId = import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isMapPopoutSearch(window.location.search)
    ? workspaceFromPopoutSearch(window.location.search)
    : null;
  const [mapCatalog, setMapCatalog] = useState<MapCatalogState>({ kind: "loading" });
  const [mapKey, setMapKey] = useState<string | null>(popoutWorkspaceId);
  useEffect(() => {
    const languagePacks = mapSource.languagePacks;
    if (languagePacks === undefined) return;
    let cancelled = false;
    let unlisten: () => void = () => undefined;
    void languagePacks.catalog(mapKey).catch(() => undefined);
    void languagePacks.watch(
      () => undefined,
      () => undefined,
    ).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }, () => undefined);
    return () => { cancelled = true; unlisten(); };
  }, [mapKey, mapSource.languagePacks]);
  const [loadedMap, setLoadedMap] = useState<LoadedMapState>({ kind: "loading", id: null });
  const [workspaceError, setWorkspaceError] = useState("");
  const [featureGroupsError, setFeatureGroupsError] = useState("");
  const [featureDialog, setFeatureDialog] = useState<{ readonly feature?: DisplayFeature } | null>(null);
  const [groupDialog, setGroupDialog] = useState<{ readonly groupId: string | null } | null>(null);
  const [openingWorkspace, setOpeningWorkspace] = useState(false);
  const [notesDialog, setNotesDialog] = useState<{ readonly blockId: string | null; readonly initialText: string } | null>(null);
  const notesDirtyRef = useRef(false);
  const reportNotesDirty = useCallback((dirty: boolean) => {
    notesDirtyRef.current = dirty;
  }, []);
  const [noteMenu, setNoteMenu] = useState<NoteMenuTarget | null>(null);
  const [noteActionError, setNoteActionError] = useState("");
  const [mapRequestVersion, setMapRequestVersion] = useState(0);
  const [mapRefreshVersion, setMapRefreshVersion] = useState(0);
  const [scopePath, setScopePath] = useState<string[]>([]);
  const [mapDepth, setMapDepth] = useState<MapDepth>(DEFAULT_MAP_DEPTH);
  const [depthWorkspaceId, setDepthWorkspaceId] = useState<string | null>(null);
  if (mapKey !== depthWorkspaceId) {
    setDepthWorkspaceId(mapKey);
    setMapDepth(mapKey === null ? DEFAULT_MAP_DEPTH : readMapDepth(mapDepthStorage(), mapKey));
  }
  const [mapView, setMapView] = useState<MapView>("atlas");
  const [viewWorkspaceId, setViewWorkspaceId] = useState<string | null>(null);
  if (mapKey !== viewWorkspaceId) {
    setViewWorkspaceId(mapKey);
    setMapView(mapKey === null ? "atlas" : readMapView(mapDepthStorage(), mapKey));
  }
  const [orientation, setOrientation] = useState<TreeOrientation>("vertical");
  const [orientationWorkspaceId, setOrientationWorkspaceId] = useState<string | null>(null);
  if (mapKey !== orientationWorkspaceId) {
    setOrientationWorkspaceId(mapKey);
    setOrientation(mapKey === null ? "vertical" : readTreeOrientation(mapDepthStorage(), mapKey));
  }
  const [fileTreeZoom, setFileTreeZoom] = useState(FILE_TREE_ZOOM_DEFAULT);
  const [zoomWorkspaceId, setZoomWorkspaceId] = useState<string | null>(null);
  if (mapKey !== zoomWorkspaceId) {
    setZoomWorkspaceId(mapKey);
    setFileTreeZoom(mapKey === null ? FILE_TREE_ZOOM_DEFAULT : readFileTreeZoom(mapDepthStorage(), mapKey));
  }
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedFor, setExpandedFor] = useState("");
  const [fileScope, setFileScope] = useState("");
  const [notesRevision, setNotesRevision] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [activeGroupId, setActiveGroupId] = useState("");
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [activeFeatureId, setActiveFeatureId] = useState<string | null>(null);
  const [stateChartOpen, setStateChartOpen] = useState(false);
  const [inspectionTarget, setInspectionTarget] = useState<
    | { readonly kind: "block"; readonly blockId: string }
    | { readonly kind: "file"; readonly blockId: string; readonly ownerId: string }
    | { readonly kind: "definition"; readonly blockId: string; readonly line: number; readonly column: number; readonly revision: number }
    | null
  >(null);
  const inspectedBlockId = inspectionTarget?.blockId ?? null;
  const inspectorOwnerId = inspectionTarget?.kind === "file" ? inspectionTarget.ownerId : inspectedBlockId;
  const setInspectedBlockId = useCallback((blockId: string | null) => {
    setInspectionTarget(blockId === null ? null : { kind: "block", blockId });
  }, []);
  const definitionIndex = useRef<{ workspaceId: string; revision: number; promise: Promise<readonly SourceDefinition[]> } | null>(null);
  const definitionRequest = useRef(0);
  const inspectionContext = useRef({ workspaceId: mapKey, target: inspectionTarget, revision: mapRefreshVersion });
  inspectionContext.current = { workspaceId: mapKey, target: inspectionTarget, revision: mapRefreshVersion };
  const [inspection, setInspection] = useState<SourceInspectionState>({ kind: "loading" });
  const [openingEditor, setOpeningEditor] = useState(false);
  const [editorActionError, setEditorActionError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [autoUpdateCheck, setAutoUpdateCheck] = useState(() => readUpdateCheck(window.localStorage));
  const [treeSelectAction, setTreeSelectAction] = useState<TreeSelectAction>(() => readTreeSelectAction(window.localStorage));
  const [updateDelivery, setUpdateDelivery] = useState<UpdateDelivery>(() => (isTauri() ? "integrated" : "unavailable"));
  const [updateStatus, setUpdateStatus] = useState("");
  const [updateOffer, setUpdateOffer] = useState<DesktopUpdate | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const updateRequest = useRef(0);
  const updateOfferRef = useRef<DesktopUpdate | null>(null);
  const [themePreference, setThemePreference] = useState<ThemePreference>(readThemePreference);
  const [textSize, setTextSize] = useState<TextSize>(() => readTextSize(mapDepthStorage()));
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const clearFocusRequest = useCallback(() => setFocusRequest(null), []);
  const [wordWrap, setWordWrap] = useState(readWordWrapPreference);
  const [wordWrapShortcut, setWordWrapShortcut] = useState(readWordWrapShortcut);
  const changeWordWrapShortcut = useCallback((shortcut: string) => {
    saveWordWrapShortcut(shortcut);
    setWordWrapShortcut(shortcut);
  }, []);
  const toggleWordWrap = useCallback(() => {
    setWordWrap((current) => {
      saveWordWrapPreference(!current);
      return !current;
    });
  }, []);
  const [commits, setCommits] = useState<readonly CommitSummary[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitHistoryError, setCommitHistoryError] = useState<string | null>(null);
  const [selectedRange, setSelectedRange] = useState<ResolvedCommitRange | null>(null);
  const [rangeReset, setRangeReset] = useState(0);
  const selectedCommitThrough = selectedRange?.commit.id ?? "";
  const selectedCommitSince = selectedRange?.baseCommit?.id ?? "";
  const [commitDiff, setCommitDiff] = useState<
    | { readonly kind: "idle" }
    | { readonly kind: "loading"; readonly commitId: string; readonly baseCommitId: string | null }
    | { readonly kind: "ready"; readonly changes: CommitChanges; readonly range: ResolvedCommitRange; readonly byBlock: ReadonlyMap<string, BlockDiff> }
    | { readonly kind: "error"; readonly message: string }
  >({ kind: "idle" });
  const clearCommitRange = useCallback(() => {
    setSelectedRange(null);
    setRangeReset((value) => value + 1);
  }, []);
  const [commitDiffExpanded, setCommitDiffExpanded] = useState(false);
  const [commitDiffOnlyChanged, setCommitDiffOnlyChanged] = useState(false);
  const [commitDiffFocusIndex, setCommitDiffFocusIndex] = useState(0);
  const [blockDiff, setBlockDiff] = useState<DiffInspectionState | null>(null);
  const [inspectedDiffPath, setInspectedDiffPath] = useState<string | null>(null);
  const [systemTheme, setSystemTheme] = useState<"dark" | "light">(() => (
    window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"
  ));
  const [baseGraph, setBaseGraph] = useState<BaseGraph>({ kind: "flat", nodes: [], edges: [] });
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [graphError, setGraphError] = useState("");
  const shellRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const savedViewportRef = useRef<Viewport | null>(null);
  const initializedMapKeyRef = useRef<string | null>(null);
  const [connectorPaths, setConnectorPaths] = useState<readonly ConnectorPath[]>([]);
  const getSavedViewport = useCallback(() => savedViewportRef.current, []);
  const popoutSyncFieldsRef = useRef({
    workspaceId: null as string | null,
    selectedId: "",
    scopePath: [] as string[],
    mapView: "atlas" as MapView,
    orientation: "vertical" as TreeOrientation,
    fileScope: "",
    notesRevision: 0,
  });
  const notesRevisionRef = useRef(0);
  const remoteSyncRef = useRef<MapPopoutSync | null>(null);
  const preservedFileScopeRef = useRef<string | null>(null);
  const popoutHeardPeerRef = useRef(false);
  const remoteHoldKeyRef = useRef<string | null>(null);
  const lastEmittedKeyRef = useRef<string | null>(null);
  const popoutRevisionRef = useRef(0);
  const notesLoadTokenRef = useRef(0);
  const mapSourceRef = useRef(mapSource);
  const applyPopoutSyncRef = useRef<(payload: MapPopoutSync) => void>(() => {});
  mapSourceRef.current = mapSource;
  notesRevisionRef.current = notesRevision;
  popoutSyncFieldsRef.current = {
    workspaceId: mapKey,
    selectedId,
    scopePath,
    mapView,
    orientation,
    fileScope,
    notesRevision,
  };
  const theme = resolveTheme(themePreference, systemTheme);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-color-scheme: light)");
    const updateSystemTheme = () => setSystemTheme(preference.matches ? "light" : "dark");
    updateSystemTheme();
    if (typeof preference.addEventListener === "function") {
      preference.addEventListener("change", updateSystemTheme);
      return () => preference.removeEventListener("change", updateSystemTheme);
    }
    preference.addListener(updateSystemTheme);
    return () => preference.removeListener(updateSystemTheme);
  }, []);

  const changeTheme = useCallback((preference: ThemePreference) => {
    setThemePreference(preference);
    saveThemePreference(preference);
  }, []);

  const changeTextSize = useCallback((size: TextSize) => {
    const next: TextSize = {
      ui: clampTextSize(size.ui, "ui"),
      code: clampTextSize(size.code, "code"),
      labels: clampTextSize(size.labels, "labels"),
    };
    setTextSize(next);
    writeTextSize(mapDepthStorage(), next);
  }, []);

  const handleOpenWorkspace = useCallback(async () => {
    if (mapSource.openWorkspace === undefined) return;
    setWorkspaceError("");
    setOpeningWorkspace(true);
    try {
      const entry = await mapSource.openWorkspace();
      if (entry === null) return;
      setMapCatalog((current) => {
        const entries = current.kind === "ready" ? current.entries : [];
        return {
          kind: "ready",
          entries: [entry, ...entries.filter((item) => item.id !== entry.id)],
        };
      });
      setMapKey(entry.id);
      setInspectedBlockId(null);
      setMapRequestVersion((version) => version + 1);
    } catch (error: unknown) {
      setWorkspaceError(describeError(error, "Could not open this project."));
    } finally {
      setOpeningWorkspace(false);
    }
  }, [mapSource]);

  useEffect(() => {
    let cancelled = false;
    setMapCatalog({ kind: "loading" });
    void Promise.resolve()
      .then(() => mapSource.listMaps())
      .then((entries) => {
        if (cancelled) return;
        const listed = popoutWorkspaceId !== null && !entries.some((entry) => entry.id === popoutWorkspaceId)
          ? [{ id: popoutWorkspaceId, label: popoutWorkspaceId }, ...entries]
          : entries;
        setMapCatalog((current) => {
          const recent = current.kind === "ready" ? current.entries : [];
          const merged = [...recent, ...listed.filter((entry) => !recent.some((item) => item.id === entry.id))];
          return {
            kind: "ready",
            entries: popoutWorkspaceId !== null && !merged.some((entry) => entry.id === popoutWorkspaceId)
              ? [{ id: popoutWorkspaceId, label: popoutWorkspaceId }, ...merged]
              : merged,
          };
        });
        setMapKey((current) => current ?? listed[0]?.id ?? null);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMapCatalog((current) => current.kind === "ready" ? current : {
            kind: "error",
            message: describeError(error, "Could not list available maps."),
          });
        }
      });
    return () => { cancelled = true; };
  }, [mapSource, popoutWorkspaceId]);

  useEffect(() => {
    if (mapKey === null) {
      setLoadedMap({ kind: "loading", id: null });
      return;
    }
    let cancelled = false;
    let unwatch: (() => void) | undefined;
    setLoadedMap({ kind: "loading", id: mapKey });

    const acceptUpdate = (updatedDocument: MapSourceDocument) => {
      if (cancelled) return;
      try {
        const updatedMap = resolveMap(
          parseFactMap(updatedDocument.facts),
          parseAnnotationOverlay(updatedDocument.annotations),
        );
        setLoadedMap((current) => {
          if (current.id !== mapKey) return current;
          if (current.kind === "ready") {
            return { ...current, map: updatedMap, projectNotes: updatedDocument.projectNotes ?? current.projectNotes };
          }
          // A map that failed to load is replaced by the first update that reads.
          if (current.kind === "error") {
            return { kind: "ready", id: mapKey, map: updatedMap, projectNotes: updatedDocument.projectNotes ?? { kind: "ready", notes: [] } };
          }
          return current;
        });
        setMapCatalog((current) => current.kind === "ready"
          ? {
              kind: "ready",
              entries: current.entries.map((entry) => entry.id === mapKey
                ? { ...entry, label: updatedMap.facts.project.name }
                : entry),
            }
          : current);
        setWorkspaceError("");
        setFeatureGroupsError(updatedDocument.featureGroupsError ?? "");
        setMapRefreshVersion((version) => version + 1);
      } catch (error: unknown) {
        setWorkspaceError(`Could not apply a live map update: ${describeError(error, "Invalid map data.")}`);
      }
    };

    // Watch for live updates whether or not the first load reads, so a source that can hand in a
    // corrected map recovers a map that failed to load.
    const startWatching = () => {
      const watchMap = mapSource.watchMap;
      if (watchMap === undefined) return;
      const onNotes = typeof import.meta.env !== "undefined" && import.meta.env.VITE_ENABLE_NOTES_CAS !== "false"
        ? (snapshot: ProjectNotesSnapshot) => {
            if (cancelled) return;
            setLoadedMap((current) => current.kind === "ready" && current.id === mapKey
              ? { ...current, projectNotes: snapshot }
              : current);
          }
        : undefined;
      const onFeatureGroups = mapSource.featureGroups === undefined
        ? undefined
        : (update: FeatureGroupsUpdate) => {
            if (cancelled) return;
            try {
              const annotations = parseAnnotationOverlay(update.annotations);
              setLoadedMap((current) => current.kind === "ready" && current.id === mapKey
                ? { ...current, map: resolveMap(current.map.facts, annotations) }
                : current);
              setFeatureGroupsError(update.error ?? "");
            } catch (error: unknown) {
              setWorkspaceError(`Could not apply a feature group update: ${describeError(error, "Invalid feature group data.")}`);
            }
          };
      void watchMap.call(mapSource, mapKey, acceptUpdate, (error) => {
        if (!cancelled) {
          setWorkspaceError(`Live refresh failed: ${describeError(error, "The workspace watcher stopped.")}`);
        }
      }, onNotes, onFeatureGroups).then((cleanup) => {
        if (cancelled) cleanup();
        else unwatch = cleanup;
      }).catch((error: unknown) => {
        if (!cancelled) {
          setWorkspaceError(`Live refresh failed: ${describeError(error, "Could not watch this workspace.")}`);
        }
      });
    };

    void Promise.resolve()
      .then(() => mapSource.loadMap(mapKey))
      .then((document) => {
        const map = resolveMap(
          parseFactMap(document.facts),
          parseAnnotationOverlay(document.annotations),
        );
        if (!cancelled) {
          setWorkspaceError("");
          setFeatureGroupsError(document.featureGroupsError ?? "");
          setLoadedMap({
            kind: "ready",
            id: mapKey,
            map,
            projectNotes: document.projectNotes ?? { kind: "ready", notes: [] },
          });
          setMapCatalog((current) => current.kind === "ready"
            ? {
                kind: "ready",
                entries: current.entries.map((entry) => entry.id === mapKey
                  ? { ...entry, label: map.facts.project.name }
                  : entry),
              }
              : current);
          startWatching();
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadedMap({
            kind: "error",
            id: mapKey,
            message: describeError(error, "Could not load map data."),
          });
          startWatching();
        }
      });
    return () => {
      cancelled = true;
      unwatch?.();
    };
  }, [mapSource, mapKey, mapRequestVersion]);

  const source = mapCatalog.kind === "ready"
    ? mapCatalog.entries.find((entry) => entry.id === mapKey)
    : undefined;
  const openWorkspaceAction = mapSource.openWorkspace === undefined ? undefined : handleOpenWorkspace;
  const closeWorkspace = useCallback(() => {
    if (notesDirtyRef.current && !window.confirm("Discard unsaved note changes and close this workspace?")) return;
    notesDirtyRef.current = false;
    setNotesDialog(null);
    setInspectedBlockId(null);
    setActiveFeatureId(null);
    setActiveNodeId(null);
    setMapKey(null);
  }, []);
  const chooseRecentWorkspace = useCallback((id: string) => {
    setMapKey(id);
    setInspectedBlockId(null);
  }, []);
  const map = loadedMap.kind === "ready" && loadedMap.id === mapKey ? loadedMap.map : null;
  const inspectorFiles = useMemo(() => map === null || inspectorOwnerId === null ? [] : blockSourceFiles(inspectorOwnerId, map.blockById), [map, inspectorOwnerId]);
  const history = mapSource.history;

  useEffect(() => {
    setCommits([]);
    setSelectedRange(null);
    setCommitHistoryError(null);
    setCommitDiff({ kind: "idle" });
    if (history === undefined || mapKey === null) return;
    let cancelled = false;
    setCommitsLoading(true);
    void history.listCommits(mapKey)
      .then((list) => { if (!cancelled) { setCommits(list); setCommitsLoading(false); } })
      .catch((error: unknown) => { if (!cancelled) {
        setCommitHistoryError(describeError(error, "Could not read commit history."));
        setCommitsLoading(false);
      } });
    return () => { cancelled = true; };
  }, [history, mapKey]);

  useEffect(() => {
    if (history === undefined || mapKey === null || map === null || selectedRange === null || selectedRange.commitCount === 0 || selectedCommitThrough === "") {
      setCommitDiff({ kind: "idle" });
      return;
    }
    const baseCommitId = selectedCommitSince === "" ? null : selectedCommitSince;
    let cancelled = false;
    setCommitDiff({ kind: "loading", commitId: selectedCommitThrough, baseCommitId });
    const currentMap = map;
    void history.commitChanges(mapKey, selectedCommitThrough, baseCommitId)
      .then((changes) => {
        if (cancelled) return;
        const byBlock = rollUpChanges(changes, (id) => currentMap.blockById.get(id)?.parentId);
        setCommitDiff({ kind: "ready", changes, byBlock, range: selectedRange });
      })
      .catch((error: unknown) => {
        if (!cancelled) setCommitDiff({ kind: "error", message: describeError(error, "Could not read this commit.") });
      });
    return () => { cancelled = true; };
  }, [history, map, mapKey, selectedCommitSince, selectedCommitThrough, selectedRange]);

  useEffect(() => {
    setCommitDiffFocusIndex(0);
    setCommitDiffExpanded(false);
    setCommitDiffOnlyChanged(false);
  }, [selectedCommitThrough, selectedCommitSince]);

  // While a commit is shown, inspecting a block it changed opens that block's diff.
  const diffCommitId = commitDiff.kind === "ready" ? commitDiff.changes.commit.id : null;
  const diffBaseCommitId = commitDiff.kind === "ready" ? commitDiff.changes.baseCommit?.id ?? null : null;
  const inspectedChangedDirectly = commitDiff.kind === "ready" && inspectedBlockId !== null
    && commitDiff.changes.blocks.some((block) => block.blockId === inspectedBlockId);
  useEffect(() => {
    if (history === undefined || mapKey === null || diffCommitId === null || inspectedDiffPath === null) return;
    let cancelled = false;
    setBlockDiff({ kind: "loading" });
    void history.fileDiff(mapKey, diffCommitId, inspectedDiffPath, diffBaseCommitId)
      .then((document) => { if (!cancelled) setBlockDiff({ kind: "ready", document }); })
      .catch((error: unknown) => {
        if (!cancelled) setBlockDiff({ kind: "error", message: describeError(error, "Could not load this commit diff.") });
      });
    return () => { cancelled = true; };
  }, [diffBaseCommitId, diffCommitId, history, inspectedDiffPath, mapKey]);

  useEffect(() => {
    if (inspectedDiffPath !== null) return;
    if (history === undefined || mapKey === null || diffCommitId === null || inspectedBlockId === null || !inspectedChangedDirectly) {
      setBlockDiff(null);
      return;
    }
    let cancelled = false;
    setBlockDiff({ kind: "loading" });
    void history.blockDiff(mapKey, diffCommitId, inspectedBlockId, diffBaseCommitId)
      .then((document) => { if (!cancelled) setBlockDiff({ kind: "ready", document }); })
      .catch((error: unknown) => {
        if (!cancelled) setBlockDiff({ kind: "error", message: describeError(error, "Could not load this commit diff.") });
      });
    return () => { cancelled = true; };
  }, [diffBaseCommitId, diffCommitId, history, inspectedBlockId, inspectedChangedDirectly, inspectedDiffPath, mapKey]);
  const inspectedChange = commitDiff.kind === "ready"
    ? commitDiff.changes.blocks.find((block) => block.blockId === inspectedBlockId)
    : undefined;
  const inspectingHistoricalBlock = inspectedChange?.state === "removed"
    || (inspectedBlockId !== null && map !== null && !map.blockById.has(inspectedBlockId));
  const projectNotes = loadedMap.kind === "ready" && loadedMap.id === mapKey
    ? loadedMap.projectNotes
    : emptyProjectNotes;
  const projectNotesSource = mapSource.projectNotes;
  const rootId = map?.facts.project.id ?? "";
  const validPath = map !== null && scopePath.length > 0 && scopePath[0] === rootId
    ? scopePath.filter((id) => map.blockById.has(id))
    : rootId.length > 0 ? [rootId] : [];
  const scopeId = validPath.at(-1) ?? rootId;
  const scope = map?.blockById.get(scopeId) ?? (map === null ? undefined : map.blockById.get(rootId));
  const fileScopeResetKey = `${mapKey ?? ""}:${scopeId}`;
  const fileScopeResetKeyRef = useRef(fileScopeResetKey);
  useEffect(() => {
    if (fileScopeResetKeyRef.current === fileScopeResetKey) return;
    fileScopeResetKeyRef.current = fileScopeResetKey;
    if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && preservedFileScopeRef.current !== null) {
      const preserved = preservedFileScopeRef.current;
      preservedFileScopeRef.current = null;
      setFileScope(preserved);
      return;
    }
    setFileScope("");
  }, [fileScopeResetKey]);
  const scopeChildren = useMemo(() => scope?.children
    .map((id) => map?.blockById.get(id))
    .filter((block): block is DisplayBlock => block !== undefined) ?? [], [map, scopeId]);
  const fileTree = useMemo(() => {
    if (map === null || scope === undefined || mapView === "modules") return null;
    const treeScope = mapView === "atlas" ? map.blockById.get(rootId) : scope;
    return treeScope === undefined ? null : buildFileTree(treeScope, map.blockById);
  }, [map, mapView, scope]);
  const fileRoot = useMemo(() => {
    if (fileTree === null || scope === undefined) return undefined;
    if (fileScope === "") return fileTree.nodeById.get(scope.id);
    return fileTree.nodeById.get(folderNodeId(fileScope)) ?? fileTree.nodeById.get(scope.id);
  }, [fileScope, fileTree, scope]);
  const expansionKey = fileTree === null || fileRoot === undefined
    ? ""
    : `${mapKey ?? ""}:${scope?.id ?? ""}:${String(mapDepth)}:${orientation}`;
  if (fileTree !== null && fileRoot !== undefined && expansionKey !== expandedFor) {
    setExpandedFor(expansionKey);
    setExpandedIds(revealExpanded(
      defaultExpandedIds(fileRoot, fileTree.nodeById, mapDepth),
      fileTree.nodeById,
      selectedId,
    ));
  }
  useEffect(() => {
    if (mapView !== "files" || orientation !== "vertical" || fileTree === null || selectedId.length === 0) return;
    setExpandedIds((current) => revealExpanded(current, fileTree.nodeById, selectedId));
  }, [fileTree, mapView, orientation, selectedId]);
  const visibleBlocks = useMemo(() => {
    if (scope === undefined || map === null) return [];
    if (mapView === "modules" || fileTree === null || fileRoot === undefined) {
      return blocksWithinDepth(scope, mapDepth, map.blockById);
    }
    return blocksWithinDepth(fileRoot, mapDepth, fileTree.nodeById)
      .map((node) => fileTreeDisplayBlock(node, map.blockById))
      .filter((block): block is DisplayBlock => block !== null);
  }, [fileRoot, fileTree, map, mapDepth, mapView, scope]);
  const scopedVisibleBlocks = useMemo(() => {
    if (commitDiff.kind !== "ready" || !commitDiffOnlyChanged) return visibleBlocks;
    const changed = commitDiff.byBlock;
    return visibleBlocks.filter((block) => changed.has(block.id));
  }, [commitDiff, commitDiffOnlyChanged, visibleBlocks]);
  const graphConnections = useMemo(() => {
    if (map === null) return [];
    if (mapView !== "files" || fileTree === null) return map.connections;
    return [
      ...fileTreeContainsEdges(fileTree),
      ...map.connections.filter((connection) => connection.kind === "depends_on"),
    ];
  }, [fileTree, map, mapView]);
  const connectionsInScope = displayConnections(scopeId, scopedVisibleBlocks, graphConnections);
  const selected = map?.nodeById.get(selectedId) ?? scope;
  const activeFeature = activeFeatureId === null ? undefined : map?.nodeById.get(activeFeatureId);
  const activeFeatureMembers = useMemo(() => activeFeature?.virtual === true ? new Set(activeFeature.memberIds) : null, [activeFeature]);
  const chosenGroup = map?.annotations.groups.find((group) => group.id === activeGroupId) ?? map?.annotations.groups[0];
  const staleCount = map?.nodes.filter((node) => node.annotationState !== "current").length ?? 0;
  const directConnectionSummary = connectionsInScope;
  const atlasConnectionSummary = mapView === "atlas" && map !== null ? countConnectionKinds(map.connections) : null;
  const legendContains = atlasConnectionSummary?.contains ?? directConnectionSummary.contains;
  const legendDepends = atlasConnectionSummary?.depends ?? directConnectionSummary.depends;
  const projectDescription = map?.annotations.blocks[rootId]?.description.trim() ?? "";

  const setHoverNode = useCallback((id: string | null) => {
    setActiveNodeId(id);
    if (id !== null) setActiveFeatureId(null);
  }, []);

  const closeProjectNotes = useCallback(() => setNotesDialog(null), []);
  const closeNoteMenu = useCallback(() => setNoteMenu(null), []);
  const noteByBlockId = useMemo(
    () => new Map(projectNotes.kind === "ready" ? projectNotes.notes.map((note) => [note.blockId, note] as const) : []),
    [projectNotes],
  );
  const noteTextById = useMemo(
    () => new Map([...noteByBlockId].map(([blockId, note]) => [blockId, note.text] as const)),
    [noteByBlockId],
  );
  const notedBlockIds = useMemo(
    () => new Set(projectNotes.kind === "ready" ? projectNotes.notes.map((note) => note.blockId) : []),
    [projectNotes],
  );
  const notesAvailable = projectNotesSource !== undefined && projectNotes.kind === "ready";
  const openNoteFor = useCallback((blockId: string | null, initialText = "") => {
    setNoteMenu(null);
    setNotesDialog({ blockId, initialText });
  }, []);
  const showBlockMenu = useCallback((block: DisplayBlock, x: number, y: number) => {
    setNoteActionError("");
    setNoteMenu({ blockId: block.id, x, y });
  }, []);
  const acceptProjectNotes = useCallback((snapshot: ProjectNotesSnapshot) => {
    setLoadedMap((current) => current.kind === "ready" && current.id === mapKey
      ? { ...current, projectNotes: snapshot }
      : current);
    if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false") setNotesRevision((current) => current + 1);
  }, [mapKey]);

  const featureGroupsSource = mapSource.featureGroups;
  const applyAnnotations = useCallback((annotations: unknown) => {
    const overlay = parseAnnotationOverlay(annotations);
    setLoadedMap((current) => current.kind === "ready" && current.id === mapKey
      ? { ...current, map: resolveMap(current.map.facts, overlay) }
      : current);
    setFeatureGroupsError("");
    return overlay;
  }, [mapKey]);
  const createFeatureGroup = useCallback(async (label: string) => {
    if (featureGroupsSource === undefined || mapKey === null) return;
    const known = new Set(map?.annotations.groups.map((group) => group.id));
    const overlay = applyAnnotations(await featureGroupsSource.createGroup(mapKey, label));
    const created = overlay.groups.find((group) => !known.has(group.id));
    if (created !== undefined) setActiveGroupId(created.id);
    setActiveFeatureId(null);
  }, [featureGroupsSource, mapKey, map, applyAnnotations]);
  const renameFeatureGroup = useCallback(async (groupId: string, label: string) => {
    if (featureGroupsSource === undefined || mapKey === null) return;
    applyAnnotations(await featureGroupsSource.renameGroup(mapKey, groupId, label));
  }, [featureGroupsSource, mapKey, applyAnnotations]);
  const deleteFeatureGroup = useCallback(async (groupId: string) => {
    if (featureGroupsSource === undefined || mapKey === null) return;
    const overlay = applyAnnotations(await featureGroupsSource.deleteGroup(mapKey, groupId));
    setActiveGroupId(overlay.groups[0]?.id ?? "");
    setActiveFeatureId(null);
    setSelectedId((current) => overlay.features.some((feature) => feature.id === current) || !current.startsWith("feature:") ? current : (map?.facts.project.id ?? current));
  }, [featureGroupsSource, mapKey, map, applyAnnotations]);
  const saveFeatureInGroup = useCallback(async (input: FeatureInput) => {
    if (featureGroupsSource === undefined || mapKey === null) return;
    const overlay = applyAnnotations(await featureGroupsSource.saveFeature(mapKey, input));
    setActiveGroupId(input.groupId);
    setActiveFeatureId(null);
    const saved = input.id ?? overlay.groups.find((group) => group.id === input.groupId)?.featureIds.at(-1) ?? null;
    if (saved !== null) setSelectedId(saved);
  }, [featureGroupsSource, mapKey, applyAnnotations]);
  const deleteFeatureById = useCallback(async (featureId: string) => {
    if (featureGroupsSource === undefined || mapKey === null) return;
    applyAnnotations(await featureGroupsSource.deleteFeature(mapKey, featureId));
    setActiveFeatureId(null);
    setSelectedId((current) => current === featureId ? (map?.facts.project.id ?? current) : current);
  }, [featureGroupsSource, mapKey, map, applyAnnotations]);

  useEffect(() => {
    if (map === null || initializedMapKeyRef.current === mapKey) return;
    initializedMapKeyRef.current = mapKey;
    const sync = import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" ? remoteSyncRef.current : null;
    if (sync !== null && sync.workspaceId === mapKey && sync.revision > 0) {
      setScopePath([...sync.scopePath]);
      setSelectedId(sync.selectedId);
      setFileScope(sync.fileScope);
      setMapView(sync.mapView);
      setOrientation(sync.orientation);
      setViewWorkspaceId(mapKey);
      setOrientationWorkspaceId(mapKey);
    } else {
      setScopePath([map.facts.project.id]);
      setSelectedId(map.facts.project.id);
    }
    setSearch("");
    setActiveGroupId(map.annotations.groups[0]?.id ?? "");
    setActiveNodeId(null);
    setActiveFeatureId(null);
  }, [mapKey, map]);

  applyPopoutSyncRef.current = (payload) => {
    popoutHeardPeerRef.current = true;
    remoteSyncRef.current = payload;
    const current = popoutSyncFieldsRef.current;
    const nextNotesRevision = Math.max(payload.notesRevision, notesRevisionRef.current);
    const sameSelection = current.workspaceId === payload.workspaceId
      && current.selectedId === payload.selectedId
      && current.mapView === payload.mapView
      && current.orientation === payload.orientation
      && current.fileScope === payload.fileScope
      && sameScopePath(current.scopePath, payload.scopePath);
    if (payload.notesRevision > notesRevisionRef.current) {
      notesRevisionRef.current = payload.notesRevision;
      setNotesRevision(payload.notesRevision);
      const token = notesLoadTokenRef.current + 1;
      notesLoadTokenRef.current = token;
      const workspaceId = payload.workspaceId;
      void mapSourceRef.current.loadMap(workspaceId).then((document) => {
        if (notesLoadTokenRef.current !== token || document.projectNotes === undefined) return;
        setLoadedMap((loaded) => loaded.kind === "ready" && loaded.id === workspaceId
          ? { ...loaded, projectNotes: document.projectNotes ?? loaded.projectNotes }
          : loaded);
      }).catch((error: unknown) => {
        setWorkspaceError(describeError(error, "Could not refresh project notes."));
      });
    }
    if (sameSelection && nextNotesRevision === current.notesRevision) return;
    remoteHoldKeyRef.current = popoutSyncKey({
      workspaceId: payload.workspaceId,
      selectedId: payload.selectedId,
      scopePath: payload.scopePath,
      mapView: payload.mapView,
      orientation: payload.orientation,
      fileScope: payload.fileScope,
      notesRevision: nextNotesRevision,
    });
    if (current.workspaceId !== payload.workspaceId) {
      setMapCatalog((catalog) => {
        if (catalog.kind !== "ready" || catalog.entries.some((entry) => entry.id === payload.workspaceId)) return catalog;
        return { kind: "ready", entries: [{ id: payload.workspaceId, label: payload.workspaceId }, ...catalog.entries] };
      });
      setViewWorkspaceId(payload.workspaceId);
      setOrientationWorkspaceId(payload.workspaceId);
      setMapKey(payload.workspaceId);
    }
    if (current.mapView !== payload.mapView) {
      setMapView(payload.mapView);
      writeMapView(mapDepthStorage(), payload.workspaceId, payload.mapView);
    }
    if (current.orientation !== payload.orientation) {
      setOrientation(payload.orientation);
      writeTreeOrientation(mapDepthStorage(), payload.workspaceId, payload.orientation);
    }
    if (!sameScopePath(current.scopePath, payload.scopePath) || current.workspaceId !== payload.workspaceId) {
      preservedFileScopeRef.current = payload.fileScope;
      setScopePath([...payload.scopePath]);
    }
    if (current.selectedId !== payload.selectedId) setSelectedId(payload.selectedId);
    if (current.fileScope !== payload.fileScope) setFileScope(payload.fileScope);
  };

  useEffect(() => {
    if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isTauri()) {
      let cancelled = false;
      let unlisten: (() => void) | undefined;
      const popoutMode = isMapPopoutSearch(window.location.search);
      void listenMapPopoutSync((payload) => {
        if (payload.revision === 0) {
          if (popoutMode) return;
          const current = popoutSyncFieldsRef.current;
          if (current.workspaceId === null || current.selectedId.length === 0) return;
          const revision = popoutRevisionRef.current + 1;
          popoutRevisionRef.current = revision;
          const message: MapPopoutSync = {
            workspaceId: current.workspaceId,
            selectedId: current.selectedId,
            scopePath: [...current.scopePath],
            mapView: current.mapView,
            orientation: current.orientation,
            fileScope: current.fileScope,
            notesRevision: current.notesRevision,
            revision,
          };
          lastEmittedKeyRef.current = popoutSyncKey(message);
          void emitMapPopoutSync(message);
          return;
        }
        applyPopoutSyncRef.current(payload);
      }).then((stop) => {
        if (cancelled || stop === null) {
          stop?.();
          return;
        }
        unlisten = stop;
        if (!popoutMode) return;
        const workspaceId = workspaceFromPopoutSearch(window.location.search) ?? popoutSyncFieldsRef.current.workspaceId;
        if (workspaceId === null || workspaceId.length === 0) return;
        void emitMapPopoutSync({
          workspaceId,
          selectedId: "",
          scopePath: [],
          mapView: "atlas",
          orientation: "vertical",
          fileScope: "",
          notesRevision: 0,
          revision: 0,
        });
      });
      return () => {
        cancelled = true;
        unlisten?.();
      };
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isTauri() && mapKey !== null && map !== null && selectedId.length > 0) {
      const popoutMode = isMapPopoutSearch(window.location.search);
      if (popoutMode && !popoutHeardPeerRef.current) return;
      const fields = {
        workspaceId: mapKey,
        selectedId,
        scopePath,
        mapView,
        orientation,
        fileScope,
        notesRevision,
      };
      const key = popoutSyncKey(fields);
      if (remoteHoldKeyRef.current !== null) {
        if (remoteHoldKeyRef.current === key) {
          remoteHoldKeyRef.current = null;
          lastEmittedKeyRef.current = key;
          return;
        }
        remoteHoldKeyRef.current = null;
      }
      if (lastEmittedKeyRef.current === key) return;
      const revision = popoutRevisionRef.current + 1;
      popoutRevisionRef.current = revision;
      lastEmittedKeyRef.current = key;
      void emitMapPopoutSync({ ...fields, scopePath: [...scopePath], revision });
    }
  }, [fileScope, map, mapKey, mapView, notesRevision, orientation, scopePath, selectedId]);

  useEffect(() => {
    if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isTauri() && !isMapPopoutSearch(window.location.search)) {
      const handleShortcut = (event: globalThis.KeyboardEvent) => {
        if (event.repeat || !mapPopoutShortcut(event) || mapKey === null) return;
        const target = event.target;
        if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select") !== null)) return;
        event.preventDefault();
        void openMapPopoutWindow(mapKey).catch((error: unknown) => {
          setWorkspaceError(describeError(error, "Could not open the map window."));
        });
      };
      window.addEventListener("keydown", handleShortcut);
      return () => window.removeEventListener("keydown", handleShortcut);
    }
    return undefined;
  }, [mapKey]);

  useEffect(() => {
    if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isMapPopoutSearch(window.location.search)) {
      const handleKey = (event: globalThis.KeyboardEvent) => {
        if (event.key !== "Escape") return;
        const target = event.target;
        if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select") !== null)) return;
        if (notesDialog !== null || noteMenu !== null || settingsOpen) return;
        event.preventDefault();
        void closeMapPopoutWindow();
      };
      window.addEventListener("keydown", handleKey);
      return () => window.removeEventListener("keydown", handleKey);
    }
    return undefined;
  }, [noteMenu, notesDialog, settingsOpen]);

  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (map === null || scope === undefined) {
      setBaseGraph({ kind: "flat", nodes: [], edges: [] });
      return;
    }
    if (mapView === "atlas" || (mapView === "files" && orientation === "vertical")) {
      setBaseGraph({ kind: "flat", nodes: [], edges: [] });
      setGraphError("");
      return;
    }
    setGraphError("");
    if (mapView === "modules" && compoundLayoutFeature.kind === "enabled") {
      const input = buildCompoundLayoutInput({
        rootId: scopeId,
        blocks: scopedVisibleBlocks,
        connections: graphConnections,
      });
      const startedAt = performance.now();
      const applyLayout = (layout: Awaited<ReturnType<CompoundLayoutClient["layout"]>>) => {
        const graph = buildCompoundGraph({
          rootId: scopeId,
          blocks: scopedVisibleBlocks,
          layout,
          labelScale: textSize.labels,
        });
        setBaseGraph({
          kind: "compound",
          ...graph,
          stats: layout.stats,
          durationMs: performance.now() - startedAt,
        });
        setLayoutRevision((revision) => revision + 1);
      };
      const fail = (error: unknown) => {
        setGraphError(error instanceof Error ? error.message : "Graph layout failed.");
      };
      const client = layoutClientRef.current ?? createCompoundLayoutClient();
      layoutClientRef.current = client;
      const run = (current: CompoundLayoutClient) => current.layout(input);
      run(client)
        .then((layout) => {
          if (!cancelled) applyLayout(layout);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const disposed = error instanceof Error && error.message.includes("Compound layout client was disposed");
          if (!disposed) {
            fail(error);
            return;
          }
          const next = createCompoundLayoutClient();
          layoutClientRef.current = next;
          run(next)
            .then((layout) => {
              if (!cancelled) applyLayout(layout);
            })
            .catch((retryError: unknown) => {
              if (!cancelled) fail(retryError);
            });
        });
      return () => { cancelled = true; };
    }
    layoutBlocks({ blocks: scopedVisibleBlocks, connections: graphConnections, labelScale: textSize.labels })
      .then((graph) => {
        if (!cancelled) {
          setBaseGraph({ kind: "flat", ...graph });
          setLayoutRevision((revision) => revision + 1);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) setGraphError(error instanceof Error ? error.message : "Graph layout failed.");
      });
    return () => { cancelled = true; };
  }, [compoundLayoutFeature, graphConnections, layoutAttempt, map, mapView, orientation, scope, scopeId, scopedVisibleBlocks, textSize.labels]);

  const selectTreeNode = useCallback((id: string) => {
    setSelectedId(id);
    setActiveFeatureId(null);
    setActiveNodeId(null);
    setInspectedBlockId(null);
    setInspectedDiffPath(null);
  }, []);
  const activateBlock = useCallback((block: DisplayBlock) => {
    if (folderPathFromId(block.id) !== null) {
      selectTreeNode(block.id);
      return;
    }
    setSelectedId(block.id);
    setActiveFeatureId(null);
    setActiveNodeId(null);
    // A read-only source shows the block's file as soon as the block is selected.
    if (mapSource.editor?.openOnSelect === true && block.type === "module" && block.sourcePath !== null) {
      setInspectedDiffPath(null);
      setInspectedBlockId(block.id);
      setEditorActionError("");
    }
    if (mapView === "files") return;
    if (block.children.length > 0) setScopePath((current) => current.at(-1) === block.id ? current : [...current, block.id]);
  }, [mapSource.editor, mapView, selectTreeNode]);

  const openBlockInspector = useCallback((block: DisplayBlock) => {
    activateBlock(block);
    if (folderPathFromId(block.id) !== null) return;
    setInspectedDiffPath(null);
    if (mapSource.editor !== undefined) {
      setInspectedBlockId(block.id);
      setEditorActionError("");
    } else {
      setInspectedBlockId(null);
    }
  }, [activateBlock, mapSource.editor]);

  // File-tree selection: by default a file or symbol row opens its source
  // straight away; SET-13 can switch back to details first. Folder rows
  // always show details. Keyboard selection commits on Enter or Space (the
  // tree's existing selection keys), so arrowing through rows never opens
  // source or moves focus.
  const selectTreeNodeAndMaybeOpen = useCallback((id: string) => {
    selectTreeNode(id);
    if (treeSelectAction !== "open-source" || fileTree === null || map === null) return;
    const node = fileTree.nodeById.get(id);
    if (node === undefined || node.folder || node.blockId === null) return;
    const block = map.blockById.get(node.blockId);
    if (block === undefined || mapSource.editor === undefined) return;
    setInspectedDiffPath(null);
    setInspectedBlockId(block.id);
    setEditorActionError("");
  }, [fileTree, map, mapSource.editor, selectTreeNode, treeSelectAction]);

  const commitDiffList = useMemo(() => {
    if (commitDiff.kind !== "ready" || map === null) return [];
    return commitDiffEntries(commitDiff.changes, map.blockById);
  }, [commitDiff, map]);

  const navigateCommitDiffEntry = useCallback((entry: CommitDiffEntry) => {
    if (map === null || commitDiff.kind !== "ready") return;
    if (entry.kind === "block") {
      if (entry.state === "removed" || !map.blockById.has(entry.blockId)) {
        setSelectedId(entry.blockId);
        setInspectedDiffPath(null);
        setInspectedBlockId(entry.blockId);
        setEditorActionError("");
        return;
      }
      const block = map.blockById.get(entry.blockId);
      if (block === undefined) return;
      openBlockInspector(block);
      setFocusRequest((current) => ({ blockId: block.id, sequence: (current?.sequence ?? 0) + 1 }));
      return;
    }
    const blockId = blockIdForCommitPath(entry.path, commitDiff.changes, map.blockById);
    if (blockId !== null) {
      const block = map.blockById.get(blockId);
      if (block !== undefined) {
        openBlockInspector(block);
        setFocusRequest((current) => ({ blockId: block.id, sequence: (current?.sequence ?? 0) + 1 }));
        return;
      }
    }
    setInspectedBlockId(null);
    setInspectedDiffPath(entry.path);
  }, [commitDiff, map, openBlockInspector]);

  useEffect(() => {
    if (commitDiff.kind !== "ready" || commitDiffList.length === 0) return;
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "[" && event.key !== "]") return;
      const target = event.target;
      if (target instanceof HTMLElement && (
        target.isContentEditable || target.closest("input, textarea, select") !== null
      )) return;
      event.preventDefault();
      const delta = event.key === "[" ? -1 : 1;
      const next = wrapCommitDiffIndex(commitDiffFocusIndex + delta, commitDiffList.length);
      setCommitDiffFocusIndex(next);
      navigateCommitDiffEntry(commitDiffList[next]);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [commitDiff, commitDiffFocusIndex, commitDiffList, navigateCommitDiffEntry]);

  const graphChanges = useMemo(() => {
    if (commitDiff.kind !== "ready") return undefined;
    if ((mapView !== "files" && mapView !== "atlas") || fileTree === null) return commitDiff.byBlock;
    const direct = new Map<string, { added: number; removed: number }>();
    for (const [id, change] of commitDiff.byBlock) {
      if (change.direct) direct.set(id, { added: change.added, removed: change.removed });
    }
    return rollupAlongParents(direct, fileTree.parentOf);
  }, [commitDiff, fileTree, mapView]);
  const graphConnectionChanges = useMemo(
    () => (commitDiff.kind === "ready" ? connectionChangesById(commitDiff.changes) : undefined),
    [commitDiff],
  );
  const graph = useMemo(() => {
    const common = {
      activeNodeId,
      activeFeatureMemberIds: activeFeatureMembers,
      onHover: setHoverNode,
      onActivate: openBlockInspector,
      notedBlockIds,
      noteTextById,
      onOpenNote: openNoteFor,
      onContextMenu: showBlockMenu,
      ...(graphChanges === undefined ? {} : { changes: graphChanges }),
      ...(graphConnectionChanges === undefined ? {} : { connectionChanges: graphConnectionChanges }),
    };
    if (baseGraph.kind === "compound") {
      return emphasizeGraph({
        ...common,
        nodes: baseGraph.nodes,
        edges: baseGraph.edges,
        connectionIds: (edge) => edge.data?.sourceEdgeIds ?? [edge.id],
      });
    }
    return emphasizeGraph({ ...common, nodes: baseGraph.nodes, edges: baseGraph.edges });
  }, [baseGraph, activeNodeId, activeFeatureMembers, setHoverNode, openBlockInspector, notedBlockIds, noteTextById, openNoteFor, showBlockMenu, graphChanges, graphConnectionChanges]);

  const noteTargetId = inspectedBlockId ?? (map?.blockById.has(selectedId) === true ? selectedId : null);
  useEffect(() => {
    if (!notesAvailable || notesDialog !== null || noteMenu !== null || noteTargetId === null) return;
    const handleNoteShortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!isAddNoteShortcut({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        targetTag: target?.tagName ?? "",
        targetEditable: target?.isContentEditable === true,
      })) return;
      event.preventDefault();
      openNoteFor(noteTargetId);
    };
    window.addEventListener("keydown", handleNoteShortcut);
    return () => window.removeEventListener("keydown", handleNoteShortcut);
  }, [notesAvailable, notesDialog, noteMenu, noteTargetId, openNoteFor]);

  const selectSearchNode = useCallback((node: DisplayNode) => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setSearch("");
    setActiveNodeId(null);
    setInspectedDiffPath(null);
    if (node.virtual) {
      setInspectedBlockId(null);
      setSelectedId(node.id);
      const matchingGroup = map?.annotations.groups.find((group) => group.featureIds.includes(node.id));
      if (matchingGroup !== undefined) setActiveGroupId(matchingGroup.id);
      return;
    }
    setSelectedId(node.id);
    if (mapView === "atlas") {
      setInspectedBlockId(mapSource.editor?.openOnSelect === true && node.type === "module" && node.sourcePath !== null ? node.id : null);
      return;
    }
    if (mapSource.editor !== undefined) {
      setInspectedBlockId(node.id);
    }
    if (map === null) return;
    const ancestors: string[] = [];
    let cursor: DisplayBlock | undefined = node;
    while (cursor !== undefined) {
      ancestors.unshift(cursor.id);
      cursor = cursor.parentId === null ? undefined : map.blockById.get(cursor.parentId);
    }
    setScopePath(ancestors.length > 1 ? ancestors.slice(0, -1) : ancestors);
    setFocusRequest((current) => ({ blockId: node.id, sequence: (current?.sequence ?? 0) + 1 }));
  }, [map, mapSource.editor, mapView]);

  const onNodeClick: NodeMouseHandler<CompoundGraphNode> = useCallback((_event, node) => {
    if (node.type === "compoundSummary") {
      activateBlock(node.data.block);
      return;
    }
    openBlockInspector(node.data.block);
  }, [activateBlock, openBlockInspector]);
  const chooseMapView = useCallback((next: MapView) => {
    setMapView(next);
    if (mapKey !== null) writeMapView(mapDepthStorage(), mapKey, next);
    if (map === null) return;
    if (next === "atlas") {
      setScopePath([map.facts.project.id]);
      setInspectedBlockId(null);
      setFocusRequest(null);
      return;
    }
    if (mapView === "atlas") return;
    const block = map.blockById.get(selectedId);
    if (block !== undefined) {
      setFocusRequest((current) => ({ blockId: block.id, sequence: (current?.sequence ?? 0) + 1 }));
    }
  }, [map, mapKey, mapView, selectedId]);
  const rotateTree = useCallback(() => {
    const next: TreeOrientation = orientation === "vertical" ? "horizontal" : "vertical";
    setOrientation(next);
    if (mapKey !== null) writeTreeOrientation(mapDepthStorage(), mapKey, next);
  }, [mapKey, orientation]);
  const expandAllFolders = useCallback(() => {
    if (fileTree === null || fileRoot === undefined) return;
    setExpandedIds(defaultExpandedIds(fileRoot, fileTree.nodeById, "all"));
  }, [fileRoot, fileTree]);
  const collapseFolders = useCallback(() => {
    setExpandedIds(new Set());
  }, []);

  useEffect(() => {
    const editor = mapSource.editor;
    if (inspectedBlockId === null || mapKey === null || editor === undefined || inspectingHistoricalBlock) {
      setInspection({ kind: "loading" });
      return;
    }

    let cancelled = false;
    setInspection({ kind: "loading" });
    void editor.inspectBlock(mapKey, inspectedBlockId)
      .then((document) => {
        if (!cancelled) setInspection({ kind: "ready", document: inspectionTarget?.kind === "definition" && inspectionTarget.revision === mapRefreshVersion
          ? { ...document, line: inspectionTarget.line, column: inspectionTarget.column }
          : document });
      })
      .catch((error: unknown) => {
        if (!cancelled) setInspection({ kind: "error", message: describeError(error, "Could not load this source file.") });
      });
    return () => { cancelled = true; };
  }, [inspectedBlockId, inspectionTarget, inspectingHistoricalBlock, mapKey, mapRefreshVersion, mapSource.editor]);

  const goToDefinition = async (word: string) => {
    const editor = mapSource.editor;
    if (editor === undefined || mapKey === null || map === null || inspectedBlockId === null || inspectingHistoricalBlock) return;
    const request = ++definitionRequest.current;
    const context = inspectionContext.current;
    const isCurrent = () => request === definitionRequest.current
      && context.workspaceId === inspectionContext.current.workspaceId
      && context.target === inspectionContext.current.target
      && context.revision === inspectionContext.current.revision;
    let index = definitionIndex.current;
    try {
      if (index === null || index.workspaceId !== mapKey || index.revision !== mapRefreshVersion) {
        index = { workspaceId: mapKey, revision: mapRefreshVersion, promise: editor.definitions(mapKey) };
        definitionIndex.current = index;
      }
      const definitions = await index.promise;
      if (!isCurrent()) return;
      const target = resolveSourceDefinition(word, map.blockById.values(), inspectedBlockId, definitions);
      if (target === null) return;
      setEditorActionError("");
      setInspectedDiffPath(null);
      setBlockDiff(null);
      if (target.kind === "block") setInspectedBlockId(target.blockId);
      else setInspectionTarget({ kind: "definition", blockId: target.definition.blockId, line: target.definition.line, column: target.definition.column, revision: mapRefreshVersion });
    } catch (error: unknown) {
      if (definitionIndex.current === index) definitionIndex.current = null;
      if (isCurrent()) setEditorActionError(describeError(error, "Could not load project definitions."));
    }
  };

  const handleOpenInEditor = useCallback(async () => {
    const editor = mapSource.editor;
    if (editor === undefined || mapKey === null || inspectedBlockId === null) return;
    setOpeningEditor(true);
    setEditorActionError("");
    try {
      await editor.openBlock(mapKey, inspectedBlockId);
    } catch (error: unknown) {
      setEditorActionError(describeError(error, "Could not open this file in your editor."));
    } finally {
      setOpeningEditor(false);
    }
  }, [inspectedBlockId, mapKey, mapSource.editor]);

  const closeSettingsPanel = useCallback(() => setSettingsOpen(false), []);
  const changeAutoUpdateCheck = useCallback((enabled: boolean) => {
    writeUpdateCheck(window.localStorage, enabled);
    setAutoUpdateCheck(enabled);
  }, []);
  const changeTreeSelectAction = useCallback((action: TreeSelectAction) => {
    writeTreeSelectAction(window.localStorage, action);
    setTreeSelectAction(action);
  }, []);
  const replaceUpdateOffer = useCallback((next: DesktopUpdate | null) => {
    const previous = updateOfferRef.current;
    updateOfferRef.current = next;
    setUpdateOffer(next);
    if (previous !== null && previous !== next) void previous.dismiss();
  }, []);
  const checkForUpdate = useCallback(async () => {
    if (!isTauri()) return;
    const request = updateRequest.current + 1;
    updateRequest.current = request;
    setUpdateStatus("Checking…");
    try {
      const delivery = await desktopUpdateDelivery();
      if (updateRequest.current !== request) return;
      setUpdateDelivery(delivery);
      const update = await checkDesktopUpdate();
      if (updateRequest.current !== request) return;
      if (update === null) {
        replaceUpdateOffer(null);
        setUpdateStatus("Lightwell is up to date.");
        return;
      }
      replaceUpdateOffer(update);
      setUpdateStatus(`Version ${update.version} is available.`);
    } catch (error: unknown) {
      if (updateRequest.current !== request) return;
      replaceUpdateOffer(null);
      setUpdateStatus(describeError(error, "Could not check for updates."));
    }
  }, [replaceUpdateOffer]);
  const installOfferedUpdate = useCallback(async () => {
    const offer = updateOfferRef.current;
    if (offer === null || updateDelivery !== "integrated") return;
    setInstallingUpdate(true);
    try {
      await offer.install();
    } catch (error: unknown) {
      setInstallingUpdate(false);
      setUpdateStatus(describeError(error, "Could not install the update."));
    }
  }, [updateDelivery]);
  const dismissUpdateOffer = useCallback(() => {
    replaceUpdateOffer(null);
  }, [replaceUpdateOffer]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    if (!readUpdateCheck(window.localStorage)) {
      void desktopUpdateDelivery()
        .then((delivery) => {
          if (!cancelled) setUpdateDelivery(delivery);
        })
        .catch((error: unknown) => {
          if (!cancelled) setUpdateStatus(describeError(error, "Could not check for updates."));
        });
      return () => { cancelled = true; };
    }
    void checkForUpdate();
    return () => {
      cancelled = true;
      updateRequest.current += 1;
    };
  }, [checkForUpdate]);

  useLayoutEffect(() => {
    if (activeFeatureId === null || shellRef.current === null || map === null) {
      setConnectorPaths([]);
      return;
    }
    const shell = shellRef.current;
    const currentMap = map;
    const animationFrame = requestAnimationFrame(() => {
      const feature = currentMap.nodeById.get(activeFeatureId);
      const featureCard = [...shell.querySelectorAll<HTMLElement>("[data-feature-id]")]
        .find((element) => element.dataset.featureId === activeFeatureId);
      if (feature?.virtual !== true || featureCard === undefined) {
        setConnectorPaths([]);
        return;
      }
      const shellRect = shell.getBoundingClientRect();
      const cardRect = featureCard.getBoundingClientRect();
      const members = new Set(feature.memberIds);
      const visibleElements = [...shell.querySelectorAll<HTMLElement>(".react-flow__node[data-id]")]
        .filter((element) => members.has(element.getAttribute("data-id") ?? ""));
      const paths = visibleElements.map((element) => {
        const rect = element.getBoundingClientRect();
        const x1 = rect.left + rect.width / 2 - shellRect.left;
        const y1 = rect.bottom - shellRect.top;
        const x2 = cardRect.left + cardRect.width / 2 - shellRect.left;
        const y2 = cardRect.top - shellRect.top;
        const bend = Math.max(28, (y2 - y1) * 0.44);
        return { d: `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`, color: featureColors[currentMap.annotations.features.findIndex((item) => item.id === activeFeatureId) % featureColors.length] };
      });
      setConnectorPaths(paths);
    });
    return () => cancelAnimationFrame(animationFrame);
  }, [activeFeatureId, map, scopeId, baseGraph.nodes]);

  const chooseBreadcrumb = (index: number) => {
    const path = validPath.slice(0, index + 1);
    setScopePath(path);
    setFileScope("");
    setSelectedId(path.at(-1) ?? rootId);
    setActiveFeatureId(null);
    setActiveNodeId(null);
    setInspectedBlockId(null);
  };

  if (mapCatalog.kind === "loading") {
    return <MapSourceState
      title="Loading workspaces"
      message={workspaceError || "Reading recent workspaces…"}
      openWorkspace={openWorkspaceAction}
      opening={openingWorkspace}
      error={workspaceError.length > 0}
    />;
  }
  if (mapCatalog.kind === "error") {
    return <MapSourceState title="Could not load recent workspaces" message={workspaceError || mapCatalog.message} openWorkspace={openWorkspaceAction} opening={openingWorkspace} error />;
  }
  if (mapCatalog.entries.length === 0) {
    return <MapSourceState
      title="Open a project folder"
      message={workspaceError || "Choose a project folder to build its local architecture map."}
      openWorkspace={openWorkspaceAction}
      opening={openingWorkspace}
      error={workspaceError.length > 0}
    />;
  }
  if (mapKey === null) {
    if (mapCatalog.entries.length > 0) {
      return <MapSourceState title="Workspace closed" message="Pick a recent workspace, or choose another folder. Nothing on disk was changed." openWorkspace={openWorkspaceAction} opening={openingWorkspace} recent={mapCatalog.entries} onChooseRecent={chooseRecentWorkspace} />;
    }
    return <MapSourceState title="Selecting a workspace" message="Preparing the workspace map…" openWorkspace={openWorkspaceAction} opening={openingWorkspace} />;
  }
  if (source === undefined) {
    return <MapSourceState title="Workspace unavailable" message="The selected map is not available from this source." openWorkspace={openWorkspaceAction} opening={openingWorkspace} error />;
  }
  if (loadedMap.kind === "error" && loadedMap.id === mapKey) {
    return <MapSourceState title="Could not open this workspace" message={loadedMap.message} openWorkspace={openWorkspaceAction} opening={openingWorkspace} error />;
  }
  if (map === null) {
    return <MapSourceState title="Loading workspace map" message="Extracting workspace modules…" openWorkspace={openWorkspaceAction} opening={openingWorkspace} />;
  }
  if (selected === undefined) {
    return <MapSourceState title="Map data unavailable" message="The selected workspace did not return a usable map." openWorkspace={openWorkspaceAction} opening={openingWorkspace} error />;
  }

  const currentCrumbNames = validPath.map((id) => map.blockById.get(id)).filter((item): item is DisplayBlock => item !== undefined);
  const fileCrumbs = mapView !== "files" || scope === undefined ? [] : fileScopeCrumbs(fileScope, scopeDirectory(scope.sourcePath));
  const nodeSearch = map.nodes;
  const footer = mapFooterText(map.facts.stats);
  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") setSearch("");
    if (event.key === "Enter" && search.trim().length > 0) {
      const term = search.trim().toLocaleLowerCase();
      const first = nodeSearch.find((node) => `${node.label} ${node.description} ${node.virtual ? node.pathLabel : node.sourcePath ?? ""}`.toLocaleLowerCase().includes(term));
      if (first !== undefined) selectSearchNode(first);
    }
  };

  const deleteNote = async (blockId: string) => {
    if (projectNotesSource === undefined || mapKey === null) return;
    const label = map.blockById.get(blockId)?.label ?? blockId;
    if (!window.confirm(`Delete the note on ${label}?`)) return;
    try {
      const loaded = projectNotes.kind === "ready" ? projectNotes.notes.find((note) => note.blockId === blockId) : undefined;
      acceptProjectNotes(await projectNotesSource.remove({
        workspaceId: mapKey,
        blockId,
        expectedRevision: loaded?.revision ?? null,
        expectation: loaded === undefined ? "absent" : "matchesRevision",
      }));
    } catch (error: unknown) {
      const conflict = readNoteRevisionConflict(error);
      setNoteActionError(conflict !== null
        ? "This note changed on disk. Reopen the notes dialog to review it before deleting."
        : describeError(error, "Could not delete this note."));
    }
  };
  const chooseNoteMenuAction = (target: NoteMenuTarget, action: NoteMenuAction) => {
    const block = map.blockById.get(target.blockId);
    if (block === undefined) return;
    switch (action) {
      case "add-note":
        openNoteFor(block.id, target.line === undefined ? "" : `Line ${target.line}: `);
        return;
      case "edit-note":
        openNoteFor(block.id);
        return;
      case "delete-note":
        void deleteNote(block.id);
        return;
      case "open":
        openBlockInspector(block);
        return;
      case "copy-path":
        if (block.sourcePath !== null) {
          const text = target.line === undefined ? block.sourcePath : `${block.sourcePath}:${target.line}`;
          void navigator.clipboard?.writeText(text).catch(() => setNoteActionError("Could not copy the path."));
        }
        return;
      case "toggle-word-wrap":
        toggleWordWrap();
        return;
      default: {
        const exhaustive: never = action;
        return exhaustive;
      }
    }
  };
  const noteMenuBlock = noteMenu === null ? undefined : map.blockById.get(noteMenu.blockId);
  const noteMenuView = noteMenu !== null && noteMenuBlock !== undefined ? (
    <NoteContextMenu
      x={noteMenu.x}
      y={noteMenu.y}
      title={noteMenu.line === undefined ? noteMenuBlock.label : `${noteMenuBlock.label} · line ${noteMenu.line}`}
      items={noteMenuItems({
        notesAvailable,
        hasNote: notedBlockIds.has(noteMenuBlock.id),
        canOpen: noteMenu.line === undefined && mapSource.editor !== undefined && mapSource.editor.readOnly !== true,
        sourcePath: noteMenuBlock.sourcePath,
        ...(noteMenu.line === undefined ? {} : { wordWrap, wordWrapShortcut }),
      })}
      onChoose={(action) => chooseNoteMenuAction(noteMenu, action)}
      onClose={closeNoteMenu}
    />
  ) : null;
  const selectedNoteAction = notesAvailable && !selected.virtual ? noteButtonLabel(notedBlockIds.has(selected.id)) : undefined;
  const inspectedNoteAction = notesAvailable && inspectedBlockId !== null && !inspectingHistoricalBlock ? noteButtonLabel(notedBlockIds.has(inspectedBlockId)) : undefined;
  const stateChartTarget = !selected.virtual && selected.sourcePath !== null ? selected : null;

  const verticalFiles = mapView === "files" && orientation === "vertical" && fileTree !== null && fileRoot !== undefined;
  const atlasMode = mapView === "atlas" && fileTree !== null;
  const selectedTreeNode = mapView === "files" && fileTree !== null ? fileTree.nodeById.get(selectedId) : undefined;
  const folderSelection = selectedTreeNode?.folder === true ? selectedTreeNode : undefined;
  const mapViewControls = verticalFiles ? null : (
    <span className="map-depth-controls">
      <div className="map-view" role="group" aria-label="Map view">
        <button type="button" aria-pressed={mapView === "atlas"} onClick={() => chooseMapView("atlas")}>Atlas</button>
        <button type="button" aria-pressed={mapView === "modules"} onClick={() => chooseMapView("modules")}>Modules</button>
        <button type="button" aria-pressed={mapView === "files"} onClick={() => chooseMapView("files")}>Files</button>
        {import.meta.env.VITE_ENABLE_STATE_CHART !== "false" && (
          <button
            type="button"
            aria-pressed={stateChartOpen}
            disabled={stateChartTarget === null || mapSource.editor === undefined}
            title={stateChartTarget === null ? "Select a source-backed block" : "Chart explicit states in this source file"}
            onClick={() => setStateChartOpen(true)}
          >States</button>
        )}
      </div>
      {mapView !== "atlas" && <label className="map-depth">
        Depth
        <select
          aria-label="Map depth"
          value={mapDepth === "all" ? "all" : String(mapDepth)}
          onChange={(event) => {
            const next: MapDepth = event.target.value === "all" ? "all" : Number(event.target.value);
            setMapDepth(next);
            if (mapKey !== null) writeMapDepth(mapDepthStorage(), mapKey, next);
          }}
        >
          {(scope === undefined || map === null ? [DEFAULT_MAP_DEPTH, "all" as const] : depthOptions(
            mapView === "files" && fileRoot !== undefined && fileTree !== null
              ? subtreeDepth(fileRoot, fileTree.nodeById)
              : subtreeDepth(scope, map.blockById),
            mapDepth,
          )).map((choice) => (
            <option key={String(choice)} value={choice === "all" ? "all" : String(choice)}>
              {choice === "all" ? "All" : String(choice)}
            </option>
          ))}
        </select>
      </label>}
      {mapView !== "atlas" && <span className="child-count">{mapView === "files" && fileRoot !== undefined ? fileRoot.children.length : scopeChildren.length} direct children</span>}
    </span>
  );
  const graphCanvas = (
    <div className={`graph-canvas${verticalFiles ? " is-vertical" : ""}`} aria-label={`${map.facts.project.name} architecture map`}>
      {!verticalFiles && <div className="canvas-watermark">
        <span>{mapView === "atlas" ? "WORKSPACE ATLAS" : mapView === "files" ? "FILE TREE" : scope?.type === "workspace" ? "WORKSPACE MAP" : `${scope?.annotationKind ?? "BLOCK"} DETAIL`}</span>
      </div>}
      {atlasMode && (
        <AtlasView
          tree={fileTree}
          blockById={map.blockById}
          connections={map.connections}
          selectedId={selectedId}
          onSelect={selectTreeNodeAndMaybeOpen}
          onContextMenu={showBlockMenu}
          labelScale={textSize.labels}
          {...(graphChanges === undefined ? {} : { changes: graphChanges })}
          onlyChanged={commitDiffOnlyChanged}
        />
      )}
      {verticalFiles && fileTree !== null && fileRoot !== undefined && (
        <FileExplorer
          root={fileRoot}
          nodeById={fileTree.nodeById}
          blockById={map.blockById}
          expanded={expandedIds}
          selectedId={selectedId}
          depth={mapDepth}
          depthChoices={scope === undefined ? [DEFAULT_MAP_DEPTH, "all"] : depthOptions(
            subtreeDepth(fileRoot, fileTree.nodeById),
            mapDepth,
          )}
          onDepth={(next) => {
            setMapDepth(next);
            if (mapKey !== null) writeMapDepth(mapDepthStorage(), mapKey, next);
          }}
          onToggle={(id) => {
            setExpandedIds((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          onSelect={selectTreeNodeAndMaybeOpen}
          onExpandAll={expandAllFolders}
          onCollapse={collapseFolders}
          onChooseView={chooseMapView}
          zoom={fileTreeZoom}
          onZoom={(next) => {
            setFileTreeZoom(next);
            if (mapKey !== null) writeFileTreeZoom(mapDepthStorage(), mapKey, next);
          }}
          {...(graphChanges === undefined ? {} : { changes: graphChanges })}
          {...(commitDiffOnlyChanged && graphChanges !== undefined
            ? { onlyChangedIds: new Set(graphChanges.keys()) }
            : {})}
        />
      )}
      {!atlasMode && (graphError.length > 0 && !verticalFiles ? (
        <div className="graph-message" role="alert"><CircleAlert size={18} /><span>Could not lay out this map: {graphError}</span><button type="button" onClick={retryLayout}>Try again</button></div>
      ) : graph.nodes.length === 0 && !verticalFiles ? (
        <div className="graph-message"><Activity size={18} />Preparing graph layout…</div>
      ) : (
        <ReactFlow<CompoundGraphNode, Edge>
          nodes={graph.nodes}
          edges={graph.edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodeClick={onNodeClick}
          onMove={(_event, viewport) => { savedViewportRef.current = viewport; }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          fitView={mapView !== "files"}
          fitViewOptions={GRAPH_FIT_OPTIONS}
          minZoom={0.12}
          maxZoom={1.7}
          defaultEdgeOptions={{ type: "smoothstep" }}
        >
          <RestoreViewport
            refreshVersion={mapRefreshVersion}
            layoutRevision={layoutRevision}
            getSavedViewport={getSavedViewport}
          />
          <FitOnScopeChange
            scopeId={mapView === "files" && fileRoot !== undefined ? fileRoot.id : scopeId}
            viewKey={mapView === "files" ? `files:${fileScope}:${orientation}` : "modules"}
            layoutRevision={layoutRevision}
            focus={focusRequest}
            onFocusHandled={clearFocusRequest}
          />
          <Background color={theme === "blueprint" ? "rgba(227,238,255,.22)" : theme === "light" ? "#d4c9c0" : "#1b2733"} gap={26} size={1} />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      ))}
      {!atlasMode && !verticalFiles && baseGraph.kind === "compound" && (
        <DependencyLegend stats={baseGraph.stats} durationMs={baseGraph.durationMs} />
      )}
    </div>
  );
  const featureGroups = (
    <FeatureFooter
      map={map}
      group={chosenGroup}
      activeFeatureId={activeFeatureId}
      selectedId={selectedId}
      onGroupChange={(id) => { setActiveGroupId(id); setActiveFeatureId(null); }}
      onFeatureSelect={(feature) => { setSelectedId(feature.id); setActiveFeatureId(null); setActiveNodeId(null); setInspectedBlockId(null); }}
      onFeatureHover={(id) => { setActiveFeatureId(id); if (id !== null) setActiveNodeId(null); }}
      groupsError={featureGroupsError}
      {...(featureGroupsSource === undefined ? {} : {
        onNewGroup: () => setGroupDialog({ groupId: null }),
        onRenameGroup: (id: string) => setGroupDialog({ groupId: id }),
        onDeleteGroup: (id: string) => {
          const target = map.annotations.groups.find((item) => item.id === id);
          if (target === undefined) return;
          const count = target.featureIds.length;
          const detail = count === 0 ? "" : ` and its ${count} ${count === 1 ? "feature" : "features"}`;
          if (!window.confirm(`Delete the group ${target.label}${detail}? Blocks stay on the map.`)) return;
          deleteFeatureGroup(id).catch((error: unknown) => setWorkspaceError(describeError(error, "Could not delete the group.")));
        },
        onNewFeature: () => setFeatureDialog({}),
      })}
    />
  );
  const stateChartCanvas = import.meta.env.VITE_ENABLE_STATE_CHART !== "false" && stateChartOpen ? (
    <div className="graph-canvas state-chart-host">
      {stateChartTarget !== null && mapSource.editor !== undefined && mapKey !== null ? (
        <StateChartFeature
          editor={mapSource.editor}
          workspaceId={mapKey}
          blockId={stateChartTarget.id}
          blockLabel={stateChartTarget.label}
          onClose={() => setStateChartOpen(false)}
        />
      ) : (
        <div className="state-chart-view">
          <header className="state-chart-header">
            <div><span className="state-chart-kicker">STATE CHART</span><strong>Source-derived states</strong></div>
            <button type="button" onClick={() => setStateChartOpen(false)}>Back to map</button>
          </header>
          <div className="state-chart-empty">Select a source-backed block to chart its explicit transitions.</div>
        </div>
      )}
    </div>
  ) : null;
  const mapContent = stateChartCanvas ?? (atlasMode ? graphCanvas : (
    <Splitter
      projectId={mapKey}
      splitterId="map-features"
      label="Resize map and feature groups"
      axis="y"
      defaultTrailingSize={197}
      minimumFirst={240}
      minimumSecond={140}
      className="map-content-splitter"
      first={graphCanvas}
      second={featureGroups}
    />
  ));
  const mapColumn = (
    <main className="map-column">
      <div className="map-toolbar">
        <nav className="breadcrumbs" aria-label="Map breadcrumbs">
          {currentCrumbNames.map((crumb, index) => (
            <span className="breadcrumb-segment" key={crumb.id}>
              {index > 0 && <ChevronRight size={13} />}
              <button className={index === currentCrumbNames.length - 1 && fileCrumbs.length === 0 ? "current" : ""} type="button" onClick={() => chooseBreadcrumb(index)}>{crumb.label}</button>
            </span>
          ))}
          {fileCrumbs.map((crumb, index) => (
            <span className="breadcrumb-segment" key={`${crumb}:${index}`}>
              <ChevronRight size={13} />
              <button
                className={index === fileCrumbs.length - 1 ? "current" : ""}
                type="button"
                onClick={() => {
                  if (scope === undefined) return;
                  const scopeDir = scopeDirectory(scope.sourcePath);
                  const relative = fileCrumbs.slice(0, index + 1).join("/");
                  setFileScope(scopeDir === "" ? relative : `${scopeDir}/${relative}`);
                  setActiveFeatureId(null);
                  setActiveNodeId(null);
                }}
              >{crumb}</button>
            </span>
          ))}
        </nav>
        {mapView === "files" && (
          <button
            className="map-rotate"
            type="button"
            aria-label={orientation === "vertical" ? "Rotate file tree to horizontal" : "Rotate file tree to vertical"}
            title={orientation === "vertical" ? "Show the wide graph" : "Show the indented tree"}
            onClick={rotateTree}
          >
            <RotateCw size={13} />
            {orientation === "vertical" ? "Horizontal" : "Vertical"}
          </button>
        )}
        <div className="connection-legend">
          <span className="legend-item"><i className="legend-line contains-line" />contains <b>{legendContains}</b></span>
          <span className="legend-item"><i className="legend-line dependency-line" />depends on <b>{legendDepends}</b></span>
          {staleCount > 0 && <span className="stale-count"><CircleAlert size={12} />{staleCount} changed</span>}
        </div>
        {projectNotesSource !== undefined && (
          <button
            className="project-notes-open-button"
            type="button"
            onClick={() => openNoteFor(noteTargetId)}
            title={`Project notes. Press ${addNoteShortcut} or right-click a block to add one.`}
          >
            <FileText size={13} /> Notes
            {projectNotes.kind === "ready" && projectNotes.notes.length > 0 && <span>{projectNotes.notes.length}</span>}
          </button>
        )}
        {import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isTauri() && mapKey !== null && !isMapPopoutSearch(window.location.search) && (
          <button
            className="map-popout-button"
            type="button"
            aria-label="Pop out map"
            title="Pop out the map into a fullscreen window (Ctrl+Shift+M or Cmd+Shift+M)"
            onClick={() => {
              void openMapPopoutWindow(mapKey).catch((error: unknown) => {
                setWorkspaceError(describeError(error, "Could not open the map window."));
              });
            }}
          >
            <Maximize2 size={13} /> Pop out
          </button>
        )}
      </div>
        {history !== undefined && mapKey !== null ? (
          <CommitRangePicker key={`${mapKey}:${rangeReset}`} history={history} workspaceId={mapKey}
            commits={commits} loading={commitsLoading} error={commitHistoryError} onResolved={setSelectedRange}
            trailing={mapViewControls} />
        ) : mapViewControls !== null && <div className="commit-picker commit-picker-toolbar-only"><div className="commit-picker-trailing">{mapViewControls}</div></div>}
      {selectedRange?.commitCount === 0 && <div className="commit-diff-banner" role="status">
        <span>0 commits after release {selectedRange.releaseTag} through <code>{selectedRange.commit.shortId}</code>; 0 blocks changed.</span>
        <button type="button" className="commit-diff-clear" onClick={clearCommitRange}>Clear</button>
      </div>}
      {commitDiff.kind !== "idle" && (
        commitDiff.kind === "loading" ? (
          <div className="commit-diff-banner" role="status"><span>Reading commit…</span></div>
        ) : commitDiff.kind === "error" ? (
          <div className="commit-diff-banner" role="status">
            <span className="commit-diff-error"><CircleAlert size={12} />{commitDiff.message}</span>
            <button type="button" className="commit-diff-clear" onClick={() => {
              clearCommitRange();
            }}>Clear</button>
          </div>
        ) : (
          <CommitDiffSummary
            summary={(() => {
              const direct = commitDiff.changes.blocks.length;
              const mappedPaths = new Set([...map.blockById.values(), ...commitDiff.changes.blocks].flatMap((block) => block.sourcePath === null ? [] : [block.sourcePath.replaceAll("\\", "/")]));
              const outside = unmappedFiles(commitDiff.changes, mappedPaths).length;
              const base = commitDiff.changes.baseCommit;
              const connectionCount = commitDiff.changes.connections.length;
              return (
                <>
                  {base === null
                    ? <>1 commit: <code>{commitDiff.changes.commit.shortId}</code> {commitDiff.changes.commit.summary}</>
                    : <>{commitDiff.range.commitCount} {commitDiff.range.commitCount === 1 ? "commit" : "commits"} after <code>{base.shortId}</code> through <code>{commitDiff.changes.commit.shortId}</code>{commitDiff.range.releaseTag && ` (release ${commitDiff.range.releaseTag})`}</>}
                  {" · "}{direct === 1 ? "1 block changed" : `${direct} blocks changed`}
                  {connectionCount > 0 && ` · ${connectionCount === 1 ? "1 connection" : `${connectionCount} connections`}`}
                  {outside > 0 && ` · ${outside === 1 ? "1 file" : `${outside} files`} outside the map`}
                </>
              );
            })()}
            entries={commitDiffList}
            expanded={commitDiffExpanded}
            onToggleExpanded={() => setCommitDiffExpanded((value) => !value)}
            onlyChanged={commitDiffOnlyChanged}
            onOnlyChangedChange={setCommitDiffOnlyChanged}
            focusIndex={wrapCommitDiffIndex(commitDiffFocusIndex, commitDiffList.length)}
            onFocusIndexChange={setCommitDiffFocusIndex}
            onNavigate={navigateCommitDiffEntry}
            onClear={() => {
              if (inspectingHistoricalBlock) {
                setInspectedBlockId(null);
                setBlockDiff(null);
              }
              clearCommitRange();
              setCommitDiffExpanded(false);
              setCommitDiffOnlyChanged(false);
              setCommitDiffFocusIndex(0);
            }}
          />
        )
      )}
      {mapContent}
    </main>
  );
  const inspectorOpen = mapSource.editor !== undefined && (inspectedBlockId !== null || inspectedDiffPath !== null);
  const sidePanel = inspectorOpen ? (
    <SourceInspectorPanel
      title={inspectedDiffPath ?? (inspectedBlockId === null ? "Source file" : inspectedChange?.label ?? map.blockById.get(inspectedBlockId)?.label ?? "Source file")}
      inspection={inspectedBlockId === null ? { kind: "loading" } : inspection}
      theme={theme}
      openingEditor={openingEditor}
      editorError={editorActionError}
      {...(mapSource.editor?.readOnly === true ? {} : { onOpenInEditor: () => { void handleOpenInEditor(); } })}
      onClose={() => {
        setInspectedBlockId(null);
        setInspectedDiffPath(null);
        setBlockDiff(null);
      }}
      wordWrap={wordWrap}
      wordWrapShortcut={wordWrapShortcut}
      onToggleWordWrap={toggleWordWrap}
      onGoToDefinition={(word) => { void goToDefinition(word); }}
      codeSize={textSize.code}
      autoFocus={inspectionTarget?.kind === "definition" && inspectionTarget.revision === mapRefreshVersion}
      {...(inspectorOwnerId !== null && inspectedBlockId !== null && !inspectingHistoricalBlock ? {
        files: {
          entries: inspectorFiles,
          selectedBlockId: inspectedBlockId,
          onSelect: (blockId: string) => {
            if (!inspectorFiles.some((file) => file.blockId === blockId)) return;
            setEditorActionError("");
            setInspectionTarget({ kind: "file", ownerId: inspectorOwnerId, blockId });
          },
        },
      } : {})}
      {...(inspectedBlockId !== null && noteByBlockId.has(inspectedBlockId) ? {
        noteText: noteByBlockId.get(inspectedBlockId)!.text,
        noteStale: noteByBlockId.get(inspectedBlockId)!.stale,
      } : {})}
      {...(blockDiff === null ? {} : { diff: blockDiff })}
      {...(inspectedBlockId !== null && inspectedNoteAction !== undefined ? {
        noteAction: inspectedNoteAction,
        onAddNote: () => openNoteFor(inspectedBlockId),
        onLineContextMenu: (line: number, x: number, y: number) => {
          setNoteActionError("");
          setNoteMenu({ blockId: inspectedBlockId, x, y, line });
        },
      } : {})}
    />
  ) : verticalFiles && selectedTreeNode !== undefined && fileTree !== null ? (
    <TreeInspector
      node={selectedTreeNode}
      nodeById={fileTree.nodeById}
      blockById={map.blockById}
      block={selectedTreeNode.blockId === null ? undefined : map.blockById.get(selectedTreeNode.blockId)}
      onSelect={selectTreeNodeAndMaybeOpen}
      {...(selectedTreeNode.folder || selectedTreeNode.blockId === null || mapSource.editor === undefined ? {} : {
        onOpen: () => {
          const block = selectedTreeNode.blockId === null ? undefined : map.blockById.get(selectedTreeNode.blockId);
          if (block !== undefined) openBlockInspector(block);
        },
      })}
    />
  ) : folderSelection !== undefined && fileTree !== null ? (
    <FolderDetails
      node={folderSelection}
      nodeById={fileTree.nodeById}
      blockById={map.blockById}
      onSelect={selectTreeNodeAndMaybeOpen}
    />
  ) : (
    <DetailsPanel
      node={selected}
      map={map}
      onOpen={(node) => { if (!node.virtual) openBlockInspector(node); }}
      canOpenSource={mapSource.editor !== undefined}
      onSelectBlock={setSelectedId}
      onBlockContextMenu={showBlockMenu}
      {...(featureGroupsSource !== undefined && selected.virtual ? { onEditFeature: () => setFeatureDialog({ feature: selected }) } : {})}
      {...(noteByBlockId.has(selected.id) ? { note: noteByBlockId.get(selected.id)! } : {})}
      {...(selectedNoteAction === undefined ? {} : {
        noteAction: selectedNoteAction,
        onAddNote: () => openNoteFor(selected.id),
      })}
    />
  );

  const noteChrome = (
    <>
      {noteMenuView}
      {noteActionError.length > 0 && (
        <div className="note-action-error" role="alert"><CircleAlert size={14} />{noteActionError}</div>
      )}
      {groupDialog !== null && featureGroupsSource !== undefined && (
        <GroupNameDialog
          title={groupDialog.groupId === null ? "New feature group" : "Rename feature group"}
          initial={groupDialog.groupId === null ? "" : map.annotations.groups.find((item) => item.id === groupDialog.groupId)?.label ?? ""}
          submitLabel={groupDialog.groupId === null ? "Create group" : "Save name"}
          onSubmit={(label) => groupDialog.groupId === null ? createFeatureGroup(label) : renameFeatureGroup(groupDialog.groupId, label)}
          onClose={() => setGroupDialog(null)}
        />
      )}
      {featureDialog !== null && featureGroupsSource !== undefined && chosenGroup !== undefined && (
        <FeatureDialog
          map={map}
          groupId={featureDialog.feature === undefined
            ? chosenGroup.id
            : map.annotations.groups.find((item) => item.featureIds.includes(featureDialog.feature!.id))?.id ?? chosenGroup.id}
          {...(featureDialog.feature === undefined ? {} : { feature: featureDialog.feature })}
          onSave={saveFeatureInGroup}
          {...(featureDialog.feature === undefined ? {} : { onDelete: () => deleteFeatureById(featureDialog.feature!.id) })}
          onClose={() => setFeatureDialog(null)}
        />
      )}
      {notesDialog !== null && projectNotesSource !== undefined && (
        <ProjectNotesDialog
          workspaceId={mapKey ?? ""}
          source={projectNotesSource}
          snapshot={projectNotes}
          map={map}
          currentBlockId={notesDialog.blockId !== null && map.blockById.has(notesDialog.blockId) ? notesDialog.blockId : null}
          initialText={notesDialog.initialText}
          onSnapshot={acceptProjectNotes}
          onClose={closeProjectNotes}
          onDirtyChange={reportNotesDirty}
          onShowOnMap={(blockId) => {
            const block = map.blockById.get(blockId);
            if (block === undefined) return;
            closeProjectNotes();
            selectSearchNode(block);
          }}
        />
      )}
    </>
  );
  const connectorLayer = (
    <svg className="connector-layer" aria-hidden="true">
      {connectorPaths.map((path, index) => <path className="feature-connector" d={path.d} stroke={path.color} key={`${path.d}-${index}`} />)}
    </svg>
  );

  if (import.meta.env.VITE_ENABLE_MAP_POPOUT !== "false" && isMapPopoutSearch(window.location.search)) {
    return (
      <div className="workspace-shell map-popout-shell" data-theme={theme} ref={shellRef} style={textSizeVars(textSize) as CSSProperties}>
        {mapColumn}
        {connectorLayer}
        {noteChrome}
      </div>
    );
  }

  return (
    <div className="workspace-shell" data-theme={theme} ref={shellRef} style={textSizeVars(textSize) as CSSProperties}>
      <header className={`topbar${openWorkspaceAction === undefined ? "" : " desktop-topbar"}`}>
        <div className="brand-block">
          <div className="brand-mark"><img className="brand-logo" src={`${import.meta.env.BASE_URL}lightwell-mark.svg`} width={32} height={32} alt="Lightwell" draggable={false} /></div>
          <div><div className="brand-name">Lightwell<span className="brand-version">LOCAL</span></div></div>
        </div>
        <div className="project-select-wrap">
          <label htmlFor="project-select">PROJECT</label>
          <select
            id="project-select"
            value={mapKey ?? ""}
            onChange={(event) => {
              const id = event.currentTarget.value;
              if (mapCatalog.entries.some((entry) => entry.id === id)) {
                setMapKey(id);
                setInspectedBlockId(null);
              }
            }}
          >
            {mapCatalog.entries.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          <ChevronDown size={13} />
        </div>
        {openWorkspaceAction !== undefined && (
          <button className="open-workspace-button" type="button" onClick={handleOpenWorkspace} disabled={openingWorkspace}>
            <FolderOpen size={14} />{openingWorkspace ? "Opening…" : "Open project folder"}
          </button>
        )}
        <div className="global-search-wrap">
          <Search size={15} className="search-icon" />
          <input
            value={search}
            ref={searchRef}
            type="search"
            placeholder="Search blocks and features…"
            aria-label="Search map"
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={handleSearchKey}
          />
          <kbd><Command size={10} /> K</kbd>
          <SearchResults query={search} nodes={nodeSearch} onChoose={selectSearchNode} />
        </div>
        <div className="top-status">
          <span className="local-map-indicator"><span className="live-dot" />LOCAL MAP</span>
          <button className="close-workspace-button" type="button" onClick={closeWorkspace} title="Close this workspace. Nothing on disk is changed; it stays in recent workspaces.">
            Close workspace
          </button>
          <button className="editor-settings-button" type="button" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={13} />Settings
          </button>
        </div>
      </header>

      {workspaceError.length > 0 && (
        <div className="workspace-error" role="alert">
          <span><CircleAlert size={14} />{workspaceError}</span>
          <button type="button" onClick={() => setWorkspaceError("")}>Dismiss</button>
        </div>
      )}

      <section className="overview-row" aria-label="Project summary">
        <div className="overview-title">
          <div className="workspace-glyph"><Box size={15} /></div>
          <div>
            <div className="overview-title-line">
              <h1>{map.facts.project.name}</h1>
              <span className="status-pill status-ready">ready</span>
              {projectDescription.length > 0 && <span className="overview-description">{projectDescription}</span>}
            </div>
          </div>
        </div>
        <div className="overview-metrics" role="group" aria-label="Project totals">
          <span className="overview-stat"><strong>{map.facts.stats.blocks.toLocaleString()}</strong> blocks</span>
          <span className="overview-separator" aria-hidden="true">·</span>
          <span className="overview-stat"><strong>{map.facts.stats.connections.toLocaleString()}</strong> connections</span>
          <span className="overview-separator" aria-hidden="true">·</span>
          <span className="overview-stat"><strong>{map.facts.stats.modules.toLocaleString()}</strong> modules</span>
          <span className="overview-separator" aria-hidden="true">·</span>
          <span className="overview-stat"><strong>{map.annotations.features.length.toLocaleString()}</strong> notes</span>
        </div>
      </section>

      <Splitter
        projectId={mapKey}
        splitterId="map-source"
        label="Resize map and source panel"
        axis="x"
        defaultTrailingSize={318}
        minimumFirst={520}
        minimumSecond={240}
        className="main-layout"
        first={mapColumn}
        second={sidePanel}
      />

      {connectorLayer}
      <div className="statusbar">
        <span><span className="statusbar-dot" /> Map is local and source-backed</span>
        <span><GitBranch size={12} /> {map.facts.project.name}{footer.source !== null && <> <i /> {footer.source}</>}</span>
        <span><FileCode2 size={12} /> annotations kept in a separate overlay</span>
        <span className="statusbar-right"><Check size={12} /> {footer.mapped}</span>
      </div>
      {noteChrome}
      {settingsOpen && (
        <EditorSettingsPanel
          editor={mapSource.editor}
          languagePacks={mapSource.languagePacks}
          workspaceId={mapKey}
          themePreference={themePreference}
          theme={theme}
          onThemeChange={changeTheme}
          wordWrapShortcut={wordWrapShortcut}
          onWordWrapShortcutChange={changeWordWrapShortcut}
          updateDelivery={updateDelivery}
          autoUpdateCheck={autoUpdateCheck}
          onAutoUpdateCheckChange={changeAutoUpdateCheck}
          updateStatus={updateStatus}
          onCheckForUpdate={() => { void checkForUpdate(); }}
          onClose={closeSettingsPanel}
          textSize={textSize}
          onTextSizeChange={changeTextSize}
          treeSelectAction={treeSelectAction}
          onTreeSelectActionChange={changeTreeSelectAction}
        />
      )}
      {updateOffer !== null && updateDelivery !== "unavailable" && (
        <UpdatePrompt
          version={updateOffer.version}
          notes={updateOffer.notes}
          delivery={updateDelivery}
          installing={installingUpdate}
          onInstall={() => { void installOfferedUpdate(); }}
          onClose={dismissUpdateOffer}
        />
      )}
    </div>
  );
}

export default App;
