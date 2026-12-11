import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Check, Trash2, X } from "lucide-react";
import type { AnnotationStatus, DisplayBlock, DisplayFeature, ResolvedMap } from "./model.js";
import type { FeatureInput } from "./map-source.js";

const MAX_LABEL = 80;
const MAX_DESCRIPTION = 400;
const MAX_PICKER_ROWS = 80;

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Could not save. Try again.";
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}

/** The name prompt for a new feature group or a group rename. */
export function GroupNameDialog({
  title,
  initial,
  submitLabel,
  onSubmit,
  onClose,
}: {
  readonly title: string;
  readonly initial: string;
  readonly submitLabel: string;
  readonly onSubmit: (label: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [label, setLabel] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEscape(onClose);
  useEffect(() => input.current?.select(), []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    onSubmit(label).then(onClose, (cause: unknown) => {
      setError(messageOf(cause));
      setBusy(false);
    });
  };
  return (
    <div className="project-notes-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="feature-dialog feature-dialog-small" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
        <header className="feature-dialog-head">
          <h2>{title}</h2>
          <button className="notes-icon-button" type="button" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="feature-dialog-body">
          <label className="feature-field">
            <span>Group name</span>
            <input ref={input} value={label} maxLength={MAX_LABEL} onChange={(event) => setLabel(event.target.value)} autoFocus />
          </label>
          {error !== "" && <div className="feature-dialog-error" role="alert">{error}</div>}
        </div>
        <footer className="feature-dialog-foot">
          <button className="feature-dialog-secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="feature-dialog-primary" type="submit" disabled={busy || label.trim() === ""}><Check size={14} /> {submitLabel}</button>
        </footer>
      </form>
    </div>
  );
}

function blockKind(block: DisplayBlock): string {
  return block.annotationKind.toLowerCase();
}

/** Blocks that match the picker's search, selected blocks first so they stay in reach. */
export function pickerBlocks(map: ResolvedMap, query: string, selected: ReadonlySet<string>): readonly DisplayBlock[] {
  const needle = query.trim().toLowerCase();
  const matches = [...map.blockById.values()].filter((block) => block.id !== map.facts.project.id && (needle === ""
    || block.label.toLowerCase().includes(needle)
    || (block.sourcePath ?? "").toLowerCase().includes(needle)
    || block.id.toLowerCase().includes(needle)));
  matches.sort((left, right) => Number(selected.has(right.id)) - Number(selected.has(left.id)));
  return matches.slice(0, MAX_PICKER_ROWS);
}

/** Create a feature in a group, or edit or delete an existing one. */
export function FeatureDialog({
  map,
  groupId,
  feature,
  onSave,
  onDelete,
  onClose,
}: {
  readonly map: ResolvedMap;
  readonly groupId: string;
  /** The feature to edit; omitted when creating one. */
  readonly feature?: DisplayFeature;
  readonly onSave: (input: FeatureInput) => Promise<void>;
  readonly onDelete?: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const groups = map.annotations.groups;
  const [label, setLabel] = useState(feature?.label ?? "");
  const [description, setDescription] = useState(feature?.description ?? "");
  const [status, setStatus] = useState<AnnotationStatus>(feature?.status ?? "wip");
  const [group, setGroup] = useState(groupId);
  const [members, setMembers] = useState<readonly string[]>(feature?.memberIds ?? []);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEscape(onClose);
  const selected = useMemo(() => new Set(members), [members]);
  const rows = useMemo(() => pickerBlocks(map, query, selected), [map, query, selected]);
  const toggle = (id: string) => setMembers((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const run = (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    action().then(onClose, (cause: unknown) => {
      setError(messageOf(cause));
      setBusy(false);
    });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(() => onSave({ id: feature?.id ?? null, groupId: group, label, description, status, memberIds: members }));
  };
  const title = feature === undefined ? "New feature" : "Edit feature";
  return (
    <div className="project-notes-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="feature-dialog" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
        <header className="feature-dialog-head">
          <h2>{title}</h2>
          <button className="notes-icon-button" type="button" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="feature-dialog-body feature-dialog-columns">
          <div className="feature-dialog-column">
            <label className="feature-field">
              <span>Name</span>
              <input value={label} maxLength={MAX_LABEL} onChange={(event) => setLabel(event.target.value)} autoFocus />
            </label>
            <label className="feature-field">
              <span>Description <em>{description.length}/{MAX_DESCRIPTION}</em></span>
              <textarea value={description} maxLength={MAX_DESCRIPTION} rows={4} onChange={(event) => setDescription(event.target.value)} />
            </label>
            <div className="feature-field-row">
              <label className="feature-field">
                <span>Status</span>
                <select value={status} onChange={(event) => setStatus(event.target.value as AnnotationStatus)}>
                  <option value="ready">Ready</option>
                  <option value="wip">In progress</option>
                  <option value="deprecated">Deprecated</option>
                </select>
              </label>
              <label className="feature-field">
                <span>Group</span>
                <select value={group} onChange={(event) => setGroup(event.target.value)}>
                  {groups.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
            </div>
          </div>
          <div className="feature-dialog-column">
            <label className="feature-field">
              <span>Blocks <em>{members.length} picked</em></span>
              <input type="search" placeholder="Search blocks by name or path" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <ul className="feature-picker" aria-label="Blocks to include">
              {rows.map((block) => (
                <li key={block.id}>
                  <label className={`feature-pick${selected.has(block.id) ? " picked" : ""}`}>
                    <input type="checkbox" checked={selected.has(block.id)} onChange={() => toggle(block.id)} />
                    <span className={`member-type member-${blockKind(block)}`} />
                    <span className="feature-pick-label">{block.label}</span>
                    <code>{block.sourcePath ?? ""}</code>
                  </label>
                </li>
              ))}
              {rows.length === 0 && <li className="feature-pick-empty">No block matches.</li>}
            </ul>
          </div>
        </div>
        {error !== "" && <div className="feature-dialog-error" role="alert">{error}</div>}
        <footer className="feature-dialog-foot">
          {feature !== undefined && onDelete !== undefined && (
            <button
              className="feature-dialog-danger"
              type="button"
              disabled={busy}
              onClick={() => { if (window.confirm(`Delete the feature ${feature.label}? Its blocks stay on the map.`)) run(onDelete); }}
            ><Trash2 size={14} /> Delete feature</button>
          )}
          <span className="feature-dialog-spacer" />
          <button className="feature-dialog-secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="feature-dialog-primary" type="submit" disabled={busy || label.trim() === "" || members.length === 0 || group === ""}><Check size={14} /> {feature === undefined ? "Create feature" : "Save feature"}</button>
        </footer>
      </form>
    </div>
  );
}
